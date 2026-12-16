"""The levels of a labelled volume as lazy tiles."""
from __future__ import annotations

from typing import Sequence

import dask
import dask.array as da
import numpy as np
from dask.array.overlap import overlap
from dask.delayed import Delayed

from organella.arrays.chunks import over_chunks
from organella.geometry.levels import Fragment, Level
from organella.meshing.chunk import Grid, tiles_of
from organella.meshing.pyramid import levels_needed, padded, pooled
from organella.meshing.surface import HALO

# Background voxels round the volume, so that a surface at its border is closed.
BORDER = 2


def lazy_levels(data: da.Array, labels: Sequence[int], origin_voxels: Sequence[float], spacing: Sequence[float], memory_edge: int,
                viewer_edge: int) -> tuple[list[Level], list[list[Delayed]]]:
    """The levels of the labels ``labels`` of ``data`` (finest first, without fragments) and, for each, the lazy ``[(cell, fragment)]`` of every
    memory chunk. A memory chunk is ``memory_edge`` samples along each side, a whole number of the ``viewer_edge`` of a tile. A vertex's id is
    its label's place in ``labels``. ``origin_voxels`` is where the volume's first voxel is in its own frame (z, y, x), ``spacing`` a voxel's
    edge in µm (z, y, x)."""
    if memory_edge % viewer_edge:
        raise ValueError(f"a memory chunk of {memory_edge} is not a whole number of viewer chunks of {viewer_edge}")
    wanted = np.asarray(sorted(int(v) for v in labels))
    kept = da.map_blocks(lambda block: np.where(np.isin(block, wanted), block, 0).astype(block.dtype), data, dtype=data.dtype)
    count = levels_needed(tuple(n + 2 * BORDER for n in data.shape), viewer_edge)
    volume = padded(kept, BORDER, count)
    position = {int(label): i for i, label in enumerate(labels)}
    shift = tuple(float(o) - BORDER for o in origin_voxels)
    levels: list[Level] = []
    chunks: list[list[Delayed]] = []
    for level in range(count):
        grid = Grid(tuple(spacing), 2 ** level, shift, viewer_edge, memory_edge, position)
        windows = overlap(volume.rechunk(memory_edge), depth=HALO, boundary=0)
        chunks.append([piece for _, piece in over_chunks(tiles_of, [windows], grid)])
        edge = viewer_edge * grid.stride
        first = (np.array(shift) + (grid.stride - 1) / 2) * np.array(spacing)
        levels.append(Level(error_phys=float(max(spacing)) * grid.stride, origin=tuple(first[::-1]),
                            cell_edge=(edge * spacing[2], edge * spacing[1], edge * spacing[0])))
        if level + 1 < count:
            volume = pooled(volume)
    return levels, chunks


def assemble(levels: list[Level], computed: list[list[list[tuple[tuple[int, ...], Fragment]]]]) -> list[Level]:
    """``levels`` with the fragments of their ``computed`` chunks."""
    for level, chunks in zip(levels, computed, strict=True):
        level.fragments = [fragment for tiles in chunks for _, fragment in tiles]
    return levels


def mesh_levels(data: da.Array, labels: Sequence[int], origin_voxels: Sequence[float], spacing: Sequence[float], memory_edge: int,
                viewer_edge: int) -> list[Level]:
    """``lazy_levels``, computed."""
    levels, chunks = lazy_levels(data, labels, origin_voxels, spacing, memory_edge, viewer_edge)
    return assemble(levels, dask.compute(chunks)[0])
