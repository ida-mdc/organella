"""How a metric is measured over chunks: every metric is an ``Aggregation`` of three plain functions, and one runner does the rest.

    chunk(read, window, *fixed) -> report     what one chunk reports, from its voxels and the halo round them
    merge(reports) -> report                  reports of the same kind into one; applied in a tree, a few at a time
    finish(report, *fixed) -> result          the merged report as what the metric returns

``read`` says where the chunk is (``Read``), in the frame of the volume the array was cut from when ``offset`` says where its first voxel is there. A metric never builds a graph or pads by itself: ``aggregate`` does, and each
chunk's task reads its own window, the chunk with ``halo`` voxels of the neighbours (zeros past the volume's edge), and ``partials`` and ``whole`` give the
reports of the chunks and of the volume as one chunk, which is what the tests and the example plots compare.

With ``cells``, a map of the objects in the volume (0 where there is none), the metric is measured once per object: each chunk is
read once, with the map beside it, and ``chunk`` runs once for every object in the chunk's own voxels, on the window with everything
outside that object set to 0 (for an object in the halo only, too). The reports are merged and finished per object, and the result is ``{object: result}``. A fixed
argument that differs between objects is given as ``PerCell``.

A chunk's task waits before it reads until its windows fit in the memory budget of the process (``budget``), so fewer run at once where windows
are big.
"""
from __future__ import annotations

from dataclasses import dataclass
from itertools import product
from typing import Any, Callable, Sequence

import dask
import dask.array as da
import numpy as np
from dask.delayed import Delayed

from organella.arrays.chunks import combined, over_windows, tree_merged


@dataclass(frozen=True)
class Read:
    """Where a chunk is in its volume: its first voxel, the voxels read round it on each side, on which axes it is the last, and the
    volume's shape (in the frame ``origin`` is in), so that a window knows how far it reaches past the volume's edge."""

    origin: np.ndarray
    halo: tuple[int, ...]
    last: tuple[bool, ...]
    index: tuple[int, ...]
    shape: tuple[int, ...]

    @property
    def core(self) -> tuple[slice, ...]:
        """The chunk's own voxels in its window (the window is the chunk with its halo)."""
        return tuple(slice(h, -h or None) for h in self.halo)


@dataclass(frozen=True)
class PerCell:
    """A fixed argument of an aggregation that has a value per object of the ``cells`` map."""

    values: dict

    def of(self, cell: int):
        return self.values[cell]


def _for(cell: int, fixed: tuple) -> tuple:
    return tuple(f.of(cell) if isinstance(f, PerCell) else f for f in fixed)


@dataclass(frozen=True)
class Aggregation:
    chunk: Callable[..., Any]
    merge: Callable[[list], Any]
    finish: Callable[..., Any] = lambda report, *fixed: report


class _Run:
    """One chunk's task: its windows (one per array), and with a map of objects one report per object."""

    def __init__(self, chunk: Callable, starts: list[np.ndarray], halo: tuple[int, ...], shape: tuple[int, ...], count: int, keyed: bool,
                 offset: np.ndarray) -> None:
        self.chunk, self.starts, self.halo, self.shape, self.count, self.keyed, self.offset = chunk, starts, halo, shape, count, keyed, offset

    def __call__(self, origin: np.ndarray, *rest):
        windows, fixed = rest[:self.count], rest[self.count + self.keyed:]
        size = np.array(windows[0].shape) - 2 * np.array(self.halo)
        index = tuple(int(np.searchsorted(s, o)) for s, o in zip(self.starts, origin, strict=True))
        read = Read(origin + self.offset, self.halo, tuple(bool(v) for v in origin + size == self.shape), index, tuple(int(v) for v in np.array(self.shape) + self.offset))
        if not self.keyed:
            return self.chunk(read, *windows, *fixed)
        cells, reports = rest[self.count], {}
        for cell in np.unique(cells):
            if cell == 0:
                continue
            inside = cells == cell
            own = windows if inside.all() else tuple(np.where(inside, w, 0).astype(w.dtype) for w in windows)
            reports[int(cell)] = self.chunk(read, *own, *_for(int(cell), fixed))
        return reports


def _merged_by_cell(merge: Callable, reports: list[dict]) -> dict:
    cells = sorted({cell for report in reports for cell in report})
    return {cell: merge([report[cell] for report in reports if cell in report]) for cell in cells}


def partials(aggregation: Aggregation, array: da.Array | Sequence[da.Array], *fixed, halo: int | Sequence[int] = 0,
             cells: da.Array | None = None, offset: Sequence[int] | None = None) -> list[tuple[Read, Delayed]]:
    """The report of every chunk of ``array``, lazily, with its ``Read``; with ``cells``, a report per object in the chunk (an object
    only in the halo too: the voxels just outside it may be the chunk's own). Several arrays of one shape are read side by side, a window of
    each given to ``chunk``. Each task reads its own windows, so memory does not grow with the volume."""
    arrays = [array] if isinstance(array, da.Array) else list(array)
    first = arrays[0]
    pad = tuple([halo] * first.ndim if isinstance(halo, int) else halo)
    for other in [*arrays[1:], *([cells] if cells is not None else [])]:
        if other.shape != first.shape:
            raise ValueError(f"an array read beside the volume is {other.shape}, the volume {first.shape}")
    shape = tuple(first.shape)
    starts = [np.cumsum((0, *sizes[:-1])) for sizes in first.chunks]
    shift = np.zeros(first.ndim, np.int64) if offset is None else np.asarray(offset, np.int64)
    run = _Run(aggregation.chunk, starts, pad, shape, len(arrays), cells is not None, shift)
    lazies = over_windows(run, [*arrays, *([cells] if cells is not None else [])], pad, *fixed)
    where = [Read(origin + shift, pad, tuple(bool(v) for v in origin + np.array([first.chunks[a][i] for a, i in enumerate(index)]) == shape), index, tuple(int(v) for v in np.array(shape) + shift))
             for origin, index in zip((o for o, _ in lazies), product(*(range(n) for n in first.numblocks)), strict=True)]
    return [(r, lazy) for r, (_, lazy) in zip(where, lazies, strict=True)]


def aggregate(aggregation: Aggregation, array: da.Array | Sequence[da.Array], *fixed, halo: int | Sequence[int] = 0, cells: da.Array | None = None,
              offset: Sequence[int] | None = None) -> Delayed:
    """The metric of ``array``: every chunk's report, merged in a tree, finished; one lazy result. With ``cells``, ``{object: result}``."""
    parts = [lazy for _, lazy in partials(aggregation, array, *fixed, halo=halo, cells=cells, offset=offset)]
    if cells is None:
        return combined(lambda report: aggregation.finish(report, *fixed), tree_merged(parts, aggregation.merge))
    merged = tree_merged(parts, _CellMerge(aggregation.merge))
    return combined(lambda reports: {cell: aggregation.finish(report, *_for(cell, fixed)) for cell, report in reports.items()}, merged)


class _CellMerge:
    """``merge`` applied per object to reports that are ``{object: report}``."""

    def __init__(self, merge: Callable) -> None:
        self.merge = merge

    def __call__(self, reports: list[dict]) -> dict:
        return _merged_by_cell(self.merge, reports)


def computed_partials(aggregation: Aggregation, array: da.Array | Sequence[da.Array], *fixed, halo: int | Sequence[int] = 0) -> list[tuple[Read, Any]]:
    """``partials``, computed: what each chunk reports."""
    pairs = partials(aggregation, array, *fixed, halo=halo)
    return list(zip((r for r, _ in pairs), dask.compute(*[lazy for _, lazy in pairs]), strict=True))


def whole(aggregation: Aggregation, array: np.ndarray, *fixed, halo: int | Sequence[int] = 0) -> Any:
    """The metric with the whole volume as one chunk: the number the chunks have to add up to."""
    return dask.compute(aggregate(aggregation, da.from_array(array, chunks=array.shape), *fixed, halo=halo))[0]
