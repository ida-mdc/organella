"""Which instances of one structure touch, and how closely.

Contacts are between instances of the same labelled structure. Distances to other structures are in the distance rows.
The gap is the smallest voxel-to-voxel distance, so instances sharing a face are one voxel step apart.
"""
from __future__ import annotations

from itertools import product

import dask.array as da
import numpy as np
import polars as pl
from dask.delayed import Delayed

from organella.core.settings import Settings
from organella.core import Sample, VoxelSize
from organella.plugins.measurements.distance_field import distance_to_voxels
from organella.core.blocks.chunks import tree_merged, windowed
from organella.core.blocks.windows import box, over_instances

_PAIRS = {"a": pl.Int64, "b": pl.Int64, "gap": pl.Float64}
# An instance whose box, widened by the contact distance, has more than this many voxels is searched a tile at a time.
# Otherwise a network that runs through the whole cell would be read and transformed whole.
WHOLE_WINDOW_VOXELS = 50_000_000
TILE_EDGE = 128


def _gaps_around(window: np.ndarray, label: int, spacing_phys: tuple[float, ...], max_gap: float) -> pl.DataFrame:
    """Gaps from instance ``label`` to every other instance in a window that reaches ``max_gap`` past it."""
    others = (window > 0) & (window != label)
    if not others.any():
        return pl.DataFrame(schema=_PAIRS)
    to_this_one = distance_to_voxels(window == label, spacing_phys)
    nearest = pl.DataFrame({"b": window[others], "gap": to_this_one[others].astype(np.float64)}).group_by("b").min()
    # The limit is rounded to float32 like the distances (three 0.1 µm voxels give 0.30000001).
    return nearest.filter(pl.col("gap") <= float(np.float32(max_gap)) * (1 + 1e-6)).select(
        pl.min_horizontal(pl.lit(label), pl.col("b")).cast(pl.Int64).alias("a"),
        pl.max_horizontal(pl.lit(label), pl.col("b")).cast(pl.Int64).alias("b"),
        "gap",
    )


def _gaps_in_tile(window: np.ndarray, label: int, spacing_phys: tuple[float, ...], max_gap: float) -> pl.DataFrame:
    if not (window == label).any():
        return pl.DataFrame(schema=_PAIRS)
    return _gaps_around(window, label, spacing_phys, max_gap)


def lazy_gaps(data: da.Array, low: np.ndarray, high: np.ndarray, label: int, voxel_size: VoxelSize,
              max_gap: float) -> Delayed:
    """The pairs instance ``label`` is in contact with, as a frame of ``a``, ``b`` and ``gap``.

    A big instance is searched in tiles, each widened by the contact distance. The closest gap is kept when the frames are merged.
    """
    pad = np.array(voxel_size.voxels_within(max_gap))
    spacing = tuple(voxel_size.size)
    if np.prod(high - low + 1 + 2 * pad, dtype=np.float64) <= WHOLE_WINDOW_VOXELS:
        return windowed(box(data, low, high, pad=pad), _gaps_around, label, spacing, max_gap)
    tiles = [windowed(box(data, np.array(start), np.minimum(np.array(start) + TILE_EDGE - 1, high), pad=pad),
                      _gaps_in_tile, label, spacing, max_gap)
             for start in product(*(range(int(lo), int(hi) + 1, TILE_EDGE) for lo, hi in zip(low, high)))]
    return tree_merged(tiles, pl.concat)


def merged(frames: list[pl.DataFrame], entity: str) -> pl.DataFrame:
    """Each pair once, at the closer of the two gaps its instances found, sorted so a report is reproducible."""
    pairs = pl.concat(frames) if frames else pl.DataFrame(schema=_PAIRS)
    return (pairs.group_by("a", "b").agg(pl.col("gap").min()).sort("a", "b")
            .select(pl.lit(entity).alias("contact_entity"), pl.col("a").alias("contact_label_a"),
                    pl.col("b").alias("contact_label_b"), pl.col("gap").alias("contact_gap")))


def contacts_of(sample: Sample, per_structure: dict[str, pl.DataFrame], settings: Settings) -> pl.DataFrame:
    """Each pair of instances of one structure within the contact distance of each other."""
    if settings.contact_max is None and sample.labelled():
        raise ValueError(f"{sample.id}: has labelled structures ({', '.join(s.name for s in sample.labelled())}), so --contact-max is required: "
                         "the largest gap between two instances of one structure that still counts as touching, in the unit of the report. --no-contacts skips contacts.")
    tables = []
    for s in sample.labelled():
        if per_structure[s.name].height < 2:
            continue
        frames = over_instances(s.data, per_structure[s.name],
                                lambda data, low, high, label: lazy_gaps(data, low, high, label, sample.voxel_size, settings.contact_max),
                                settings.surface_batch)
        tables.append(merged(frames, s.name))
    return pl.concat(tables) if tables else merged([], "")
