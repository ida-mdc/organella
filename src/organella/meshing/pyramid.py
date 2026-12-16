"""The volume at half, a quarter, ... of its resolution."""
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


def pooled(labels: da.Array) -> da.Array:
    """``labels`` with every 2 x 2 x 2 block of voxels one voxel. Its shape must be even along every axis. A thin object keeps one voxel of
    its own where a block has any of it, and a block with several labels takes the one with most of it."""
    return da.coarsen(_majority, labels, dict.fromkeys(range(labels.ndim), 2))


def levels_needed(shape: tuple[int, ...], viewer_edge: int, limit: int = 10) -> int:
    """How many levels, the finest included, until the whole volume is one viewer chunk."""
    return min(limit, 1 + max(0, int(np.ceil(np.log2(max(max(shape), 1) / viewer_edge)))))


def padded(labels: da.Array, border: int, levels: int) -> da.Array:
    """``labels`` with ``border`` background voxels before and after, and after enough for the shape to halve ``levels - 1`` times evenly."""
    multiple = 2 ** (levels - 1)
    return da.pad(labels, [(border, border + -(n + 2 * border) % multiple) for n in labels.shape], mode="constant", constant_values=0)
