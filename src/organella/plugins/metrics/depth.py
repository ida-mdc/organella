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
            outside, within = dask.compute(boundary_voxels(mask), boundary_voxels(mask, inside=True))
            centres = np.array(list(located.values()), float)
            at = np.clip(np.rint(centres).astype(np.int64), 0, np.array(sample.shape) - 1)
            inside = mask.vindex[tuple(at.T)].compute()
            depths.update(zip(located, np.where(inside, depth_phys(outside, within, np.array(sample.voxel_size.size), centres), 0.0).tolist(), strict=True))
        return Result({RowType.ENTITY: pl.DataFrame({"entity_name": names, "polar_depth": list(depths.values())})})


def _outside_and_touching(chunk: np.ndarray) -> np.ndarray:
    return ndimage.binary_dilation(chunk, structure=np.ones((3,) * chunk.ndim, bool)) & ~chunk


def _inside_and_touching(chunk: np.ndarray) -> np.ndarray:
    return chunk & ndimage.binary_dilation(~chunk, structure=np.ones((3,) * chunk.ndim, bool))


def _coordinates(origin: np.ndarray, chunk: np.ndarray) -> np.ndarray:
    """A named function, so the task has a name in dask's graph."""
    return np.argwhere(chunk) + origin


def boundary_voxels(mask: da.Array, inside: bool = False) -> Delayed:
    """Voxel coordinates ``(n, ndim)`` of every voxel outside the mask that touches it, or with ``inside`` of every voxel of the
    mask that touches the outside. The edge of the volume is neither.

    Read chunk by chunk; dask's argwhere builds an index array of the whole volume.
    """
    touching = mask.map_overlap(_inside_and_touching if inside else _outside_and_touching, depth=1, boundary=True if inside else False, dtype=bool)
    return merged_chunk_reports(touching, _coordinates, np.concatenate)


def depth_phys(outside: np.ndarray, within: np.ndarray, voxel_edge: np.ndarray, at_voxel: np.ndarray) -> np.ndarray:
    """Distance from each point in ``at_voxel`` to the surface of the mask, which lies between the voxels of the mask that touch the
    outside and the voxels outside that touch it: the mean of the distances to the nearest of each. NaN when nothing is outside."""
    if not len(outside) or not len(within):
        return np.full(len(at_voxel), np.nan)
    to = lambda voxels: cKDTree(voxels * voxel_edge).query(at_voxel * voxel_edge)[0]
    return (to(outside) + to(within)) / 2.0
