"""How a metric is measured over chunks: every metric is an ``Aggregation`` of three plain functions, and one runner does the rest.

    chunk(read, window, *fixed) -> report     what one chunk reports, from its voxels and the halo round them
    merge(reports) -> report                  reports of the same kind into one; applied in a tree, a few at a time
    finish(report, *fixed) -> result          the merged report as what the metric returns

``read`` says where the chunk is (``Read``). A metric never builds a graph, rechunks or pads by itself: ``aggregate`` does, so each
chunk is read once with ``halo`` voxels of the neighbours (zeros past the volume's edge), and ``partials`` and ``whole`` give the
reports of the chunks and of the volume as one chunk, which is what the tests and the example plots compare.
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


def _read(origin: np.ndarray, window: np.ndarray, chunk: Callable, starts: list[np.ndarray], read_starts: list[np.ndarray],
          halo: tuple[int, ...], shape: tuple[int, ...], *fixed):
    index = tuple(int(np.searchsorted(rs, o)) for rs, o in zip(read_starts, origin, strict=True))
    first = np.array([s[i] for s, i in zip(starts, index, strict=True)])
    size = np.array(window.shape) - 2 * np.array(halo)
    return chunk(Read(first, halo, tuple(bool(v) for v in first + size == shape), index), window, *fixed)


def partials(aggregation: Aggregation, array: da.Array, *fixed, halo: int | Sequence[int] = 0) -> list[tuple[Read, Delayed]]:
    """The report of every chunk of ``array``, lazily, with its ``Read``."""
    pad = tuple(min(h, n) for h, n in zip([halo] * array.ndim if isinstance(halo, int) else halo, array.shape, strict=True))
    array = array.rechunk([_joined_short(sizes, h) for sizes, h in zip(array.chunks, pad, strict=True)]) if any(pad) else array
    read = overlap(array, depth=dict(enumerate(pad)), boundary=0) if any(pad) else array
    starts = [np.cumsum((0, *sizes[:-1])) for sizes in array.chunks]
    read_starts = [np.cumsum((0, *sizes[:-1])) for sizes in read.chunks]
    shape = tuple(array.shape)
    lazies = over_chunks(_read, [read], aggregation.chunk, starts, read_starts, pad, shape, *fixed)
    reads = [Read(np.array([s[i] for s, i in zip(starts, index, strict=True)]), pad, tuple(
        int(s[i] + n[i]) == m for s, n, i, m in zip(starts, array.chunks, index, shape, strict=True)), index)
        for index in product(*(range(n) for n in array.numblocks))]
    return [(r, lazy) for r, (_, lazy) in zip(reads, lazies, strict=True)]


def aggregate(aggregation: Aggregation, array: da.Array, *fixed, halo: int | Sequence[int] = 0) -> Delayed:
    """The metric of ``array``: every chunk's report, merged in a tree, finished; one lazy result."""
    merged = tree_merged([lazy for _, lazy in partials(aggregation, array, *fixed, halo=halo)], aggregation.merge)
    return combined(lambda report: aggregation.finish(report, *fixed), merged)


def computed_partials(aggregation: Aggregation, array: da.Array, *fixed, halo: int | Sequence[int] = 0) -> list[tuple[Read, Any]]:
    """``partials``, computed: what each chunk reports."""
    pairs = partials(aggregation, array, *fixed, halo=halo)
    return list(zip((r for r, _ in pairs), dask.compute(*[lazy for _, lazy in pairs]), strict=True))


def whole(aggregation: Aggregation, array: np.ndarray, *fixed, halo: int | Sequence[int] = 0) -> Any:
    """The metric with the whole volume as one chunk: the number the chunks have to add up to."""
    return dask.compute(aggregate(aggregation, da.from_array(array, chunks=array.shape), *fixed, halo=halo))[0]
