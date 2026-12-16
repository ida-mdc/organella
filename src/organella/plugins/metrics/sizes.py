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
from dask.delayed import Delayed

import organella.core.columns as columns
from organella.arrays.aggregation import Aggregation, Read, aggregate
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

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> dict[int, Result]:
        structures = list(sample.structures.values())
        cells = sample.objects.map
        # One compute for all, so every array is read once.
        whole, *by_structure, segmented = dask.compute(
            counts_and_centroids(sample.centre_region.astype(np.uint8), cells),
            *(_counts(s, cells) for s in structures),
            _covered_voxels(sample, cells))
        edge = np.array(sample.voxel_size.size)
        nothing = empty_stats(len(edge))
        results = {}
        for cell in sample.objects.ids:
            stats = {s.name: found_[cell] if cell in found_ else nothing for s, found_ in zip(structures, by_structure, strict=True)}
            own = whole.get(cell, nothing)
            centre = None if own.height == 0 else np.array(own.select(f"c{i}" for i in range(len(edge))).row(0)) * edge
            instances = [instance_columns(s.name, stats[s.name]["id"], **{
                             f"instance_{columns.size(len(edge))}": stats[s.name]["count"].to_numpy() * sample.voxel_size.volume})
                         for s in sample.labelled() if settings.instances and stats[s.name].height]
            results[cell] = Result(
                {RowType.OBJECT: _object_row(sample, own, centre, segmented.get(cell, 0)),
                 RowType.ENTITY: _entity_rows(sample, stats),
                 RowType.INSTANCE: stacked(instances)},
                {"stats": stats, "centroids": {name: _centroid(s) for name, s in stats.items()}, "centre": centre})
        return results


def _counts(structure: Structure, cells: da.Array) -> Delayed:
    """Count, centroid, moments and box of each instance, per object; a mask is one instance."""
    return counts_and_centroids(structure.data if structure.kind is Kind.LABEL else structure.foreground.astype(np.uint8), cells)


def _count(read: Read, window: np.ndarray) -> int:
    return int(np.count_nonzero(window))


COUNT = Aggregation(_count, sum)


def _covered_voxels(sample: Sample, cells: da.Array) -> Delayed:
    """How many voxels at least one structure other than the object mask covers, per object. The structures' sizes add up to more where they overlap."""
    covered = [s.foreground for s in sample.structures.values() if s.name != sample.object_mask]
    return aggregate(COUNT, reduce(da.logical_or, covered), cells=cells) if covered else dask.delayed({})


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


def _ids_as_int64(ids: np.ndarray) -> np.ndarray:
    if ids.size and ids.max() > np.iinfo(np.int64).max:
        raise ValueError(f"label id {ids.max()} does not fit int64, which the report stores")
    return ids.astype(np.int64)


def _pairs(ndim: int) -> list[tuple[int, int]]:
    return [(i, j) for i in range(ndim) for j in range(i, ndim)]


def _count_and_sums(read: Read, chunk: np.ndarray) -> pl.DataFrame:
    """Per instance in this chunk: voxel count, sums of each coordinate, sums of each coordinate product."""
    origin = read.origin
    where = np.nonzero(chunk)
    present, inverse = np.unique(chunk[where], return_inverse=True)
    coords = [c.astype(np.float64) + o for c, o in zip(where, origin, strict=True)]
    sums = {f"s{i}": np.bincount(inverse, weights=c, minlength=present.size).astype(np.float64)
            for i, c in enumerate(coords)}
    cross = {f"m{i}{j}": np.bincount(inverse, weights=coords[i] * coords[j], minlength=present.size).astype(np.float64)
             for i, j in _pairs(chunk.ndim)}
    corners = pl.DataFrame({"id": inverse, **{f"c{i}": c for i, c in enumerate(coords)}}).group_by("id").agg(
        *(pl.col(f"c{i}").min().alias(f"lo{i}") for i in range(chunk.ndim)),
        *(pl.col(f"c{i}").max().alias(f"hi{i}") for i in range(chunk.ndim)),
    ).sort("id").drop("id")
    return pl.DataFrame({"id": present, "count": np.bincount(inverse, minlength=present.size).astype(np.int64),
                         **sums, **cross}).hstack(corners)


def summed(reports: list[pl.DataFrame]) -> pl.DataFrame:
    """Counts and moments add; a bounding box takes the smallest low corner and the largest high corner."""
    columns = [c for c in reports[0].columns if c != "id"]
    return pl.concat(reports).group_by("id").agg(
        *(pl.col(c).min() if c.startswith("lo") else pl.col(c).max() if c.startswith("hi") else pl.col(c).sum()
          for c in columns))


def _counted(total: pl.DataFrame) -> pl.DataFrame:
    total = total.sort("id")
    n = np.maximum(total["count"].to_numpy(), 1)
    ndim = sum(c.startswith("s") for c in total.columns)
    centre = [total[f"s{i}"].to_numpy() / n for i in range(ndim)]
    return pl.DataFrame({
        "id": _ids_as_int64(total["id"].to_numpy()),
        "count": total["count"],
        **{f"c{i}": c for i, c in enumerate(centre)},
        **{f"v{i}{j}": total[f"m{i}{j}"].to_numpy() / n - centre[i] * centre[j] for i, j in _pairs(ndim)},
        **{f"{side}{i}": total[f"{side}{i}"].to_numpy().astype(np.int64) for side in ("lo", "hi") for i in range(ndim)},
    })


STATS = Aggregation(_count_and_sums, summed, _counted)       # per instance: counts and coordinate sums add; the centroid and moments are taken once


def counts_and_centroids(labels: da.Array, cells: da.Array | None = None) -> Delayed:
    """A frame of ``id``, ``count``, the centroid ``c0``, ``c1``..., the covariance ``v00``, ``v01``... of each
    instance's voxel coordinates, and its bounding box ``lo0``..``hi0``.. (inclusive), ids ascending. With ``cells``, a frame per object."""
    return aggregate(STATS, labels, cells=cells)


def empty_stats(ndim: int) -> pl.DataFrame:
    """The statistics of a structure with no instance."""
    return pl.DataFrame(schema={"id": pl.Int64, "count": pl.Int64, **{f"c{i}": pl.Float64 for i in range(ndim)},
                                **{f"v{i}{j}": pl.Float64 for i, j in _pairs(ndim)},
                                **{f"{side}{i}": pl.Int64 for side in ("lo", "hi") for i in range(ndim)}})
