"""``surface``: the boundary of each instance and each mask (surface area in a volume, perimeter in a plane), and how round it is
(sphericity, circularity), by ITK's Crofton estimate.

    entity rows    boundary, roundness (of a mask)
    instance rows  boundary, roundness
"""
from __future__ import annotations

import functools
import itertools
from typing import Any, Mapping

import dask
import dask.array as da
import numpy as np
import polars as pl
import SimpleITK as sitk
from dask.delayed import Delayed
from scipy import ndimage

import organella.core.columns as columns
from organella.arrays.aggregation import Aggregation, Read, aggregate
from organella.core import Kind, RowType, Sample
from organella.core.contracts import Result
from organella.core.rows import instance_columns, stacked
from organella.core.settings import Settings


class Surface:
    NAME = "surface"
    NEEDS = ("stats",)
    PROVIDES = ()
    ROWS = (RowType.ENTITY, RowType.INSTANCE)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> dict[int, Result]:
        ndim, spacing = len(sample.voxel_size.size), tuple(sample.voxel_size.size)
        boundary, roundness = columns.boundary(ndim), columns.roundness(ndim)
        cells = sample.objects.ids
        masks: dict[int, list] = {cell: [] for cell in cells}
        instances: dict[int, list] = {cell: [] for cell in cells}
        for s in sample.structures.values():
            present = [cell for cell in cells if found[cell]["stats"][s.name].height]
            if not present or (s.kind is Kind.LABEL and not settings.instances):
                continue
            labelled = s.kind is Kind.LABEL
            shapes = dask.compute(chunk_boundaries(s.data if labelled else s.foreground, spacing, mask=not labelled, cells=sample.objects.map))[0]
            for cell in present:
                stats, found_shapes = found[cell]["stats"][s.name], shapes.get(cell, _frame(_NONE, spacing))
                if labelled:
                    shape = stats.select(pl.col("id").cast(pl.Int64)).join(found_shapes, left_on="id", right_on="label", how="left")
                    instances[cell].append(instance_columns(s.name, stats["id"], **{f"instance_{boundary}": shape["boundary"],
                                                                                    f"instance_{roundness}": shape["roundness"]}))
                else:
                    one = found_shapes.filter(pl.col("label") == 1)
                    masks[cell].append({"entity_name": s.name, boundary: one["boundary"][0] if one.height else np.nan,
                                        roundness: one["roundness"][0] if one.height else np.nan})
        return {cell: Result({RowType.ENTITY: pl.DataFrame(masks[cell]), RowType.INSTANCE: stacked(instances[cell])}) for cell in cells}


def _pattern_index(region: np.ndarray) -> np.ndarray:
    """For every 2x2(x2) window of ``region``, the number whose bit c is set when the window's corner c is inside."""
    inner = tuple(n - 1 for n in region.shape)
    index = np.zeros(inner, np.uint8)
    for bit, corner in enumerate(itertools.product((0, 1), repeat=region.ndim)):
        index |= region[tuple(slice(c, c + n) for c, n in zip(corner, inner, strict=True))].astype(np.uint8) << bit
    return index


def _patterns(region: np.ndarray) -> np.ndarray:
    """How many times each pattern of inside and outside voxels occurs in the windows of ``region``."""
    return np.bincount(_pattern_index(region).ravel(), minlength=2 ** (2 ** region.ndim))


def _itk_estimate(region: np.ndarray, spacing_phys: tuple[float, ...]) -> float:
    image = sitk.GetImageFromArray(region.astype(np.uint8))
    image.SetSpacing(tuple(float(s) for s in reversed(spacing_phys)))  # ITK orders x, y, z
    statistics = sitk.LabelShapeStatisticsImageFilter()
    statistics.SetComputePerimeter(True)
    statistics.Execute(image)
    return statistics.GetPerimeter(1)


@functools.lru_cache(maxsize=64)
def _weights(spacing_phys: tuple[float, ...]) -> np.ndarray:
    """What each window pattern adds to ITK's Crofton estimate. The estimate is a sum over the windows of a region padded with
    background, so a region cut into blocks that overlap by one voxel adds up to the estimate of the whole. The weights are read off
    ITK itself, from random regions, so the sum is ITK's number rather than a second implementation of it."""
    ndim = len(spacing_phys)
    rng = np.random.default_rng(0)
    shape = (7,) * ndim
    regions = [np.pad(rng.random(shape) < density, 1) for density in np.linspace(0.1, 0.9, 9).repeat(60)]
    counts = np.array([_patterns(r) for r in regions], float)
    measured = np.array([_itk_estimate(r, spacing_phys) for r in regions])
    weights = np.linalg.lstsq(counts, measured, rcond=None)[0]
    if not np.allclose(counts @ weights, measured, rtol=1e-9):
        raise RuntimeError("the window patterns do not reproduce ITK's estimate")
    return weights


def _chunk_report(read: Read, window: np.ndarray, spacing_phys: tuple[float, ...], mask: bool):
    """For each label of a chunk read with one voxel of halo on every side: its boundary and its inside voxel count, over the 2x2(x2)
    windows anchored in this chunk, the anchors running from one voxel before the chunk to its last voxel (the last chunk of an
    axis also keeps the anchor on its last voxel, whose window reads the background past the volume). Every window of the volume is
    anchored in exactly one chunk, so the reports add up to the whole volume's estimate."""
    if mask:
        window = (window > 0).astype(np.uint8)
    weights = _weights(spacing_phys)
    limit = tuple(n - 1 if end else n - 2 for n, end in zip(window.shape, read.last, strict=True))     # window anchors 0..limit-1 are ours
    labels, dense = np.unique(window, return_inverse=True)
    boxes = ndimage.find_objects(dense.reshape(window.shape).astype(np.intp) + 1)     # find_objects skips 0, the first of ``labels``
    found, boundary, inside = [], [], []
    for label, box_ in zip(labels, boxes, strict=True):
        if box_ is None or label == 0:
            continue
        around = tuple(slice(max(sl.start - 1, 0), min(sl.stop + 1, n)) for sl, n in zip(box_, window.shape, strict=True))
        reach = tuple(lim - a.start for lim, a in zip(limit, around, strict=True))     # how many anchors of the box are ours
        if min(reach) <= 0:
            continue
        index = _pattern_index(window[around] == label)[tuple(slice(0, r) for r in reach)]
        found.append(int(label))
        boundary.append(float(weights[index].sum()))
        inside.append(int((index & 1).sum()))
    return np.array(found, np.int64), np.array(boundary), np.array(inside, np.int64)


def _merge_reports(reports: list) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    labels = np.concatenate([r[0] for r in reports])
    unique, at = np.unique(labels, return_inverse=True)
    return (unique, np.bincount(at, weights=np.concatenate([r[1] for r in reports]), minlength=len(unique)),
            np.bincount(at, weights=np.concatenate([r[2] for r in reports]), minlength=len(unique)).astype(np.int64))


def _frame(report: tuple[np.ndarray, np.ndarray, np.ndarray], spacing_phys: tuple[float, ...], mask: bool = False) -> pl.DataFrame:
    labels, boundary, inside = report
    size = inside * float(np.prod(spacing_phys))
    ndim = len(spacing_phys)
    equal = np.pi ** (1 / 3) * (6 * size) ** (2 / 3) if ndim == 3 else 2 * np.sqrt(np.pi * size)    # of a ball or disc of this size
    with np.errstate(divide="ignore", invalid="ignore"):
        roundness = np.where(inside > 0, equal / boundary, np.nan)
    return pl.DataFrame({"label": labels, "boundary": np.where(inside > 0, boundary, np.nan), "roundness": roundness},
                        schema={"label": pl.Int64, "boundary": pl.Float64, "roundness": pl.Float64})


_NONE = (np.empty(0, np.int64), np.empty(0), np.empty(0, np.int64))

# One voxel of halo: a window of 2 x 2 voxels is anchored in the chunk and reads the voxel before and after it.
BOUNDARY = Aggregation(_chunk_report, _merge_reports, _frame)


def chunk_boundaries(data: da.Array, spacing_phys: tuple[float, ...], mask: bool = False, cells: da.Array | None = None) -> Delayed:
    """The boundary and roundness of every label of ``data`` (of its foreground as the label 1 when ``mask``), as a frame of
    ``label``, ``boundary`` and ``roundness``; with ``cells``, a frame per object."""
    return aggregate(BOUNDARY, data, tuple(spacing_phys), mask, halo=1, cells=cells)
