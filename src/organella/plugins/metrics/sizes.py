"""``sizes``: how big the object, each structure and each instance is, and where their centres are.

The first metric of a run. One read of every structure gives each instance's voxel count, centroid, second moments and bounding box
(the product ``stats``), which the other metrics work from.

    object rows    voxel size, extent, segmented size, object size, object centre
    entity rows    total size, instance count, size (of a mask)
    instance rows  size
"""
from __future__ import annotations

from functools import reduce
from typing import Any, Mapping

import dask
import dask.array as da
import numpy as np
import polars as pl

import organella.core.columns as columns
from organella.arrays.per_label import counts_and_centroids
from organella.core import Kind, RowType, Sample, Structure
from organella.core.contracts import Result
from organella.core.rows import instance_columns, stacked
from organella.core.settings import Settings


class Sizes:
    NAME = "sizes"
    NEEDS = ()
    # stats:     per structure, a row per instance (one for a mask): id, count, centroid c0.., moments v00.., box lo0.. hi0.. (voxels)
    # centroids: per structure, the centroid of all its voxels (voxels), None when it is empty
    # centre:    the object's centre (µm, array order), the origin of the polarity columns; None when nothing was segmented
    PROVIDES = ("stats", "centroids", "centre")
    ROWS = (RowType.OBJECT, RowType.ENTITY, RowType.INSTANCE)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        structures = list(sample.structures.values())
        # One compute for all, so every array is read once.
        whole, *stats, segmented = dask.compute(
            counts_and_centroids(sample.centre_region.astype(np.uint8)),
            *(_counts(s) for s in structures),
            _covered_voxels(sample))
        stats = dict(zip((s.name for s in structures), stats, strict=True))
        edge = np.array(sample.voxel_size.size)
        centre = None if whole.height == 0 else np.array(whole.select(f"c{i}" for i in range(len(edge))).row(0)) * edge
        instances = [instance_columns(s.name, stats[s.name]["id"], **{
                         f"instance_{columns.size(len(edge))}": stats[s.name]["count"].to_numpy() * sample.voxel_size.volume})
                     for s in sample.labelled() if settings.instances and stats[s.name].height]
        return Result(
            {RowType.OBJECT: _object_row(sample, whole, centre, segmented),
             RowType.ENTITY: _entity_rows(sample, stats),
             RowType.INSTANCE: stacked(instances)},
            {"stats": stats, "centroids": {name: _centroid(s) for name, s in stats.items()}, "centre": centre})


def _counts(structure: Structure):
    """Count, centroid, moments and box of each instance; a mask is one instance."""
    return counts_and_centroids(structure.data if structure.kind is Kind.LABEL else structure.foreground.astype(np.uint8))


def _covered_voxels(sample: Sample):
    """How many voxels at least one structure other than the object mask covers. The structures' sizes add up to more where they overlap."""
    covered = [s.foreground for s in sample.structures.values() if s.name != sample.object_mask]
    return dask.delayed(int)(reduce(da.logical_or, covered).sum()) if covered else dask.delayed(0)


def _centroid(stats: pl.DataFrame) -> np.ndarray | None:
    """The centroid in voxels of all of a structure's instances together."""
    if stats.height == 0:
        return None
    centres = stats.select(c for c in stats.columns if c[0] == "c" and c[1:].isdigit()).to_numpy()
    return (centres * stats["count"].to_numpy()[:, None]).sum(axis=0) / stats["count"].sum()


def _object_row(sample: Sample, whole: pl.DataFrame, centre: np.ndarray | None, segmented: int) -> pl.DataFrame:
    axes, edge = sample.voxel_size.axes, sample.voxel_size.size
    row = {
        "imported_path_short": sample.group,
        **{f"pixel_size_{a}": e for a, e in zip(axes, edge, strict=True)},
        **{f"size_{a}": n for a, n in zip(axes, sample.shape, strict=True)},
        "object_mask_name": sample.object_mask,
        "spatial_dims": len(edge),
        columns.segmented_size(len(edge)): float(segmented) * sample.voxel_size.volume,
    }
    if sample.object_mask:
        row[columns.object_size(len(edge))] = float(whole["count"].sum()) * sample.voxel_size.volume
    if centre is not None:
        row.update({f"object_center_{a}": float(c) for a, c in zip(axes, centre, strict=True)})
    return pl.DataFrame([row])


def _entity_rows(sample: Sample, stats: dict[str, pl.DataFrame]) -> pl.DataFrame:
    ndim, rows = len(sample.voxel_size.size), []
    for s in sample.structures.values():
        total = float(stats[s.name]["count"].sum()) * sample.voxel_size.volume
        row = {"entity_name": s.name, "entity_kind": s.kind.value, columns.total_size(ndim): total,
               "instance_count": stats[s.name].height if s.kind is Kind.LABEL else None}
        if s.kind is Kind.MASK and stats[s.name].height:
            row[columns.size(ndim)] = total
        rows.append(row)
    return pl.DataFrame(rows, schema_overrides={"instance_count": pl.Int64}, infer_schema_length=None)
