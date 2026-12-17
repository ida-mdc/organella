"""The surface of each label in a chunk of a volume: the label blurred by a Gaussian and cut, by marching cubes, where the blur crosses the
label's level.

The level of a label is the one at which the blurred label holds as many samples as the label has voxels, so the surface keeps the label's
volume, but never above half the blur's highest value in the label, so a thin label that the blur leaves below a half is still drawn. Every
chunk counts the blurred values of its labels (``histograms``); the counts of all chunks give each label its level (``levels``); then every
chunk draws its labels at those levels (``surfaces``). Each level of the pyramid has levels of its own.
"""
from __future__ import annotations

from typing import Sequence

import numpy as np
from scipy import ndimage
from skimage.measure import marching_cubes

# The blur is cut off this many standard deviations out.
TRUNCATE = 3.0
# How finely the blurred values are counted, between 0 and 1.
BINS = 1024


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


def histograms(window: np.ndarray, labels: Sequence[int], sigma: Sequence[float], halo: int) -> dict[int, tuple[int, np.ndarray, float]]:
    """For each label in the core of ``window`` (the chunk with ``halo`` samples on every side): its voxels there, how many of its blurred
    values there fall in each of ``BINS`` steps from 0 to 1, and the highest."""
    core = tuple(slice(halo, n - halo) for n in window.shape)
    found = {}
    for label, where in _found(window, labels).items():
        field, low = _blurred(window, label, where, sigma, halo)
        inside = tuple(slice(max(halo - int(a), 0), max(n - halo - int(a), 0)) for a, n in zip(low, window.shape, strict=True))
        values = field[inside]
        count = int((window[core] == label).sum())
        found[label] = (count, np.histogram(values, bins=BINS, range=(0.0, 1.0))[0], float(values.max(initial=0.0)))
    return found


def merged_histograms(parts: list[dict[int, tuple[int, np.ndarray, float]]]) -> dict[int, tuple[int, np.ndarray, float]]:
    out: dict[int, tuple[int, np.ndarray, float]] = {}
    for part in parts:
        for label, (count, counts, top) in part.items():
            if label in out:
                c, h, t = out[label]
                out[label] = (c + count, h + counts, max(t, top))
            else:
                out[label] = (count, counts.copy(), top)
    return out


def levels(merged: dict[int, tuple[int, np.ndarray, float]]) -> dict[int, float]:
    """Each label's level: the highest step at which at least as many blurred values lie at or above it as the label has voxels, but never
    above half its highest value."""
    edges = np.linspace(0.0, 1.0, BINS + 1)
    out = {}
    for label, (count, counts, top) in merged.items():
        above = np.cumsum(counts[::-1])[::-1]               # how many values lie in each step or above it
        reached = np.nonzero(above >= count)[0]
        level = edges[reached[-1]] if len(reached) else edges[1]
        out[label] = float(min(max(level, edges[1]), top / 2))
    return out


def surfaces(window: np.ndarray, cut: dict[int, float], sigma: Sequence[float], halo: int) -> dict[int, tuple[np.ndarray, np.ndarray]]:
    """The triangles of each label of ``cut``, at its level, for the cells whose lower corner is in the core of ``window``: vertices in samples from the
    core's first (z, y, x) and faces. Cells that straddle a border of the core belong to the chunk on their lower side alone, so the chunks'
    triangles meet along their borders without overlapping."""
    found = {}
    for label, where in _found(window, list(cut)).items():
        level = cut[label]
        field, low = _blurred(window, label, where, sigma, halo)
        # Samples from the core's first to one past its last: a cell has its lower corner in the core, and its upper one a sample on.
        first = np.maximum(halo - low, 0)
        last = np.minimum(np.array(window.shape) - halo - low + 1, field.shape)
        if np.any(last - first < 2):
            continue
        part = field[tuple(slice(int(a), int(b)) for a, b in zip(first, last, strict=True))]
        if part.max() < level or part.min() >= level:
            continue
        vertices, faces, _, _ = marching_cubes(part, level=level, allow_degenerate=False)
        found[label] = (vertices + first + low - halo, faces)
    return found
