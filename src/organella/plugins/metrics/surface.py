"""``surface``: the boundary of each instance and each mask (surface area in a volume, perimeter in a plane), and how round it is
(sphericity, circularity), by ITK's Crofton estimate.

    entity rows    boundary, roundness (of a mask)
    instance rows  boundary, roundness
"""
from __future__ import annotations

from typing import Any, Mapping

import dask.array as da
import numpy as np
import polars as pl
import SimpleITK as sitk
from dask.delayed import Delayed

import organella.core.columns as columns
from organella.arrays.chunks import windowed
from organella.arrays.windows import box, over_instances
from organella.core import Kind, RowType, Sample
from organella.core.contracts import Result
from organella.core.rows import instance_columns, stacked
from organella.core.settings import Settings


class Surface:
    NAME = "surface"
    NEEDS = ("stats",)
    PROVIDES = ()
    ROWS = (RowType.ENTITY, RowType.INSTANCE)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        ndim, spacing = len(sample.voxel_size.size), tuple(sample.voxel_size.size)
        boundary, roundness = columns.boundary(ndim), columns.roundness(ndim)
        masks, instances = [], []
        for s in sample.structures.values():
            stats = found["stats"][s.name]
            if not stats.height or (s.kind is Kind.LABEL and not settings.instances):
                continue
            labelled = s.kind is Kind.LABEL
            shape = pl.concat(over_instances(
                s.data if labelled else s.foreground, stats,
                lambda data, low, high, label: lazy_boundary(data, low, high, label if labelled else None, spacing, settings.coarse_voxels),
                settings.surface_batch))
            if labelled:
                instances.append(instance_columns(s.name, stats["id"], **{f"instance_{boundary}": shape["boundary"],
                                                                          f"instance_{roundness}": shape["roundness"]}))
            else:
                masks.append({"entity_name": s.name, boundary: shape["boundary"][0], roundness: shape["roundness"][0]})
        return Result({RowType.ENTITY: pl.DataFrame(masks), RowType.INSTANCE: stacked(instances)})


def _crofton(window: np.ndarray, label: int | None, spacing_phys: tuple[float, ...]) -> pl.DataFrame:
    """The estimate for one region, padded with background so a region at the edge is bounded like any other."""
    region = np.pad(window == label if label is not None else window > 0, 1)
    if not region.any():
        return pl.DataFrame({"boundary": [np.nan], "roundness": [np.nan]})
    image = sitk.GetImageFromArray(region.astype(np.uint8))
    image.SetSpacing(tuple(float(s) for s in reversed(spacing_phys)))  # ITK orders x, y, z
    statistics = sitk.LabelShapeStatisticsImageFilter()
    statistics.SetComputePerimeter(True)
    statistics.Execute(image)
    return pl.DataFrame({"boundary": [statistics.GetPerimeter(1)], "roundness": [statistics.GetRoundness(1)]})


def lazy_boundary(data: da.Array, low: np.ndarray, high: np.ndarray, label: int | None,
                 spacing_phys: tuple[float, ...], max_voxels: int) -> Delayed:
    """The estimate for the box ``low``..``high`` (inclusive), as a one-row frame.

    A box over ``max_voxels`` is coarsened: every n-th-voxel cube along each axis counts as inside if any of its voxels is, with the
    spacing grown to match. Picking every n-th voxel instead would lose a structure thinner than n voxels, or part of it. The price:
    a shape is thickened by about half a step, so a ball's area reads a few percent high (about 11% at a step of 3).
    """
    ndim = len(low)
    step = max(1, int(np.ceil((np.prod(high - low + 1) / max_voxels) ** (1 / ndim))))
    if step == 1:
        return windowed(box(data, low, high), _crofton, label, tuple(spacing_phys))
    whole = box(data, low, high)
    inside = whole > 0 if label is None else whole == label
    short = [-n % step for n in inside.shape]
    inside = da.pad(inside, [(0, p) for p in short], constant_values=False)
    inside = da.coarsen(np.any, inside.rechunk([max(step, c // step * step) for c in inside.chunksize]), dict.fromkeys(range(ndim), step))
    return windowed(inside, _crofton, None, tuple(s * step for s in spacing_phys))

