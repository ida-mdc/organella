"""Walking the chunks of a lazy array, and merging what each chunk reports."""
from __future__ import annotations

from itertools import product
from typing import Callable, Hashable, Sequence
from uuid import uuid4

import dask.array as da
import numpy as np
from dask._task_spec import DataNode
from dask.delayed import Delayed
from dask.highlevelgraph import HighLevelGraph

# How many chunk reports one merge task takes. Merging a few at a time in a tree means no task holds every chunk's report.
REPORTS_PER_MERGE = 8


class _Call:
    """``function(*args, *fixed)``: a callable for a graph task, holding what is the same in every task of a kind."""

    def __init__(self, function: Callable, fixed: Sequence = ()) -> None:
        self.function, self.fixed = function, tuple(fixed)

    def __call__(self, *args):
        return self.function(*args, *self.fixed)


def _run(function: Callable, origin: np.ndarray, fixed: tuple, *chunks):
    return function(origin, *chunks, *fixed)


# Everything below writes its tasks into the graph itself. A ``dask.delayed`` call on a lazy array or result looks
# through that collection's whole graph, so with a task per chunk or per instance, the time to build the graph on a
# cell of a few hundred thousand chunks is hours, spent on one core while the workers wait.

def over_chunks(function: Callable, arrays: Sequence[da.Array], *fixed) -> list[tuple[np.ndarray, Delayed]]:
    """For every chunk of the first of ``arrays``, which share a chunk grid: ``(origin, lazy function(origin, *chunks, *fixed))``,
    ``origin`` being the chunk's first voxel."""
    starts = [np.cumsum((0, *sizes[:-1])) for sizes in arrays[0].chunks]
    name, held = f"over-chunks-{uuid4().hex}", (f"over-chunks-fixed-{uuid4().hex}",)
    layer: dict = {held: DataNode(held, tuple(fixed))}     # what every task shares is in the graph once
    made: list = []
    for index in product(*(range(n) for n in arrays[0].numblocks)):
        origin = np.array([starts[axis][i] for axis, i in enumerate(index)])
        layer[(name, *index)] = (_run, function, origin, held, *((array.name, *index) for array in arrays))
        made.append((origin, (name, *index)))
    graph = HighLevelGraph.from_collections(name, layer, dependencies=list(arrays))  # type: ignore[arg-type]    # dask's typed graph API does not take a hand-built layer
    return [(origin, Delayed(key, graph, layer=name)) for origin, key in made]


def windowed(array: da.Array, function: Callable, *fixed) -> Delayed:
    """``function(window, *fixed)`` as one lazy result, ``window`` being all of ``array`` as one numpy array."""
    whole = array.rechunk(array.shape)
    name = f"window-{uuid4().hex}"
    graph = HighLevelGraph.from_collections(name, {name: (_Call(function, fixed), (whole.name, *(0,) * whole.ndim))}, dependencies=[whole])
    return Delayed(name, graph, layer=name)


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


def merged_chunk_reports(array: da.Array, per_chunk: Callable, merge: Callable[[list], object]) -> Delayed:
    """``per_chunk(origin, chunk)`` for every chunk of ``array``, merged in a tree like ``tree_merged``, as one lazy result."""
    return tree_merged([report for _, report in over_chunks(per_chunk, [array])], merge)
