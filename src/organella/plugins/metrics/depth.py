"""``depth``: how deep inside the object each structure's centroid sits, the distance to the surface of the object mask: half way
between the mask's outermost voxels and the voxels just outside it.

    entity rows    polar_depth: 0 where the centroid falls outside the object; empty without an object mask
"""
from __future__ import annotations

from typing import Any, Mapping

import dask
import dask.array as da
import numpy as np
import polars as pl
from dask.delayed import Delayed
from scipy import ndimage
from scipy.spatial import cKDTree

from organella.arrays.aggregation import Aggregation, Read, aggregate
from organella.core import RowType, Sample
from organella.core.contracts import Result
from organella.core.settings import Settings


class Depth:
    NAME = "depth"
    NEEDS = ("centroids",)
    PROVIDES = ()
    ROWS = (RowType.ENTITY,)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> dict[int, Result]:
        names, cells = list(sample.structures), sample.objects.ids
        depths = {cell: dict.fromkeys(names) for cell in cells}
        located = {cell: {name: c for name, c in found[cell]["centroids"].items() if c is not None} for cell in cells}
        if sample.object_mask is not None and any(located.values()):
            mask, map_ = sample.structures[sample.object_mask].foreground, sample.objects.map
            outside, within = dask.compute(boundary_voxels(mask, cells=map_), boundary_voxels(mask, inside=True, cells=map_))
            for cell, here in located.items():
                if not here or cell not in within:
                    continue
                centres = np.array(list(here.values()), float)
                at = np.clip(np.rint(centres).astype(np.int64), 0, np.array(sample.shape) - 1)
                inside = map_.vindex[tuple(at.T)].compute() == cell
                found_depth = depth_phys(outside.get(cell, np.empty((0, len(sample.shape)))), within[cell], np.array(sample.voxel_size.size), centres)
                depths[cell].update(zip(here, np.where(inside, found_depth, 0.0).tolist(), strict=True))
        return {cell: Result({RowType.ENTITY: pl.DataFrame({"entity_name": names, "polar_depth": list(depths[cell].values())})}) for cell in cells}


def _surface_voxels(read: Read, window: np.ndarray, inside: bool) -> np.ndarray:
    """The coordinates, in the volume, of the chunk's voxels outside the mask that touch it, or with ``inside`` of its mask voxels that
    touch the outside. Past the volume's edge is neither: the halo there is background for the first and mask for the second."""
    mask = window.astype(bool)
    near = np.ones((3,) * mask.ndim, bool)
    if inside:
        for axis in range(mask.ndim):
            if read.origin[axis] == 0:
                mask[(slice(None),) * axis + (slice(0, read.halo[axis]),)] = True
            if read.last[axis]:
                mask[(slice(None),) * axis + (slice(mask.shape[axis] - read.halo[axis], None),)] = True
        touching = mask & ndimage.binary_dilation(~mask, structure=near)
    else:
        touching = ndimage.binary_dilation(mask, structure=near) & ~mask
    return np.argwhere(touching[read.core]) + read.origin


SURFACE_VOXELS = Aggregation(_surface_voxels, np.concatenate)


def boundary_voxels(mask: da.Array, inside: bool = False, cells: da.Array | None = None) -> Delayed:
    """Voxel coordinates ``(n, ndim)`` of every voxel outside the mask that touches it, or with ``inside`` of every voxel of the
    mask that touches the outside. The edge of the volume is neither. With ``cells``, per object: the mask is the object's own voxels,
    and every other voxel is outside it."""
    return aggregate(SURFACE_VOXELS, mask, inside, halo=1, cells=cells)


def depth_phys(outside: np.ndarray, within: np.ndarray, voxel_edge: np.ndarray, at_voxel: np.ndarray) -> np.ndarray:
    """Distance from each point in ``at_voxel`` to the surface of the mask, which lies between the voxels of the mask that touch the
    outside and the voxels outside that touch it: the mean of the distances to the nearest of each. NaN when nothing is outside."""
    if not len(outside) or not len(within):
        return np.full(len(at_voxel), np.nan)
    to = lambda voxels: cKDTree(voxels * voxel_edge).query(at_voxel * voxel_edge)[0]
    return (to(outside) + to(within)) / 2.0
