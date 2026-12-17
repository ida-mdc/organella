"""Every label of a memory chunk as the tiles it gives, in the units the viewer reads."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

import numpy as np

from organella.geometry.levels import Fragment
from organella.geometry.tileset import glb
from organella.geometry.meshing.surface import surfaces


@dataclass(frozen=True)
class Grid:
    """Where a level's samples are, and how they are cut. All per-axis values are in array order (z, y, x)."""
    spacing: tuple[float, ...]          # µm of one voxel of the finest volume
    stride: tuple[int, ...]             # voxels of the finest volume in a sample of this level, along each axis
    shift: tuple[float, ...]            # the finest volume's voxel (z, y, x) that its padded array starts at
    viewer_edge: int                    # samples along each side of a tile
    memory_edge: int                    # samples along each side of a memory chunk's core
    position: dict[int, int]            # a label's place in the structure, which is the id of its vertices
    sigma: tuple[float, ...]            # the blur's standard deviation in samples of this level, along each axis
    halo: int                           # samples read on every side of a memory chunk
    spill: Path | None = None           # where the tiles are written as they are made, so none is held in memory; None keeps them


def physical(samples: np.ndarray, grid: Grid) -> np.ndarray:
    """Points given in samples of a level (z, y, x) in µm (x, y, z). A sample stands for the block of finest voxels it was pooled from, so it is
    at their middle."""
    stride = np.array(grid.stride)
    voxels = samples * stride + (stride - 1) / 2 + np.array(grid.shift)
    return (voxels * np.array(grid.spacing))[:, ::-1].astype(np.float32)


def tiles_of(origin: np.ndarray, window: np.ndarray, grid: Grid, cut: dict[int, float]) -> list[tuple[tuple[int, ...], Fragment]]:
    """The tiles ``(cell, fragment)`` of one memory chunk: ``window`` is it with ``grid.halo`` samples on every side, ``origin`` the sample its
    core starts at, ``cut`` each label's level. A tile is the cell of ``grid.viewer_edge`` samples a triangle lies in. A cell lies in one chunk,
    as the chunk is a whole number of cells, and a triangle of the chunk's cells never leaves it, so a triangle on the plane that ends the
    chunk is put in the chunk's last cell."""
    cells_per_side = grid.memory_edge // grid.viewer_edge
    present = {label: level for label, level in cut.items() if label in grid.position}
    cells: dict[tuple, list] = {}
    for label, (samples, faces) in surfaces(window, present, grid.sigma, grid.halo).items():
        samples = samples + origin
        inside = np.floor((samples[faces].mean(axis=1) - origin) / grid.viewer_edge).astype(np.int64).clip(0, cells_per_side - 1)
        at = inside + origin // grid.viewer_edge
        keys, which = np.unique(at, axis=0, return_inverse=True)
        for k, key in enumerate(keys):
            used, local = np.unique(faces[which.ravel() == k], return_inverse=True)
            cells.setdefault(tuple(int(v) for v in key[::-1]), []).append(
                (physical(samples[used], grid), local.reshape(-1, 3), np.full(len(used), grid.position[label], np.uint32)))
    return [(cell, _fragment(cell, parts, grid.spill)) for cell, parts in cells.items()]


def _fragment(cell: tuple[int, ...], parts: list, spill: Path | None) -> Fragment:
    starts = np.cumsum([0] + [len(xyz) for xyz, _, _ in parts])[:-1]
    xyz, faces, ids = (np.concatenate([p[0] for p in parts]), np.concatenate([p[1] + s for p, s in zip(parts, starts, strict=True)]),
                       np.concatenate([p[2] for p in parts]))
    data = glb(xyz, faces, ids)
    labels = tuple(int(i) for i in np.unique(ids))
    if spill is None:
        return Fragment(cell, data, len(xyz), len(faces), labels)
    path = spill / f"{uuid4().hex}.glb"
    path.write_bytes(data)
    return Fragment(cell, path, len(xyz), len(faces), labels)
