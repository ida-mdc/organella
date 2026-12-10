"""``surface``: the boundary of each instance and each mask (surface area in a volume, perimeter in a plane), and how round it is
(sphericity, circularity), by ITK's Crofton estimate.

    entity rows    boundary, roundness (of a mask)
    instance rows  boundary, roundness
"""
from __future__ import annotations

import functools
import itertools
from typing import Any, Mapping

import dask.array as da
import numpy as np
import polars as pl
import SimpleITK as sitk
from dask.delayed import Delayed

import organella.core.columns as columns
from organella.arrays.chunks import combined, over_chunks, tree_merged, windowed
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
                lambda data, low, high, label: lazy_boundary(data, low, high, label if labelled else None, spacing, settings.chunk_edge),
                settings.surface_batch))
            if labelled:
                instances.append(instance_columns(s.name, stats["id"], **{f"instance_{boundary}": shape["boundary"],
                                                                          f"instance_{roundness}": shape["roundness"]}))
            else:
                masks.append({"entity_name": s.name, boundary: shape["boundary"][0], roundness: shape["roundness"][0]})
        return Result({RowType.ENTITY: pl.DataFrame(masks), RowType.INSTANCE: stacked(instances)})


def _patterns(region: np.ndarray) -> np.ndarray:
    """How many times each pattern of inside and outside voxels occurs in the 2x2(x2) windows of ``region``: entry k counts the
    windows whose corner c is inside for every bit c of k."""
    ndim, inner = region.ndim, tuple(n - 1 for n in region.shape)
    index = np.zeros(inner, np.uint8)
    for bit, corner in enumerate(itertools.product((0, 1), repeat=ndim)):
        index |= region[tuple(slice(c, c + n) for c, n in zip(corner, inner, strict=True))].astype(np.uint8) << bit
    return np.bincount(index.ravel(), minlength=2 ** (2 ** ndim))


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


def _block_report(origin: np.ndarray, block: np.ndarray) -> np.ndarray:
    """The pattern counts of one block, which reads the voxel layer after it too."""
    return _patterns(block) if all(n > 1 for n in block.shape) else np.zeros(2 ** (2 ** block.ndim), np.int64)


def _merge_reports(reports: list[np.ndarray]) -> np.ndarray:
    return np.sum(reports, axis=0)


def _frame(counts: np.ndarray, spacing_phys: tuple[float, ...]) -> pl.DataFrame:
    ndim = len(spacing_phys)
    # Corner 0 of a window is the voxel it is anchored at, and every voxel anchors one window (the last layer is padding).
    inside = int(counts[np.arange(len(counts)) & 1 == 1].sum())
    if not inside:
        return pl.DataFrame({"boundary": [np.nan], "roundness": [np.nan]})
    boundary = float(counts @ _weights(spacing_phys))
    size = inside * float(np.prod(spacing_phys))
    equal = np.pi ** (1 / 3) * (6 * size) ** (2 / 3) if ndim == 3 else 2 * np.sqrt(np.pi * size)  # of a ball or disc of this size
    return pl.DataFrame({"boundary": [boundary], "roundness": [equal / boundary]})


def _whole(window: np.ndarray, label: int | None, spacing_phys: tuple[float, ...]) -> pl.DataFrame:
    """The estimate for a box that is read whole, as one task."""
    return _frame(_patterns(np.pad(window == label if label is not None else window > 0, 1)), spacing_phys)


def lazy_boundary(data: da.Array, low: np.ndarray, high: np.ndarray, label: int | None,
                  spacing_phys: tuple[float, ...], block_edge: int) -> Delayed:
    """The estimate for the box ``low``..``high`` (inclusive), as a one-row frame.

    The box is padded with background and measured in blocks of ``block_edge`` voxels, each reading one voxel into the next block,
    so no block holds more than its own voxels however big the box is, and the sum is the estimate of the whole box at full
    resolution; a box of one block is measured in one task."""
    whole = box(data, low, high)
    if np.prod(high - low + 1) <= block_edge ** len(low):     # one block: a graph of blocks costs more than the box
        return windowed(whole, _whole, label, tuple(spacing_phys))
    inside = whole > 0 if label is None else whole == label
    padded = da.pad(inside, 1, constant_values=False).rechunk(block_edge)
    overlapped = da.overlap.overlap(padded, depth=dict.fromkeys(range(padded.ndim), (0, 1)), boundary="none")
    reports = [report for _, report in over_chunks(_block_report, [overlapped])]
    return combined(lambda report: _frame(report, tuple(spacing_phys)), tree_merged(reports, _merge_reports))
