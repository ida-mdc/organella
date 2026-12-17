"""How a metric is measured over chunks: every metric is an ``Aggregation`` of three plain functions, and one runner does the rest.

    chunk(read, window, *fixed) -> report     what one chunk reports, from its voxels and the halo round them
    merge(reports) -> report                  reports of the same kind into one; applied in a tree, a few at a time
    finish(report, *fixed) -> result          the merged report as what the metric returns

``read`` says where the chunk is (``Read``). A metric never builds a graph, rechunks or pads by itself: ``aggregate`` does, so each
chunk is read once with ``halo`` voxels of the neighbours (zeros past the volume's edge), and ``partials`` and ``whole`` give the
reports of the chunks and of the volume as one chunk, which is what the tests and the example plots compare.

With ``cells``, a map of the objects in the volume (0 where there is none), the metric is measured once per object: each chunk is
read once, with the map beside it, and ``chunk`` runs once for every object in the chunk's own voxels, on the window with everything
outside that object set to 0 (for an object in the halo only, too). The reports are merged and finished per object, and the result is ``{object: result}``. A fixed
argument that differs between objects is given as ``PerCell``.

A chunk's task waits until its windows fit in the memory budget of the process (``budget``), so fewer run at once where windows are big.
"""
from __future__ import annotations

from dataclasses import dataclass
from itertools import product
from typing import Any, Callable, Sequence

import dask
import dask.array as da
import numpy as np
from dask.array.overlap import overlap
from dask.delayed import Delayed

from organella.arrays.budget import holding_windows
from organella.arrays.chunks import combined, over_chunks, tree_merged


@dataclass(frozen=True)
class Read:
    """Where a chunk is in its volume: its first voxel, the voxels read round it on each side, and on which axes it is the last."""

    origin: np.ndarray
    halo: tuple[int, ...]
    last: tuple[bool, ...]
    index: tuple[int, ...]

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


def _joined_short(sizes: tuple[int, ...], least: int) -> tuple[int, ...]:
    """Chunk sizes with every chunk shorter than ``least`` joined to the one before it, so a halo never reaches past a neighbour."""
    out: list[int] = []
    for size in sizes:
        if out and (size < least or out[-1] < least):
            out[-1] += size
        else:
            out.append(size)
    return tuple(out)


class _Run:
    """One chunk's task: where the chunk is, its windows (one per array), and with a map of objects one report per object."""

    def __init__(self, chunk: Callable, starts: list[np.ndarray], read_starts: list[np.ndarray], halo: tuple[int, ...],
                 shape: tuple[int, ...], count: int, keyed: bool) -> None:
        self.chunk, self.starts, self.read_starts, self.halo, self.shape = chunk, starts, read_starts, halo, shape
        self.count, self.keyed = count, keyed

    def __call__(self, origin: np.ndarray, *rest):
        with holding_windows(*rest[:self.count + self.keyed]):
            return self._reported(origin, *rest)

    def _reported(self, origin: np.ndarray, *rest):
        windows, fixed = rest[:self.count], rest[self.count + self.keyed:]
        index = tuple(int(np.searchsorted(rs, o)) for rs, o in zip(self.read_starts, origin, strict=True))
        first = np.array([s[i] for s, i in zip(self.starts, index, strict=True)])
        size = np.array(windows[0].shape) - 2 * np.array(self.halo)
        read = Read(first, self.halo, tuple(bool(v) for v in first + size == self.shape), index)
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
             cells: da.Array | None = None) -> list[tuple[Read, Delayed]]:
    """The report of every chunk of ``array``, lazily, with its ``Read``; with ``cells``, a report per object in the chunk (an object
    only in the halo too: the voxels just outside it may be the chunk's own). Several arrays of one shape are read side by side, a window of
    each given to ``chunk``."""
    arrays = [array] if isinstance(array, da.Array) else list(array)
    first = arrays[0]
    pad = tuple(min(h, n) for h, n in zip([halo] * first.ndim if isinstance(halo, int) else halo, first.shape, strict=True))
    first = first.rechunk([_joined_short(sizes, h) for sizes, h in zip(first.chunks, pad, strict=True)]) if any(pad) else first
    if cells is not None and cells.shape != first.shape:
        raise ValueError(f"the map of objects is {cells.shape}, the volume {first.shape}")
    together = [first, *(a.rechunk(first.chunks) for a in arrays[1:]), *([cells.rechunk(first.chunks)] if cells is not None else [])]
    reads = [overlap(a, depth=dict(enumerate(pad)), boundary=0) if any(pad) else a for a in together]
    starts = [np.cumsum((0, *sizes[:-1])) for sizes in first.chunks]
    read_starts = [np.cumsum((0, *sizes[:-1])) for sizes in reads[0].chunks]
    shape = tuple(first.shape)
    lazies = over_chunks(_Run(aggregation.chunk, starts, read_starts, pad, shape, len(arrays), cells is not None), reads, *fixed)
    where = [Read(np.array([s[i] for s, i in zip(starts, index, strict=True)]), pad, tuple(
        int(s[i] + n[i]) == m for s, n, i, m in zip(starts, first.chunks, index, shape, strict=True)), index)
        for index in product(*(range(n) for n in first.numblocks))]
    return [(r, lazy) for r, (_, lazy) in zip(where, lazies, strict=True)]


def aggregate(aggregation: Aggregation, array: da.Array | Sequence[da.Array], *fixed, halo: int | Sequence[int] = 0, cells: da.Array | None = None) -> Delayed:
    """The metric of ``array``: every chunk's report, merged in a tree, finished; one lazy result. With ``cells``, ``{object: result}``."""
    parts = [lazy for _, lazy in partials(aggregation, array, *fixed, halo=halo, cells=cells)]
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
