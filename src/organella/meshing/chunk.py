"""Every label of a memory chunk as the tiles it gives, in the units the viewer reads."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from organella.geometry.levels import Fragment
from organella.geometry.tileset import glb
from organella.meshing.surface import HALO, _cells_samples, label_surface


@dataclass(frozen=True)
class Grid:
    """Where a level's samples are, and how they are cut. All per-axis values are in array order (z, y, x)."""
    spacing: tuple[float, ...]          # µm of one voxel of the finest volume
    stride: int                         # voxels of the finest volume in a sample of this level
    shift: tuple[float, ...]            # the finest volume's voxel (z, y, x) that its padded array starts at
    viewer_edge: int                    # samples along each side of a tile
    memory_edge: int                    # samples along each side of a memory chunk's core
    position: dict[int, int]            # a label's place in the structure, which is the id of its vertices


def physical(samples: np.ndarray, grid: Grid) -> np.ndarray:
    """Points given in samples of a level (z, y, x) in µm (x, y, z). A sample stands for the block of finest voxels it was pooled from, so it is
    at their middle."""
    voxels = samples * grid.stride + (grid.stride - 1) / 2 + np.array(grid.shift)
    return (voxels * np.array(grid.spacing))[:, ::-1].astype(np.float32)


def tiles_of(origin: np.ndarray, window: np.ndarray, grid: Grid) -> list[tuple[tuple[int, ...], Fragment]]:
    """The tiles ``(cell, fragment)`` of one memory chunk: ``window`` is it with its halo, ``origin`` the sample it starts at in the array of windows,
    which is every chunk's size with its halo before it. A tile is the cell of ``grid.viewer_edge`` samples a triangle lies in, and a cell lies in
    one chunk, as the chunk is a whole number of cells."""
    origin = origin // (grid.memory_edge + 2 * HALO) * grid.memory_edge          # where the core starts in the volume
    spacing = np.array(grid.spacing) * grid.stride
    cells: dict[tuple, list] = {}
    for label in np.unique(window[_cells_samples(window.shape)]):
        found = label_surface(window, int(label), spacing) if label and int(label) in grid.position else None
        if found is None:
            continue
        samples, faces = found[0] + origin, found[1]
        at = np.floor(samples[faces].mean(axis=1) / grid.viewer_edge).astype(np.int64)
        keys, which = np.unique(at, axis=0, return_inverse=True)
        for k, key in enumerate(keys):
            used, local = np.unique(faces[which.ravel() == k], return_inverse=True)
            cells.setdefault(tuple(int(v) for v in key[::-1]), []).append(
                (physical(samples[used], grid), local.reshape(-1, 3), np.full(len(used), grid.position[int(label)], np.uint32)))
    return [(cell, _fragment(cell, parts)) for cell, parts in cells.items()]


def _fragment(cell: tuple[int, ...], parts: list) -> Fragment:
    starts = np.cumsum([0] + [len(xyz) for xyz, _, _ in parts])[:-1]
    xyz, faces, ids = (np.concatenate([p[0] for p in parts]), np.concatenate([p[1] + s for p, s in zip(parts, starts, strict=True)]),
                       np.concatenate([p[2] for p in parts]))
    return Fragment(cell, glb(xyz, faces, ids), len(xyz), len(faces))
