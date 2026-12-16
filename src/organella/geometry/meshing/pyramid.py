"""The volume at ever coarser resolutions: at each level the axes at most half as long as the longest are halved, and all axes when none is,
so a volume whose voxels are longer along one axis first becomes about as fine along every axis."""
from __future__ import annotations

import dask.array as da
import numpy as np


def _majority(blocks: np.ndarray, axis: tuple[int, ...] | None = None) -> np.ndarray:
    """The label that most voxels of each block have, the background only in a block of nothing else."""
    axis = tuple(range(blocks.ndim)) if axis is None else axis       # dask calls it once with no axis, on an empty array, to learn its dtype
    votes = np.moveaxis(blocks, axis, range(-len(axis), 0))
    votes = votes.reshape(*votes.shape[:-len(axis)], -1)
    counts = (votes[..., :, None] == votes[..., None, :]).sum(-1) * (votes > 0)
    return np.take_along_axis(votes, counts.argmax(-1)[..., None], -1)[..., 0]


def pooled(labels: da.Array, factors: tuple[int, ...]) -> da.Array:
    """``labels`` with every block of ``factors`` voxels (2 or 1 along each axis) one voxel. Its shape must be a multiple of them. A thin
    object keeps one voxel of its own where a block has any of it, and a block with several labels takes the one with most of it."""
    return da.coarsen(_majority, labels, dict(enumerate(factors)))


def strides(shape: tuple[int, ...], spacing: tuple[float, ...], viewer_edge: int, limit: int = 10) -> list[tuple[int, ...]]:
    """For each level, the finest first, how many voxels of the finest volume a sample spans along each axis, until the whole volume is one
    viewer chunk of ``viewer_edge`` samples or there are ``limit`` levels."""
    out = [tuple(1 for _ in shape)]
    while len(out) < limit and max(-(-n // s) for n, s in zip(shape, out[-1], strict=True)) > viewer_edge:
        size = [d * s for d, s in zip(spacing, out[-1], strict=True)]
        halved = [2 * d <= max(size) for d in size]
        out.append(tuple(s * (2 if h or not any(halved) else 1) for s, h in zip(out[-1], halved, strict=True)))
    return out


def padded(labels: da.Array, border: int, coarsest: tuple[int, ...]) -> da.Array:
    """``labels`` with ``border`` background voxels before and after, and after enough for each axis to be a multiple of the ``coarsest``
    level's stride along it."""
    return da.pad(labels, [(border, border + -(n + 2 * border) % m) for n, m in zip(labels.shape, coarsest, strict=True)],
                  mode="constant", constant_values=0)
