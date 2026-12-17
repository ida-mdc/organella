"""The levels of a labelled volume, drawn as tiles chunk by chunk."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

import dask
import dask.array as da
import numpy as np
from dask.delayed import Delayed

from organella.arrays.chunks import tree_merged
from organella.geometry.levels import Fragment, Level
from organella.geometry.meshing.chunk import Grid, tiles_of
from organella.geometry.meshing.pyramid import padded, pooled, strides
from organella.geometry.meshing.surface import halo_for, histograms, levels as label_levels, merged_histograms, sigma_per_axis

@dataclass(frozen=True)
class Pass:
    """One level's work: the lazy window of every memory chunk, and each label's level, counted over all of them."""

    grid: Grid
    windows: np.ndarray       # of Delayed, one per memory chunk
    cut: Delayed


# Background voxels round the volume, so that a surface at its border is closed.
BORDER = 2
# Samples along each side of a viewer chunk, at every level.
VIEWER_EDGE = 128


def memory_edge_for(chunk_edge: int) -> int:
    """The memory chunk of a run that reads in chunks of ``chunk_edge``: the most whole viewer chunks that fit in it, at least one."""
    return max(chunk_edge // VIEWER_EDGE, 1) * VIEWER_EDGE


class _Lazy:
    """A lazy array handed to a task as it is: the task reads the part it needs itself, so no two tasks share a piece that has to be held
    for the other."""

    def __init__(self, array: da.Array) -> None:
        self.array = array


def _window(volume: _Lazy, start: tuple[int, ...], edge: int, halo: int) -> np.ndarray:
    """The memory chunk of ``volume`` that starts at ``start``, with ``halo`` samples round it: background beyond the volume."""
    shape = volume.array.shape
    low = [s - halo for s in start]
    high = [min(s + edge, n) + halo for s, n in zip(start, shape, strict=True)]
    inside = tuple(slice(max(a, 0), min(b, n)) for a, b, n in zip(low, high, shape, strict=True))
    part = volume.array[inside].compute(scheduler="sync")
    return np.pad(part, [(max(-a, 0), max(b - n, 0)) for a, b, n in zip(low, high, shape, strict=True)])


def lazy_levels(data: da.Array, labels: Sequence[int], origin_voxels: Sequence[float], spacing: Sequence[float], memory_edge: int,
                sigma: float | Sequence[float], viewer_edge: int = VIEWER_EDGE) -> tuple[list[Level], list[Pass]]:
    """The levels of the labels ``labels`` of ``data`` (finest first, without fragments) and, for each, the work that draws it (``drawn``). A memory chunk is ``memory_edge`` samples along each side, a whole number of the ``viewer_edge`` of a tile. A vertex's id is
    its label's place in ``labels``. ``origin_voxels`` is where the volume's first voxel is in its own frame (z, y, x), ``spacing`` a voxel's
    edge in µm (z, y, x), ``sigma`` the blur (see ``surface.sigma_per_axis``). Every level is blurred by the same width in µm; each has its
    labels' levels counted over all its chunks before its chunks are drawn."""
    if memory_edge % viewer_edge:
        raise ValueError(f"a memory chunk of {memory_edge} is not a whole number of viewer chunks of {viewer_edge}")
    blur = sigma_per_axis(sigma, spacing)
    if memory_edge < halo_for(blur):
        raise ValueError(f"a memory chunk of {memory_edge} is smaller than the {halo_for(blur)} samples read round it")
    wanted = np.asarray(sorted(int(v) for v in labels))
    kept = da.map_blocks(lambda block: np.where(np.isin(block, wanted), block, 0).astype(block.dtype), data, dtype=data.dtype)
    steps = strides(tuple(n + 2 * BORDER for n in data.shape), tuple(spacing), viewer_edge)
    volume = padded(kept, BORDER, steps[-1])
    position = {int(label): i for i, label in enumerate(labels)}
    shift = tuple(float(o) - BORDER for o in origin_voxels)
    levels: list[Level] = []
    passes: list[Pass] = []
    for level, stride in enumerate(steps):
        if level:
            volume = pooled(volume, tuple(a // b for a, b in zip(stride, steps[level - 1], strict=True)))
        here = tuple(b / s for b, s in zip(blur, stride, strict=True))
        halo = halo_for(here)
        grid = Grid(tuple(spacing), stride, shift, viewer_edge, memory_edge, position, here, halo)
        lazy = _Lazy(volume)
        blocks = np.empty(tuple(-(-n // memory_edge) for n in volume.shape), dtype=object)
        for index in np.ndindex(blocks.shape):
            blocks[index] = dask.delayed(_window)(lazy, tuple(i * memory_edge for i in index), memory_edge, halo)
        counted = [dask.delayed(histograms)(block, wanted.tolist(), here, halo) for block in blocks.ravel()]
        passes.append(Pass(grid, blocks, dask.delayed(label_levels)(tree_merged(counted, merged_histograms))))
        step = np.array(stride)
        first = (np.array(shift) + (step - 1) / 2) * np.array(spacing)
        edge = viewer_edge * step * np.array(spacing)
        levels.append(Level(error_phys=float((step * np.array(spacing)).max()), origin=tuple(first[::-1]), cell_edge=tuple(edge[::-1])))
    return levels, passes


def drawn(levels: list[Level], passes: list[Pass]) -> list[Level]:
    """``levels`` with their fragments. Every label's level is counted first, over all chunks, and the chunks are read again to be drawn: a
    window is never held from one to the other."""
    cuts = dask.compute([p.cut for p in passes])[0]
    tiles = [[dask.delayed(tiles_of)(np.array(index) * p.grid.memory_edge, p.windows[index], p.grid, cut) for index in np.ndindex(p.windows.shape)]
             for p, cut in zip(passes, cuts, strict=True)]
    return _assembled(levels, dask.compute(tiles)[0])


def _assembled(levels: list[Level], computed: list[list[list[tuple[tuple[int, ...], Fragment]]]]) -> list[Level]:
    """``levels`` with the fragments of their ``computed`` chunks."""
    for level, chunks in zip(levels, computed, strict=True):
        level.fragments = [fragment for tiles in chunks for _, fragment in tiles]
        cells = [fragment.cell for fragment in level.fragments]
        if len(cells) != len(set(cells)):
            raise ValueError(f"two memory chunks made a tile of the same cell at the level of error {level.error_phys}")
    return levels


def mesh_levels(data: da.Array, labels: Sequence[int], origin_voxels: Sequence[float], spacing: Sequence[float], memory_edge: int,
                sigma: float | Sequence[float], viewer_edge: int = VIEWER_EDGE) -> list[Level]:
    """``lazy_levels``, drawn."""
    return drawn(*lazy_levels(data, labels, origin_voxels, spacing, memory_edge, sigma, viewer_edge))
