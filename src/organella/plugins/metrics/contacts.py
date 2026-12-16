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
from dask.delayed import Delayed
from scipy import ndimage
from scipy.spatial import cKDTree

from organella.arrays.aggregation import Aggregation, Read, aggregate
from organella.core import RowType, Sample, VoxelSize
from organella.core.contracts import Result
from organella.core.settings import Settings


class Contacts:
    NAME = "contacts"
    NEEDS = ("stats",)
    PROVIDES = ()
    ROWS = (RowType.OBJECT, RowType.CONTACT)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> dict[int, Result]:
        if not settings.contacts or not settings.instances:
            return {}
        if settings.contact_max is None and sample.labelled():
            raise ValueError(f"{sample.id}: has labelled structures ({', '.join(s.name for s in sample.labelled())}), so --contact-max is required: "
                             "the largest gap between two instances of one structure that still counts as touching, in the unit of the report. --no-contacts skips contacts.")
        contact_max = settings.contact_max
        cells = sample.objects.ids
        tables: dict[int, list] = {cell: [] for cell in cells}
        for s in sample.labelled():
            if all(found[cell]["stats"][s.name].height < 2 for cell in cells):
                continue
            assert contact_max is not None      # refused above when there are labelled structures
            frames = dask.compute(chunk_gaps(s.data, sample.voxel_size, contact_max, sample.objects.map))[0]
            for cell, pairs in frames.items():
                tables[cell].append(merged([pairs], s.name))
        results = {}
        for cell in cells:
            pairs = pl.concat(tables[cell]) if tables[cell] else merged([], "")
            results[cell] = Result({RowType.OBJECT: pl.DataFrame({"contact_count": [pairs.height]}), RowType.CONTACT: pairs})
        return results


_PAIRS = {"a": pl.Int64, "b": pl.Int64, "gap": pl.Float64}


def _boundaries(window: np.ndarray) -> np.ndarray:
    """The voxels with a face neighbour of another label, and every voxel on a face of the window (what lies past it is not known).

    The nearest voxels of two instances are always on these: from a voxel with all six neighbours in its instance, a step along the
    axis where the other voxel is farthest off is a step closer.
    """
    edge = np.zeros(window.shape, dtype=bool)
    for axis in range(window.ndim):
        low = tuple(slice(None, -1) if i == axis else slice(None) for i in range(window.ndim))
        high = tuple(slice(1, None) if i == axis else slice(None) for i in range(window.ndim))
        differ = window[low] != window[high]
        edge[low] |= differ
        edge[high] |= differ
        for face in (0, -1):
            edge[tuple(face if i == axis else slice(None) for i in range(window.ndim))] = True
    return edge


def _gaps_to_larger(window: np.ndarray, edge: np.ndarray, own: np.ndarray, label: int, spacing_phys: tuple[float, ...],
                    max_gap: float) -> tuple[np.ndarray, np.ndarray]:
    """Gaps from the voxels ``own`` of instance ``label`` to every instance with a larger label in ``window``, whose ``edge`` is given:
    those labels and the closest gap to each.

    A pair is measured from its smaller label only: the gap is the same from either side.
    """
    nearby = edge & (window > label)
    mine = np.argwhere(edge & own)
    none = (np.empty(0, np.int64), np.empty(0, np.float64))
    if not nearby.any() or not len(mine):
        return none
    spacing = np.array(spacing_phys)
    # The limit is rounded to float32 like the distances (three 0.1 µm voxels give 0.30000001).
    limit = float(np.float32(max_gap)) * (1 + 1e-6)
    others = np.argwhere(nearby)
    gap, _ = cKDTree(mine * spacing).query(others * spacing, distance_upper_bound=limit * (1 + 1e-9))
    close = gap <= limit
    if not close.any():
        return none
    found, at = np.unique(window[tuple(others[close].T)], return_inverse=True)
    closest = np.full(len(found), np.inf)
    np.minimum.at(closest, at.ravel(), gap[close])
    return found.astype(np.int64), closest


def _chunk_pairs(read: Read, window: np.ndarray, spacing_phys: tuple[float, ...], max_gap: float) -> pl.DataFrame:
    """The pairs found in one chunk read with a halo of the contact distance.

    Each label of the chunk's core is measured from its voxels there, in its own box widened by the halo, to the larger labels
    anywhere in the read. Another chunk measures the voxels of the label that lie in it.
    """
    pad = read.halo
    mine = np.zeros_like(window)
    mine[read.core] = window[read.core]
    labels, dense = np.unique(mine, return_inverse=True)
    if len(labels) < 2:
        return pl.DataFrame(schema=_PAIRS)
    boxes = ndimage.find_objects(dense.reshape(window.shape).astype(np.intp) + 1)
    edge = _boundaries(window)
    smaller: list[np.ndarray] = []
    larger: list[np.ndarray] = []
    gaps: list[np.ndarray] = []
    for label, found in zip(labels, boxes, strict=True):
        if label == 0 or found is None:
            continue
        around = tuple(slice(max(s.start - p, 0), min(s.stop + p, n)) for s, p, n in zip(found, pad, window.shape, strict=True))
        b, gap = _gaps_to_larger(window[around], edge[around], mine[around] == label, int(label), spacing_phys, max_gap)
        smaller.append(np.full(len(b), int(label), np.int64))
        larger.append(b)
        gaps.append(gap)
    # One frame for the chunk, made from arrays: a frame per label made a chunk of a big cell millions of them.
    return pl.DataFrame({"a": np.concatenate(smaller), "b": np.concatenate(larger), "gap": np.concatenate(gaps)}, schema=_PAIRS) if smaller \
        else pl.DataFrame(schema=_PAIRS)


def _closest(frames: list[pl.DataFrame]) -> pl.DataFrame:
    """Each pair once, at the closest of its gaps."""
    return pl.concat(frames).group_by("a", "b").agg(pl.col("gap").min()) if frames else pl.DataFrame(schema=_PAIRS)


PAIRS = Aggregation(_chunk_pairs, lambda frames: _closest(frames))


def chunk_gaps(data: da.Array, voxel_size: VoxelSize, max_gap: float, cells: da.Array | None = None) -> Delayed:
    """Every pair of instances within ``max_gap`` of each other, as a frame of ``a``, ``b`` and ``gap``; with ``cells``, a frame per
    object, so two instances of different objects are never a pair. A chunk is read with a halo of the contact distance, so two voxels
    that close are in one chunk's read whatever the borders; the pairs are merged at the closer gap."""
    return aggregate(PAIRS, data, tuple(voxel_size.size), max_gap, halo=voxel_size.voxels_within(max_gap), cells=cells)


def merged(frames: list[pl.DataFrame], entity: str) -> pl.DataFrame:
    """Each pair once, at the closer of the two gaps its instances found, sorted so a report is reproducible."""
    pairs = pl.concat(frames) if frames else pl.DataFrame(schema=_PAIRS)
    return (pairs.group_by("a", "b").agg(pl.col("gap").min()).sort("a", "b")
            .select(pl.lit(entity).alias("contact_entity"), pl.col("a").alias("contact_label_a"),
                    pl.col("b").alias("contact_label_b"), pl.col("gap").alias("contact_gap")))
