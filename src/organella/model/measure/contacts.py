"""Which instances of one structure touch, and how closely.

Contacts are only between instances of the same structure, and only for labelled structures.
Two mitochondria touching are a network of mitochondria.
A mitochondrion touching the nucleus is instead a distance to the nucleus, which the distance rows carry.
The gap is the smallest voxel-to-voxel distance, so instances sharing a face are one voxel step apart, not zero.
"""
from __future__ import annotations

from itertools import product

import dask
import dask.array as da
import numpy as np
import polars as pl
from dask.delayed import Delayed

from organella.model.core.settings import Settings
from organella.model.core import Sample, VoxelSize
from organella.model.measure.transform import distance_to_voxels
from organella.model.measure.windows import box, over_instances

_PAIRS = {"a": pl.Int64, "b": pl.Int64, "gap": pl.Float64}
# An instance whose box, widened by the contact distance, has more than this many voxels is searched a tile at a time.
# Otherwise a network that runs through the whole cell would be read and transformed whole.
WHOLE_WINDOW_VOXELS = 50_000_000
TILE_EDGE = 128


def _gaps_around(window: np.ndarray, label: int, spacing_um: tuple[float, ...], max_gap_um: float) -> pl.DataFrame:
    """Gaps from instance ``label`` to every other instance in a window that reaches ``max_gap_um`` past it."""
    others = (window > 0) & (window != label)
    if not others.any():
        return pl.DataFrame(schema=_PAIRS)
    to_this_one = distance_to_voxels(window == label, spacing_um)
    nearest = pl.DataFrame({"b": window[others], "gap": to_this_one[others].astype(np.float64)}).group_by("b").min()
    # The gaps come from a float32 distance transform, so a gap exactly as wide as the limit can read a rounding step above
    # it (three 0.1 µm voxels give 0.30000001, not 0.3). The limit is rounded the same way before the comparison.
    return nearest.filter(pl.col("gap") <= float(np.float32(max_gap_um)) * (1 + 1e-6)).select(
        pl.min_horizontal(pl.lit(label), pl.col("b")).cast(pl.Int64).alias("a"),
        pl.max_horizontal(pl.lit(label), pl.col("b")).cast(pl.Int64).alias("b"),
        "gap",
    )


def _gaps_in_tile(window: np.ndarray, label: int, spacing_um: tuple[float, ...], max_gap_um: float) -> pl.DataFrame:
    if not (window == label).any():
        return pl.DataFrame(schema=_PAIRS)
    return _gaps_around(window, label, spacing_um, max_gap_um)


def lazy_gaps(data: da.Array, low: np.ndarray, high: np.ndarray, label: int, voxel_size: VoxelSize,
              max_gap_um: float) -> Delayed:
    """The pairs instance ``label`` is in contact with, as a frame of ``a``, ``b`` and ``gap``.

    A big instance is searched in tiles, each widened by the contact distance. A tile gives only distances between real
    voxels, so none is smaller than the truth. The tile that holds the nearer voxel of a pair finds its exact gap.
    The closest gap is kept when the frames are merged.
    """
    pad = np.array(voxel_size.voxels_within(max_gap_um))
    spacing = tuple(voxel_size.um)
    if np.prod(high - low + 1 + 2 * pad, dtype=np.float64) <= WHOLE_WINDOW_VOXELS:
        return dask.delayed(_gaps_around)(box(data, low, high, pad=pad), label, spacing, max_gap_um)
    tiles = [dask.delayed(_gaps_in_tile)(box(data, np.array(start), np.minimum(np.array(start) + TILE_EDGE - 1, high), pad=pad),
                                         label, spacing, max_gap_um)
             for start in product(*(range(int(lo), int(hi) + 1, TILE_EDGE) for lo, hi in zip(low, high)))]
    return dask.delayed(pl.concat)(tiles)


def merged(frames: list[pl.DataFrame], entity: str) -> pl.DataFrame:
    """Each pair once, at the closer of the two gaps its instances found, sorted so a report is reproducible."""
    pairs = pl.concat(frames) if frames else pl.DataFrame(schema=_PAIRS)
    return (pairs.group_by("a", "b").agg(pl.col("gap").min()).sort("a", "b")
            .select(pl.lit(entity).alias("contact_entity"), pl.col("a").alias("contact_label_a"),
                    pl.col("b").alias("contact_label_b"), pl.col("gap").alias("contact_gap_um")))


def contacts_of(sample: Sample, per_structure: dict[str, pl.DataFrame], settings: Settings) -> pl.DataFrame:
    """Each pair of instances of one structure within the contact distance of each other."""
    tables = []
    for s in sample.labelled():
        if per_structure[s.name].height < 2:
            continue
        frames = over_instances(s.data, per_structure[s.name],
                                lambda data, low, high, label: lazy_gaps(data, low, high, label, sample.voxel_size, settings.contact_max_um),
                                settings.surface_batch)
        tables.append(merged(frames, s.name))
    return pl.concat(tables) if tables else merged([], "")
