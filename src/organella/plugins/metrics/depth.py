"""``depth``: how deep inside the object each structure's centroid sits, the distance to the nearest voxel outside the object mask.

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

from organella.arrays.chunks import merged_chunk_reports
from organella.core import RowType, Sample
from organella.core.contracts import Result
from organella.core.settings import Settings


class Depth:
    NAME = "depth"
    NEEDS = ("centroids",)
    PROVIDES = ()
    ROWS = (RowType.ENTITY,)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        names = list(sample.structures)
        depths = dict.fromkeys(names)
        located = {name: c for name, c in found["centroids"].items() if c is not None}
        if sample.object_mask is not None and located:
            mask = sample.structures[sample.object_mask].foreground
            boundary = dask.compute(boundary_voxels(mask))[0]
            at = np.clip(np.rint(np.array(list(located.values()))).astype(np.int64), 0, np.array(sample.shape) - 1)
            inside = mask.vindex[tuple(at.T)].compute()
            depths.update(zip(located, np.where(inside, depth_phys(boundary, np.array(sample.voxel_size.size), at.astype(float)), 0.0).tolist(), strict=True))
        return Result({RowType.ENTITY: pl.DataFrame({"entity_name": names, "polar_depth": list(depths.values())})})


def _outside_and_touching(chunk: np.ndarray) -> np.ndarray:
    return ndimage.binary_dilation(chunk, structure=np.ones((3,) * chunk.ndim, bool)) & ~chunk


def _coordinates(origin: np.ndarray, chunk: np.ndarray) -> np.ndarray:
    """A named function, so the task has a name in dask's graph."""
    return np.argwhere(chunk) + origin


def boundary_voxels(mask: da.Array) -> Delayed:
    """Voxel coordinates ``(n, ndim)`` of every voxel outside the mask that touches it.

    Read chunk by chunk; dask's argwhere builds an index array of the whole volume.
    """
    touching = mask.map_overlap(_outside_and_touching, depth=1, boundary=0, dtype=bool)
    return merged_chunk_reports(touching, _coordinates, np.concatenate)


def depth_phys(boundary: np.ndarray, voxel_edge: np.ndarray, at_voxel: np.ndarray) -> np.ndarray:
    """Distance from each voxel in ``at_voxel`` to the nearest boundary voxel; NaN when nothing is outside."""
    if not len(boundary):
        return np.full(len(at_voxel), np.nan)
    return cKDTree(boundary * voxel_edge).query(at_voxel * voxel_edge)[0]
