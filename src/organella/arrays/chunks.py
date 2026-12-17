"""Walking the chunks of a lazy array, and merging what each chunk reports."""
from __future__ import annotations

from itertools import product
from typing import Callable, Hashable, Sequence
from uuid import uuid4

import dask
import dask.array as da
import numpy as np
from dask._task_spec import DataNode
from dask.delayed import Delayed
from dask.highlevelgraph import HighLevelGraph

from organella.arrays.budget import READ_FACTOR, WINDOW_FACTOR, holding

# How many chunk reports one merge task takes. Merging a few at a time in a tree means no task holds every chunk's report.
REPORTS_PER_MERGE = 8


class _Call:
    """``function(*args, *fixed)``: a callable for a graph task, holding what is the same in every task of a kind."""

    def __init__(self, function: Callable, fixed: Sequence = ()) -> None:
        self.function, self.fixed = function, tuple(fixed)

    def __call__(self, *args):
        return self.function(*args, *self.fixed)


# Everything below writes its tasks into the graph itself. A ``dask.delayed`` call on a lazy array or result looks
# through that collection's whole graph, so with a task per chunk or per instance, the time to build the graph on a
# cell of a few hundred thousand chunks is hours, spent on one core while the workers wait.

class Lazy:
    """A lazy array handed to a task as it is: the task reads the part it needs itself, so no two tasks share a piece that has to be
    held for the other."""

    def __init__(self, array: da.Array) -> None:
        self.array = array


def windows_of(volumes: Sequence[Lazy], start: Sequence[int], stop: Sequence[int], halo: Sequence[int]) -> list[np.ndarray]:
    """The voxels ``start`` to ``stop`` of each of ``volumes`` with ``halo`` voxels round them along each axis, 0 beyond the volume's edge.
    They are computed together, so what the volumes are made of in common is computed once."""
    shape = volumes[0].array.shape
    low = [s - h for s, h in zip(start, halo, strict=True)]
    high = [e + h for e, h in zip(stop, halo, strict=True)]
    inside = tuple(slice(max(a, 0), min(b, n)) for a, b, n in zip(low, high, shape, strict=True))
    parts = dask.compute(*[v.array[inside] for v in volumes], scheduler="sync")
    margin = [(max(-a, 0), max(b - n, 0)) for a, b, n in zip(low, high, shape, strict=True)]
    return [np.pad(part, margin) for part in parts]


def read_cost(volumes: Sequence[Lazy], start: Sequence[int], stop: Sequence[int], halo: Sequence[int], voxel_bytes: float | None = None) -> int:
    """The most a task holds that reads the windows ``start`` to ``stop`` with ``halo`` of ``volumes`` and works on them: ``WINDOW_FACTOR`` times the
    windows' bytes, or ``voxel_bytes`` for each voxel of a window, and ``READ_FACTOR`` times the bytes of the blocks the read computes."""
    low = [s - h for s, h in zip(start, halo, strict=True)]
    high = [e + h for e, h in zip(stop, halo, strict=True)]
    voxels = int(np.prod([b - a for a, b in zip(low, high, strict=True)]))
    work = voxels * voxel_bytes * len(volumes) if voxel_bytes is not None else WINDOW_FACTOR * voxels * sum(v.array.dtype.itemsize for v in volumes)
    blocks = 0
    for volume in volumes:
        touched = 1
        for sizes, a, b in zip(volume.array.chunks, low, high, strict=True):
            ends = np.cumsum(sizes)
            touched *= int(sum(n for n, e in zip(sizes, ends, strict=True) if e - n < b and e > a))
        blocks += touched * volume.array.dtype.itemsize
    return int(work + READ_FACTOR * blocks)


def _read_held(function: Callable, start: np.ndarray, stop: np.ndarray, halo: tuple[int, ...], held: tuple):
    volumes, fixed = held
    with holding(read_cost(volumes, start.tolist(), stop.tolist(), halo)):
        return function(start, *windows_of(volumes, start.tolist(), stop.tolist(), halo), *fixed)


def over_windows(function: Callable, arrays: Sequence[da.Array], halo: Sequence[int], *fixed) -> list[tuple[np.ndarray, Delayed]]:
    """For every chunk of the first of ``arrays``: ``(origin, lazy function(origin, *windows, *fixed))``, a window of each array being
    the chunk with ``halo`` voxels round it. Each task reads its windows itself, so what one task reads is never held for another, and waits
    before reading until the memory budget has room for it (``budget``)."""
    starts = [np.cumsum((0, *sizes[:-1])) for sizes in arrays[0].chunks]
    name = f"over-windows-{uuid4().hex}"
    held = (f"over-windows-held-{uuid4().hex}",)
    layer: dict = {held: DataNode(held, (tuple(Lazy(a) for a in arrays), tuple(fixed)))}
    made: list = []
    for index in product(*(range(n) for n in arrays[0].numblocks)):
        origin = np.array([starts[axis][i] for axis, i in enumerate(index)])
        stop = origin + np.array([arrays[0].chunks[axis][i] for axis, i in enumerate(index)])
        layer[(name, *index)] = (_read_held, function, origin, stop, tuple(halo), held)
        made.append((origin, (name, *index)))
    graph = HighLevelGraph({name: layer}, {name: set()})  # type: ignore[arg-type]    # the arrays are read inside the tasks, not by the graph
    return [(origin, Delayed(key, graph, layer=name)) for origin, key in made]


def tree_merged(reports: list[Delayed], merge: Callable[[list], object]) -> Delayed:
    """One lazy result from many lazy chunk reports: ``merge`` takes a list of reports and returns one of the same kind,
    and is applied ``REPORTS_PER_MERGE`` at a time, level by level, until one is left."""
    name, layer, level, depth = f"tree-merged-{uuid4().hex}", {}, [r.key for r in reports], 0
    while len(level) > 1:
        depth += 1
        layer.update({(name, depth, i // REPORTS_PER_MERGE): (merge, level[i:i + REPORTS_PER_MERGE])
                      for i in range(0, len(level), REPORTS_PER_MERGE)})
        level = [(name, depth, i) for i in range(-(-len(level) // REPORTS_PER_MERGE))]
    if not layer:
        return reports[0]
    # The reports mostly share one graph; each distinct graph is a dependency once.
    distinct = list({id(r.dask): r for r in reports}.values())
    return Delayed(level[0], HighLevelGraph.from_collections(name, layer, dependencies=distinct), layer=name)  # type: ignore[arg-type]


def grouped(reports: list[Delayed], groups: dict[Hashable, list[int]], function: Callable) -> dict[Hashable, Delayed]:
    """One lazy ``function(reports of the group, key)`` per group, ``groups`` naming by position in ``reports`` the chunk reports each takes."""
    name = f"grouped-{uuid4().hex}"
    layer: dict = {}
    for key, members in groups.items():
        layer[(name, len(layer))] = (_Call(function, (key,)), [reports[i].key for i in members])
    distinct = list({id(r.dask): r for r in reports}.values())
    graph = HighLevelGraph.from_collections(name, layer, dependencies=distinct)  # type: ignore[arg-type]
    return {key: Delayed((name, i), graph, layer=name) for i, key in enumerate(groups)}


def combined(function: Callable, part: Delayed) -> Delayed:
    """``function(result of part)`` as one lazy result."""
    name = f"combined-{uuid4().hex}"
    return Delayed(name, HighLevelGraph.from_collections(name, {name: (function, part.key)}, dependencies=[part]), layer=name)  # type: ignore[list-item]
