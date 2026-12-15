"""``polarity``: where things sit as seen from the object's centre, the direction and distance of each centroid,
and which directions the object itself fills.

    object rows    polar_shape_counts, polar_shape_reach: how many of the object's voxels lie in each direction, and how far out
    entity rows    polar_* (of a mask): direction and distance of its centroid
    instance rows  instance_polar_*: direction and distance of the centroid; instance_polar_spread_deg with --polarity-spread
"""
from __future__ import annotations

import json
from typing import Any, Mapping

import dask
import dask.array as da
import numpy as np
import polars as pl
from dask.delayed import Delayed

from organella.arrays.aggregation import Aggregation, Read, aggregate
from organella.arrays.chunks import over_chunks, tree_merged
from organella.core import Kind, RowType, Sample
from organella.core.contracts import Result
from organella.core.rows import instance_columns, stacked
from organella.core.settings import Settings


class Polarity:
    NAME = "polarity"
    NEEDS = ("stats", "centroids", "centre")
    PROVIDES = ()
    ROWS = (RowType.OBJECT, RowType.ENTITY, RowType.INSTANCE)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        centre, stats = found["centre"], found["stats"]
        if centre is None:   # nothing was segmented
            return Result()
        edge = np.array(sample.voxel_size.size)
        counts, reach = dask.compute(direction_profile(sample.centre_region, edge, centre))[0]
        shape = {"polar_shape_counts": json.dumps(counts.astype(int).tolist()), "polar_shape_reach": json.dumps(np.round(reach, 3).tolist())}
        masks = [{"entity_name": s.name, **{k: float(v[0]) for k, v in polarity((found["centroids"][s.name] * edge - centre)[None, :]).items()}}
                 for s in sample.structures.values() if s.kind is Kind.MASK and stats[s.name].height]
        instances = []
        for s in sample.labelled():
            if not (settings.instances and stats[s.name].height):
                continue
            offsets = stats[s.name].select(f"c{i}" for i in range(len(edge))).to_numpy() * edge - centre
            spread = {"instance_polar_spread_deg": _spreads(s.data, stats[s.name], edge, centre, settings)} if settings.polarity_spread else {}
            instances.append(instance_columns(s.name, stats[s.name]["id"], **spread,
                                              **{f"instance_{k}": v for k, v in polarity(offsets).items()}))
        return Result({RowType.OBJECT: pl.DataFrame([shape]), RowType.ENTITY: pl.DataFrame(masks), RowType.INSTANCE: stacked(instances)})


# The grid that directions are counted on. A plane has this many angles. A volume has this many bins in z by this many in azimuth.
# The z bins are an equal share of the sphere each, so every bin spans the same solid angle.
PLANE_BINS = 360
VOLUME_BINS = 32


def _direction_bins(units: np.ndarray, ndim: int) -> tuple[np.ndarray, tuple[int, ...]]:
    """The flat bin of each unit vector on the equal-share grid, and the grid's shape."""
    if ndim == 2:
        angle = np.arctan2(units[:, 0], units[:, 1])
        return np.clip(((angle + np.pi) / (2 * np.pi) * PLANE_BINS).astype(int), 0, PLANE_BINS - 1), (PLANE_BINS,)
    z = np.clip(((units[:, 0] + 1) / 2 * VOLUME_BINS).astype(int), 0, VOLUME_BINS - 1)
    azimuth = np.clip(((np.arctan2(units[:, 1], units[:, 2]) + np.pi) / (2 * np.pi) * VOLUME_BINS).astype(int), 0, VOLUME_BINS - 1)
    return z * VOLUME_BINS + azimuth, (VOLUME_BINS, VOLUME_BINS)


def _binned(offsets_phys: np.ndarray) -> tuple[np.ndarray, np.ndarray, tuple[int, ...]]:
    """The distance of each offset, the direction bin of each offset that has one, and the shape of the bin grid."""
    dist = np.linalg.norm(offsets_phys, axis=1)
    bins, shape = _direction_bins(offsets_phys[dist > 0] / dist[dist > 0, None], offsets_phys.shape[1])
    return dist, bins, shape


def direction_counts(offsets_phys: np.ndarray) -> np.ndarray:
    """How many of the offsets ``(n, ndim)`` point into each bin of an equal-share grid of directions: ``(360,)`` for a
    plane, ``(32, 32)`` (z, azimuth) for a volume. An offset of 0 has no direction and is not counted."""
    _, bins, shape = _binned(offsets_phys)
    return np.bincount(bins, minlength=int(np.prod(shape))).reshape(shape)


def direction_reach(offsets_phys: np.ndarray) -> np.ndarray:
    """The furthest offset in µm in each bin of the same grid as `direction_counts`, 0 where a bin has none: the outline of
    whatever the offsets are of, seen from the centre."""
    dist, bins, shape = _binned(offsets_phys)
    reach = np.zeros(int(np.prod(shape)))
    np.maximum.at(reach, bins, dist[dist > 0])
    return reach.reshape(shape)


def _block_directions(origin: np.ndarray, block: np.ndarray, voxel_edge: np.ndarray, centre_phys: np.ndarray) -> np.ndarray:
    offsets = (np.argwhere(block) + origin) * voxel_edge - centre_phys
    return np.stack([direction_counts(offsets), direction_reach(offsets)])


def _merged_directions(parts: list[np.ndarray]) -> np.ndarray:
    return np.stack([sum(p[0] for p in parts), np.maximum.reduce([p[1] for p in parts])])


def direction_profile(region: da.Array, voxel_edge: np.ndarray, centre_phys: np.ndarray) -> Delayed:
    """The directions the object's own voxels lie in as seen from its centre, and how far out they reach in each.

    This is what a structure scattered anywhere in the object would be spread over.
    The two grids are stacked: the counts, then the reach in µm."""
    return tree_merged([part for _, part in over_chunks(_block_directions, [region], voxel_edge, centre_phys)], _merged_directions)


def polarity(offsets_phys: np.ndarray) -> dict[str, np.ndarray]:
    """From offsets ``(n, ndim)`` in array order: distance, unit vector, and azimuth and elevation (a plane: one angle).

    A point at the centre has distance 0 and NaN direction.
    """
    dist = np.linalg.norm(offsets_phys, axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        units = np.where(dist[:, None] > 0, offsets_phys / dist[:, None], np.nan)
    if offsets_phys.shape[1] == 2:
        ny, nx = units.T
        return {"polar_dist": dist, "polar_ny": ny, "polar_nx": nx,
                "polar_angle_deg": np.degrees(np.arctan2(ny, nx))}
    nz, ny, nx = units.T
    return {"polar_dist": dist, "polar_nz": nz, "polar_ny": ny, "polar_nx": nx,
            "polar_az_deg": np.degrees(np.arctan2(ny, nx)),
            "polar_el_deg": np.degrees(np.arcsin(np.clip(nz, -1.0, 1.0)))}


def _units(read: Read, block: np.ndarray, voxel_edge: np.ndarray, centre_phys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The label and the unit vector from the object centre of each voxel of ``block`` that is in an instance and not at the centre."""
    where = np.argwhere(block)
    labels = block[tuple(where.T)]
    offsets = (where + read.origin) * voxel_edge - centre_phys
    radius = np.linalg.norm(offsets, axis=1)
    keep = radius > 0
    return labels[keep], offsets[keep] / radius[keep, None]


def _sums_per_label(labels: np.ndarray, columns: np.ndarray) -> pl.DataFrame:
    """The sum of each column of ``columns (n, k)`` per label, with the number of rows, as a frame of ``label``, ``n`` and ``s0``..."""
    return pl.DataFrame({"label": labels.astype(np.int64), **{f"s{i}": c for i, c in enumerate(columns.T)}}).group_by("label").agg(
        pl.len().alias("n"), pl.all().exclude("label").sum())


def _direction_sums(read: Read, block: np.ndarray, voxel_edge: np.ndarray, centre_phys: np.ndarray) -> pl.DataFrame:
    labels, units = _units(read, block, voxel_edge, centre_phys)
    return _sums_per_label(labels, units)


def _angle_sums(read: Read, block: np.ndarray, voxel_edge: np.ndarray, centre_phys: np.ndarray,
                means: pl.DataFrame) -> pl.DataFrame:
    """Per label, the sum of the angle between each voxel's direction and the instance's mean direction, and of its square."""
    labels, units = _units(read, block, voxel_edge, centre_phys)
    if not len(labels):
        return pl.DataFrame(schema={"label": pl.Int64, "n": pl.UInt32, "s0": pl.Float64, "s1": pl.Float64})
    table = means.sort("label")
    row = np.searchsorted(table["label"].to_numpy(), labels)
    angle = np.arccos(np.clip(np.einsum("ij,ij->i", units, table.select(pl.all().exclude("label")).to_numpy()[row]), -1.0, 1.0))
    return _sums_per_label(labels, np.stack([angle, angle * angle], axis=1))


def _summed(frames: list[pl.DataFrame]) -> pl.DataFrame:
    return pl.concat(frames).group_by("label").agg(pl.all().exclude("label").sum())


DIRECTIONS = Aggregation(_direction_sums, _summed)       # pass 1: per label, the sum of its voxels' unit vectors
ANGLES = Aggregation(_angle_sums, _summed)               # pass 2: per label, the sums of the angle to the mean direction and of its square


def directions(data: da.Array, edge: np.ndarray, centre: np.ndarray) -> pl.DataFrame:
    """Pass 1: per label, its voxel count ``n`` and the sum of the unit vectors from the centre to its voxels, ``s0``..."""
    return dask.compute(aggregate(DIRECTIONS, data, edge, centre))[0]


def mean_directions(first: pl.DataFrame) -> pl.DataFrame:
    """The unit mean direction of each label of pass 1, ``s0``...; a zero sum stays zero."""
    length = np.linalg.norm(first.select(pl.all().exclude("label", "n")).to_numpy(), axis=1)
    return first.select("label", *(pl.col(c) / pl.Series(np.where(length > 0, length, 1.0)) for c in first.columns if c.startswith("s")))


def angles(data: da.Array, edge: np.ndarray, centre: np.ndarray, means: pl.DataFrame) -> pl.DataFrame:
    """Pass 2: per label, the sums ``s0`` of the angle between a voxel's direction and the mean direction, and ``s1`` of its square."""
    return dask.compute(aggregate(ANGLES, data, edge, centre, means))[0]


def spread_of(first: pl.DataFrame, second: pl.DataFrame) -> pl.DataFrame:
    """Per label, ``spread``: the standard deviation of that angle, in degrees; NaN for fewer than three voxels."""
    table = first.select("label", "n").join(second.select("label", pl.col("s0").alias("angle"), pl.col("s1").alias("angle2")), on="label", how="left").sort("label")
    n = table["n"].fill_null(0).to_numpy().astype(np.float64)
    with np.errstate(invalid="ignore", divide="ignore"):
        mean_angle = table["angle"].to_numpy() / n
        variance = np.maximum(table["angle2"].to_numpy() / n - mean_angle ** 2, 0.0)
    return table.select("label", "n").with_columns(spread=pl.Series(np.where(n >= 3, np.degrees(np.sqrt(variance)), np.nan)))


def _spreads(data: da.Array, stats: pl.DataFrame, edge: np.ndarray, centre: np.ndarray, settings: Settings) -> np.ndarray:
    """How wide a range of directions each instance covers as seen from the object centre, in degrees: a compact granule
    reads near zero, a strand wrapping the object reads large. It is the standard deviation of the angle between a voxel's
    direction and the instance's mean direction. NaN for fewer than three voxels at distinct directions.

    Two passes over the chunks, each adding up per label (``directions``, then ``angles`` round the mean it gives). A label that
    spans chunks needs nothing more.
    """
    first = directions(data, edge, centre)
    spread = spread_of(first, angles(data, edge, centre, mean_directions(first)))
    return pl.DataFrame({"label": stats["id"].cast(pl.Int64)}).join(spread, on="label", how="left")["spread"].to_numpy()
