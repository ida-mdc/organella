"""``contacts``: which instances of one structure touch, and how closely.

Contacts are between instances of the same labelled structure; distances to other structures are the ``distances`` metric.
The gap is the smallest voxel-to-voxel distance, so instances sharing a face are one voxel step apart.

    object rows    contact_count
    contact rows   a row per pair within --contact-max of each other: contact_entity, contact_label_a, contact_label_b, contact_gap
"""
from __future__ import annotations

from typing import Any, Mapping

import dask
import dask.array as da
import numpy as np
import polars as pl
from dask.array.overlap import overlap
from dask.delayed import Delayed
from scipy import ndimage

from organella.arrays.chunks import over_chunks, tree_merged
from organella.arrays.distance_field import distance_to_voxels
from organella.core import RowType, Sample, VoxelSize
from organella.core.contracts import Result
from organella.core.settings import Settings


class Contacts:
    NAME = "contacts"
    NEEDS = ("stats",)
    PROVIDES = ()
    ROWS = (RowType.OBJECT, RowType.CONTACT)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        if not settings.contacts or not settings.instances:
            return Result()
        if settings.contact_max is None and sample.labelled():
            raise ValueError(f"{sample.id}: has labelled structures ({', '.join(s.name for s in sample.labelled())}), so --contact-max is required: "
                             "the largest gap between two instances of one structure that still counts as touching, in the unit of the report. --no-contacts skips contacts.")
        contact_max = settings.contact_max
        tables = []
        for s in sample.labelled():
            stats = found["stats"][s.name]
            if stats.height < 2:
                continue
            assert contact_max is not None      # refused above when there are labelled structures
            frames = dask.compute(chunk_gaps(s.data, sample.voxel_size, contact_max))[0]
            tables.append(merged([frames], s.name))
        pairs = pl.concat(tables) if tables else merged([], "")
        return Result({RowType.OBJECT: pl.DataFrame({"contact_count": [pairs.height]}), RowType.CONTACT: pairs})


_PAIRS = {"a": pl.Int64, "b": pl.Int64, "gap": pl.Float64}


def _gaps_to_larger(window: np.ndarray, label: int, spacing_phys: tuple[float, ...], max_gap: float) -> pl.DataFrame:
    """Gaps from instance ``label`` to every instance with a larger label in a window that reaches ``max_gap`` past it.

    A pair is measured from its smaller label only: the gap is the same from either side.
    """
    others = window > label
    if not others.any():
        return pl.DataFrame(schema=_PAIRS)
    to_this_one = distance_to_voxels(window == label, spacing_phys)
    nearest = pl.DataFrame({"b": window[others], "gap": to_this_one[others].astype(np.float64)}).group_by("b").min()
    # The limit is rounded to float32 like the distances (three 0.1 µm voxels give 0.30000001).
    return nearest.filter(pl.col("gap") <= float(np.float32(max_gap)) * (1 + 1e-6)).select(
        pl.lit(label).cast(pl.Int64).alias("a"), pl.col("b").cast(pl.Int64), "gap")


def _chunk_pairs(origin: np.ndarray, window: np.ndarray, spacing_phys: tuple[float, ...], max_gap: float, pad: tuple[int, ...]) -> pl.DataFrame:
    """The pairs found in one chunk read with a halo of ``pad`` voxels: each label's gaps are measured inside its own box widened by ``pad``."""
    labels, dense = np.unique(window, return_inverse=True)
    if len(labels) < 3:     # background and at most one instance
        return pl.DataFrame(schema=_PAIRS)
    boxes = ndimage.find_objects(dense.reshape(window.shape).astype(np.intp) + 1)
    frames = []
    for label, found in zip(labels, boxes, strict=True):
        if label == 0 or found is None:
            continue
        around = tuple(slice(max(s.start - p, 0), min(s.stop + p, n)) for s, p, n in zip(found, pad, window.shape, strict=True))
        frames.append(_gaps_to_larger(window[around], int(label), spacing_phys, max_gap))
    return _closest(frames)


def _closest(frames: list[pl.DataFrame]) -> pl.DataFrame:
    """Each pair once, at the closest of its gaps."""
    return pl.concat(frames).group_by("a", "b").agg(pl.col("gap").min()) if frames else pl.DataFrame(schema=_PAIRS)


def chunk_gaps(data: da.Array, voxel_size: VoxelSize, max_gap: float) -> Delayed:
    """Every pair of instances within ``max_gap`` of each other, as a frame of ``a``, ``b`` and ``gap``, from one read of each chunk.

    A chunk is read with a halo of the contact distance, so two voxels that close are in one chunk's read whatever the borders.
    The reports of the chunks are merged at the closer gap of each pair.
    """
    pad = voxel_size.voxels_within(max_gap)
    halo = tuple(min(p, n) for p, n in zip(pad, data.shape, strict=True))    # a halo longer than the volume holds nothing past its edge
    padded = overlap(data, depth=halo, boundary=0)
    spacing = tuple(voxel_size.size)
    return tree_merged([report for _, report in over_chunks(_chunk_pairs, [padded], spacing, max_gap, halo)], lambda frames: _closest(frames))


def merged(frames: list[pl.DataFrame], entity: str) -> pl.DataFrame:
    """Each pair once, at the closer of the two gaps its instances found, sorted so a report is reproducible."""
    pairs = pl.concat(frames) if frames else pl.DataFrame(schema=_PAIRS)
    return (pairs.group_by("a", "b").agg(pl.col("gap").min()).sort("a", "b")
            .select(pl.lit(entity).alias("contact_entity"), pl.col("a").alias("contact_label_a"),
                    pl.col("b").alias("contact_label_b"), pl.col("gap").alias("contact_gap")))
