"""The surface of one label in a chunk of a volume."""
from __future__ import annotations

from typing import Sequence

import edt
import numpy as np
from skimage.measure import marching_cubes

# Voxels read on every side of a chunk. A cell of the core's last plane has a sample one past it, and the distance there is to a voxel across the
# surface, which for a sample next to it is at most the diagonal of a voxel (under two voxels) further: so the distance is exact for the cells of the core.
HALO = 3


def signed_distance(binary: np.ndarray, spacing: Sequence[float] | np.ndarray) -> np.ndarray:
    """Distance of every voxel to the nearest voxel across the surface, positive inside and negative outside. Its zero is halfway between a
    voxel of the label and one that is not."""
    anisotropy = tuple(float(s) for s in spacing)
    inside = edt.edt(np.ascontiguousarray(binary), anisotropy=anisotropy, black_border=False)
    return inside - edt.edt(np.ascontiguousarray(~binary), anisotropy=anisotropy, black_border=False)


def _cells_samples(shape: tuple[int, ...]) -> tuple[slice, ...]:
    """The samples of a chunk's window that its cells touch: the core, and one sample past it, the upper corner of the cells on its last plane."""
    return tuple(slice(HALO, n - HALO + 1) for n in shape)


def label_surface(window: np.ndarray, label: int, spacing: Sequence[float] | np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
    """The triangles of ``label`` for the cells whose lower corner is in the core of ``window`` (the chunk with ``HALO`` voxels on every side):
    vertices in voxels from the core's first (z, y, x) and faces, or None where the label has no surface. Cells that straddle a border of the
    core belong to the chunk on their lower side alone, so the chunks' triangles meet along their borders without overlapping."""
    where = np.argwhere(window[_cells_samples(window.shape)] == label)
    if not len(where):
        return None
    low = where.min(axis=0)                                 # from the core's first sample; in the window the box starts as far, less the halo
    high = np.minimum(where.max(axis=0) + 1 + 2 * HALO, window.shape)
    binary = window[tuple(slice(int(a), int(b)) for a, b in zip(low, high, strict=True))] == label
    if binary.all():
        return None
    field = signed_distance(binary, spacing)
    # Samples from the core's first to one past its last: a cell has its lower corner in the core, and its upper one a sample on.
    first = np.maximum(HALO - low, 0)
    last = np.minimum(np.array(window.shape) - HALO - low + 1, binary.shape)
    if np.any(last - first < 2):
        return None
    try:
        vertices, faces, _, _ = marching_cubes(field[tuple(slice(int(a), int(b)) for a, b in zip(first, last, strict=True))], level=0.0, allow_degenerate=False)
    except (ValueError, RuntimeError):                      # the field has no sign change here
        return None
    return vertices + first + low - HALO, faces
