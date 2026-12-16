"""The levels of a labelled volume as lazy tiles."""
from __future__ import annotations

from typing import Sequence

import dask
import dask.array as da
import numpy as np
from dask.array.overlap import overlap
from dask.delayed import Delayed

from organella.arrays.chunks import tree_merged
from organella.geometry.levels import Fragment, Level
from organella.geometry.meshing.chunk import Grid, tiles_of
from organella.geometry.meshing.pyramid import padded, pooled, strides
from organella.geometry.meshing.surface import halo_for, histograms, levels as label_levels, merged_histograms, sigma_per_axis

# Background voxels round the volume, so that a surface at its border is closed.
BORDER = 2
# Samples along each side of a viewer chunk, at every level.
VIEWER_EDGE = 128


def memory_edge_for(chunk_edge: int) -> int:
    """The memory chunk of a run that reads in chunks of ``chunk_edge``: the most whole viewer chunks that fit in it, at least one."""
    return max(chunk_edge // VIEWER_EDGE, 1) * VIEWER_EDGE


def _roomy(volume: da.Array, edge: int, halo: int) -> da.Array:
    """``volume`` with background added where its last chunk of ``edge`` would be narrower than the halo: dask makes such a chunk wider by taking
    from the one before, and then a chunk's border is no longer a border of the cells."""
    pads = [(0, halo - n % edge) if 0 < n % edge < halo else (0, 0) for n in volume.shape]
    return da.pad(volume, pads, mode="constant", constant_values=0)


def lazy_levels(data: da.Array, labels: Sequence[int], origin_voxels: Sequence[float], spacing: Sequence[float], memory_edge: int,
                sigma: float | Sequence[float], viewer_edge: int = VIEWER_EDGE) -> tuple[list[Level], list[list[Delayed]]]:
    """The levels of the labels ``labels`` of ``data`` (finest first, without fragments) and, for each, the lazy ``[(cell, fragment)]`` of every
    memory chunk. A memory chunk is ``memory_edge`` samples along each side, a whole number of the ``viewer_edge`` of a tile. A vertex's id is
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
    chunks: list[list[Delayed]] = []
    for level, stride in enumerate(steps):
        if level:
            volume = pooled(volume, tuple(a // b for a, b in zip(stride, steps[level - 1], strict=True)))
        here = tuple(b / s for b, s in zip(blur, stride, strict=True))
        halo = halo_for(here)
        grid = Grid(tuple(spacing), stride, shift, viewer_edge, memory_edge, position, here, halo)
        windows = overlap(_roomy(volume, memory_edge, halo).rechunk(memory_edge), depth=halo, boundary=0)
        blocks = windows.to_delayed()
        counted = [dask.delayed(histograms)(block, wanted.tolist(), here, halo) for block in blocks.ravel()]
        cut = dask.delayed(label_levels)(tree_merged(counted, merged_histograms))
        chunks.append([dask.delayed(tiles_of)(np.array(index) * memory_edge, blocks[index], grid, cut) for index in np.ndindex(blocks.shape)])
        step = np.array(stride)
        first = (np.array(shift) + (step - 1) / 2) * np.array(spacing)
        edge = viewer_edge * step * np.array(spacing)
        levels.append(Level(error_phys=float((step * np.array(spacing)).max()), origin=tuple(first[::-1]), cell_edge=tuple(edge[::-1])))
    return levels, chunks


def assemble(levels: list[Level], computed: list[list[list[tuple[tuple[int, ...], Fragment]]]]) -> list[Level]:
    """``levels`` with the fragments of their ``computed`` chunks."""
    for level, chunks in zip(levels, computed, strict=True):
        level.fragments = [fragment for tiles in chunks for _, fragment in tiles]
        cells = [fragment.cell for fragment in level.fragments]
        if len(cells) != len(set(cells)):
            raise ValueError(f"two memory chunks made a tile of the same cell at the level of error {level.error_phys}")
    return levels


def mesh_levels(data: da.Array, labels: Sequence[int], origin_voxels: Sequence[float], spacing: Sequence[float], memory_edge: int,
                sigma: float | Sequence[float], viewer_edge: int = VIEWER_EDGE) -> list[Level]:
    """``lazy_levels``, computed."""
    levels, chunks = lazy_levels(data, labels, origin_voxels, spacing, memory_edge, sigma, viewer_edge)
    return assemble(levels, dask.compute(chunks)[0])
