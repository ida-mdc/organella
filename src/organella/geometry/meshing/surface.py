"""The surface of each label in a chunk of a volume: the label blurred by a Gaussian and cut, by marching cubes, where the blur crosses
``CUT``. A cut below a half keeps a sheet one voxel thin, whose blur stays below a half, and moves a flat wall out by about half the blur's
width.
"""
from __future__ import annotations

from typing import Sequence

import numpy as np
from scipy import ndimage
from skimage.measure import marching_cubes

# The blur is cut off this many standard deviations out.
TRUNCATE = 3.0
# Where the blurred label is cut.
CUT = 0.3


def sigma_per_axis(sigma: float | Sequence[float], spacing: Sequence[float]) -> tuple[float, ...]:
    """The blur's standard deviation in voxels of each axis (z, y, x): one ``sigma`` is in voxels of the finest axis and the same width in µm
    along every axis; three are one per axis."""
    if isinstance(sigma, (int, float)):
        finest = min(spacing)
        return tuple(float(sigma) * finest / s for s in spacing)
    return tuple(float(s) for s in sigma)


def halo_for(sigma: Sequence[float]) -> int:
    """Samples read on every side of a chunk so that the blur of its samples, and of the one past its last, is what it is in the whole volume."""
    return int(np.ceil(TRUNCATE * max(sigma))) + 2


def _found(window: np.ndarray, labels: Sequence[int]) -> dict[int, tuple[slice, ...]]:
    """The labels of ``labels`` that are in ``window``, each with the smallest box that holds its samples."""
    boxes = ndimage.find_objects(window, max_label=int(max(labels, default=0)))
    return {label: boxes[label - 1] for label in labels if 0 < label <= len(boxes) and boxes[label - 1] is not None}


def _blurred(window: np.ndarray, label: int, where: tuple[slice, ...], sigma: Sequence[float], halo: int) -> tuple[np.ndarray, np.ndarray]:
    """The blur of ``label`` in the box ``where`` of ``window`` grown by ``halo`` on every side, and where that box starts in the window.
    A label whose voxels are all in the halo still blurs into the core."""
    low = np.array([max(w.start - halo, 0) for w in where])
    high = np.array([min(w.stop + halo, n) for w, n in zip(where, window.shape, strict=True)])
    box = window[tuple(slice(int(a), int(b)) for a, b in zip(low, high, strict=True))] == label
    return ndimage.gaussian_filter(box.astype(np.float32), sigma, truncate=TRUNCATE, mode="constant"), low


def surfaces(window: np.ndarray, labels: Sequence[int], sigma: Sequence[float], halo: int) -> dict[int, tuple[np.ndarray, np.ndarray]]:
    """The triangles of each of ``labels`` for the cells whose lower corner is in the core of ``window``: vertices in samples from the core's
    first (z, y, x) and faces. Cells that straddle a border of the core belong to the chunk on their lower side alone, so the chunks'
    triangles meet along their borders without overlapping."""
    found = {}
    for label, where in _found(window, labels).items():
        field, low = _blurred(window, label, where, sigma, halo)
        # Samples from the core's first to one past its last: a cell has its lower corner in the core, and its upper one a sample on.
        first = np.maximum(halo - low, 0)
        last = np.minimum(np.array(window.shape) - halo - low + 1, field.shape)
        if np.any(last - first < 2):
            continue
        part = field[tuple(slice(int(a), int(b)) for a, b in zip(first, last, strict=True))]
        if part.max() < CUT or part.min() >= CUT:
            continue
        vertices, faces, _, _ = marching_cubes(part, level=CUT, allow_degenerate=False)
        found[label] = (vertices + first + low - halo, faces)
    return found
