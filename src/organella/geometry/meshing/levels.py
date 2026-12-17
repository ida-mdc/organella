"""The levels of a labelled volume as tiles, made by two passes over a tree of memory chunks.

Each memory chunk of the finest level is read with a halo wide enough for every level above it. It does its work and pools its window one
level down. The pooled windows of the memory chunks under one memory chunk of the next level (2 x 2 x 2, or fewer along an axis that is not
halved) make that chunk's window, which does its work and is pooled in turn, up to the coarsest level. Every level's memory chunk has the
same number of samples, and so has its viewer chunk; a window is held only until its parent is made.

The first pass counts each label's blurred values at every level (``surface.histograms``), which give the label its level of cut there
(``surface.levels``). The second pass draws each label's tiles at that level.
"""
from __future__ import annotations

from typing import Any, Callable, Sequence

import dask
import dask.array as da
import numpy as np
from dask.delayed import Delayed

from organella.arrays.budget import holding_windows
from organella.geometry.levels import Fragment, Level
from organella.geometry.meshing.chunk import Grid, tiles_of
from organella.geometry.meshing.pyramid import padded, pooled, strides
from organella.geometry.meshing.surface import halo_for, histograms, levels as cut_levels, merged_histograms, sigma_per_axis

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


def _window(volume: _Lazy, start: tuple[int, ...], edge: int, halo: tuple[int, ...]) -> np.ndarray:
    """The memory chunk of ``volume`` that starts at ``start``, with ``halo`` samples round it along each axis: background beyond the volume."""
    shape = volume.array.shape
    low = [s - h for s, h in zip(start, halo, strict=True)]
    high = [min(s + edge, n) + h for s, n, h in zip(start, shape, halo, strict=True)]
    inside = tuple(slice(max(a, 0), min(b, n)) for a, b, n in zip(low, high, shape, strict=True))
    part = volume.array[inside].compute(scheduler="sync")
    return np.pad(part, [(max(-a, 0), max(b - n, 0)) for a, b, n in zip(low, high, shape, strict=True)])


# What a memory chunk does with its window: ``(origin, window, grid, extra)``, ``window`` with ``grid.halo`` samples round the core that starts at
# sample ``origin``, ``extra`` what the pass hands each chunk of the level.
Work = Callable[[np.ndarray, np.ndarray, Grid, Any], Any]


def _counted(origin: np.ndarray, window: np.ndarray, grid: Grid, extra: None) -> dict:
    return histograms(window, list(grid.position), grid.sigma, grid.halo)


def _tiles(origin: np.ndarray, window: np.ndarray, grid: Grid, cut: dict[int, float]) -> list:
    return tiles_of(origin, window, grid, cut)


def _cuts(parts: list[dict]) -> dict[int, float]:
    return cut_levels(merged_histograms(parts))


def _done(window: np.ndarray, index: tuple[int, ...], carried: tuple[int, ...], grid: Grid, factors: tuple[int, ...] | None, work: Work,
          extra: Any) -> tuple[Any, np.ndarray | None]:
    """What ``work`` makes of the memory chunk ``index``, from its ``window`` with ``carried`` samples round its core along each axis, and the
    window pooled by ``factors`` for the level above (none at the coarsest). An axis with less round it than the grid's halo is one chunk long,
    so what is missing is background."""
    fitted = window[tuple(slice(max(c - grid.halo, 0), n - max(c - grid.halo, 0)) for c, n in zip(carried, window.shape, strict=True))]
    fitted = np.pad(fitted, [(max(grid.halo - c, 0),) * 2 for c in carried])
    with holding_windows(window):
        result = work(np.array(index) * grid.memory_edge, fitted, grid, extra)
    if factors is None:
        return result, None
    spare = [c % f for c, f in zip(carried, factors, strict=True)]     # what does not pool into a whole sample above is left out
    return result, pooled(window[tuple(slice(e, n - e) for e, n in zip(spare, window.shape, strict=True))], factors)


def _leaf(volume: _Lazy, index: tuple[int, ...], carried: tuple[int, ...], grid: Grid, factors: tuple[int, ...] | None, work: Work, extra: Any):
    return _done(_window(volume, tuple(i * grid.memory_edge for i in index), grid.memory_edge, carried), index, carried, grid, factors, work, extra)


def _parent(pieces: list[np.ndarray], children: list[tuple[int, ...]], below: tuple[int, ...], index: tuple[int, ...], shape: tuple[int, ...],
            carried: tuple[int, ...], grid: Grid, factors: tuple[int, ...] | None, work: Work, extra: Any):
    """A memory chunk made of the pooled windows of its ``children``, whose level halves each axis by ``below``."""
    start = np.array(index) * grid.memory_edge
    end = np.minimum(start + grid.memory_edge, shape)
    window = np.zeros(tuple(end - start + 2 * np.array(carried)), pieces[0].dtype)
    for piece, child in zip(pieces, children, strict=True):
        at = np.array(child) * grid.memory_edge // np.array(below) - start      # where the child's pooled window starts in this one
        window[tuple(slice(a, a + n) for a, n in zip(at, piece.shape, strict=True))] = piece
    return _done(window, index, carried, grid, factors, work, extra)


def _tree(volume: _Lazy, counts: list, shapes: list, rises: list, factors: list, carried: list, grids: list[Grid], work: Work,
          extras: Sequence[Any]) -> list[list[Delayed]]:
    """One pass over the tree: for each level, what ``work`` makes of each of its memory chunks, lazily; ``extras`` is handed to the chunks
    of each level."""
    nodes = {index: dask.delayed(_leaf, nout=2)(volume, index, carried[0], grids[0], factors[0], work, extras[0]) for index in np.ndindex(counts[0])}
    done = [[result for result, _ in nodes.values()]]
    for k in range(1, len(grids)):
        below, nodes = nodes, {}
        for index in np.ndindex(counts[k]):
            children = [child for child in (tuple(i * f + c for i, f, c in zip(index, rises[k - 1], offset, strict=True))
                                            for offset in np.ndindex(rises[k - 1])) if child in below]
            nodes[index] = dask.delayed(_parent, nout=2)([below[c][1] for c in children], children, rises[k - 1], index, shapes[k],
                                                         carried[k], grids[k], factors[k], work, extras[k])
        done.append([result for result, _ in nodes.values()])
    return done


def lazy_levels(data: da.Array, labels: Sequence[int], origin_voxels: Sequence[float], spacing: Sequence[float], memory_edge: int,
                sigma: float | Sequence[float], viewer_edge: int = VIEWER_EDGE) -> tuple[list[Level], list[list[Delayed]]]:
    """The levels of the labels ``labels`` of ``data`` (finest first, without fragments) and, for each, the lazy ``[(cell, fragment)]`` of every
    memory chunk. A memory chunk is ``memory_edge`` samples along each side, a whole number of the ``viewer_edge`` of a tile. A vertex's id is
    its label's place in ``labels``. ``origin_voxels`` is where the volume's first voxel is in its own frame (z, y, x), ``spacing`` a voxel's
    edge in µm (z, y, x), ``sigma`` the blur (see ``surface.sigma_per_axis``). Every level is blurred by the same width in µm."""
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
    shapes = [tuple(n // s for n, s in zip(volume.shape, step, strict=True)) for step in steps]
    counts = [tuple(-(-n // memory_edge) for n in shape) for shape in shapes]
    grids = [Grid(tuple(spacing), step, shift, viewer_edge, memory_edge, position, here, halo_for(here))
             for step in steps for here in [tuple(b / s for b, s in zip(blur, step, strict=True))]]
    rises = [tuple(a // b for a, b in zip(above, here, strict=True)) for here, above in zip(steps, steps[1:])]   # how each level is pooled into the next
    factors: list[tuple[int, ...] | None] = [*rises, None]
    # The halo read round a chunk of the finest level along each axis: once pooled, enough for every level with more than one chunk along it.
    reach = tuple(max([grids[k].halo * steps[k][a] for k in range(len(steps)) if counts[k][a] > 1], default=0) for a in range(len(steps[0])))
    carried = [tuple(r // s for r, s in zip(reach, step, strict=True)) for step in steps]
    lazy = _Lazy(volume)
    counted = _tree(lazy, counts, shapes, rises, factors, carried, grids, _counted, [None] * len(grids))
    cuts = [dask.delayed(_cuts)(parts) for parts in counted]
    tiles = _tree(lazy, counts, shapes, rises, factors, carried, grids, _tiles, cuts)
    levels = []
    for step in steps:
        first = (np.array(shift) + (np.array(step) - 1) / 2) * np.array(spacing)
        edge = viewer_edge * np.array(step) * np.array(spacing)
        levels.append(Level(error_phys=float((np.array(step) * np.array(spacing)).max()), origin=tuple(first[::-1]), cell_edge=tuple(edge[::-1])))
    return levels, tiles


def assembled(levels: list[Level], computed: list[list[list[tuple[tuple[int, ...], Fragment]]]]) -> list[Level]:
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
    levels, tiles = lazy_levels(data, labels, origin_voxels, spacing, memory_edge, sigma, viewer_edge)
    return assembled(levels, dask.compute(tiles)[0])
