"""``distances``: how far each instance is from every other structure, and the same distance over every voxel of the object (the baseline,
what an instance scattered anywhere in the object would read).

    distance rows  a row per instance and target structure: nearest distance, the distances at its skeleton tips, a histogram if asked
    baseline rows  a row per target structure: mean, median and histogram of the distance over the object's voxels
"""
from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, replace
from typing import Any, Mapping

import dask
import numpy as np
import polars as pl

from organella.arrays.chunks import over_chunks
from organella.arrays.distance_field import distance_to, longest_distance, reach_cap
from organella.plugins.metrics.sizes import _ids_as_int64, summed
from organella.core import RowType, Sample, Structure, normalised
from organella.core.contracts import Result
from organella.core.settings import Settings
from organella.progress import Counter

log = logging.getLogger(__name__)

# The baseline is binned this much finer than it is stored, so its median is exact to a small fraction of the reach.
FINE_PER_STORED_BIN = 32
# What transforming one whole object costs per voxel: the target, the signed map, the float32 field and the copies made of it.
WHOLE_OBJECT_BYTES_PER_VOXEL = 20


class Distances:
    """Distances are exact up to ``Settings.reach``; ``distance_beyond_reach`` marks the ones cut off there. Without a reach they are exact
    everywhere, each target's field is one block of the whole object, and targets are measured one at a time so only one field is held.
    The baseline is the same distance over every voxel of the object.
    """

    NAME = "distances"
    NEEDS = ("tips",)
    PROVIDES = ()
    ROWS = (RowType.DISTANCE, RowType.BASELINE)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        if settings.reach is None:
            _require_whole_object_fits(sample)
        else:
            _require_halo_fits(sample, settings)
        tips = _tip_voxels(sample, found["tips"])
        targets = list(sample.structures.values())
        # With a reach the fields are small and lazy, so every target's slabs are computed together; without one a field is the whole object.
        groups = [targets] if settings.reach is not None else [[t] for t in targets]
        plans, reports = [], []
        for group in groups:
            these = [_Plan.of(sample, target, settings, tips) for target in group]
            reports += _computed_by_slab(these)
            plans += [replace(plan, slabs=[]) for plan in these]   # what the slabs held is let go
        return Result({
            RowType.DISTANCE: _distance_rows(plans, reports, settings),
            RowType.BASELINE: _baseline_rows(plans, reports, settings),
        })


@dataclass(frozen=True)
class ChunkReport:
    """What the field of one target says about the instances and the object's voxels in a chunk. Reports of several
    chunks merge into one report of the same shape, which ``finished`` turns into the frames the rows are made from."""

    exists: bool                        # a voxel of the target is here
    fine: np.ndarray                    # histogram of the field over the object's voxels, in fine bins
    minima: dict[str, pl.DataFrame]     # source name -> nearest distance per instance
    histograms: dict[str, pl.DataFrame]  # source name -> per-instance histograms, when asked for
    ends: dict[str, pl.DataFrame]       # source name -> distances at the skeleton tips

    @staticmethod
    def of_chunk(origin: np.ndarray, field: np.ndarray, region: np.ndarray, labels: dict, tips: dict,
                 instance_bins: int | None, upper: float, fine_bins: int) -> ChunkReport:
        return ChunkReport(
            exists=bool((field == 0).any()),   # the field is zero exactly on the target's own voxels
            fine=np.histogram(field[region], bins=fine_bins, range=(0.0, upper))[0].astype(np.int64),
            minima={name: minimum_in_chunk(chunk, field) for name, chunk in labels.items()},
            histograms={name: histogram_in_chunk(chunk, field, instance_bins, upper) for name, chunk in labels.items()}
            if instance_bins else {},
            ends={name: ends_in_chunk(field, origin, *tips[name]) for name in labels if name in tips},
        )

    @staticmethod
    def merged(reports: list[ChunkReport]) -> ChunkReport:
        first = reports[0]
        return ChunkReport(
            exists=any(r.exists for r in reports),
            fine=np.sum([r.fine for r in reports], axis=0),
            minima={name: smallest([r.minima[name] for r in reports]) for name in first.minima},
            histograms={name: summed([r.histograms[name] for r in reports]) for name in first.histograms},
            ends={name: extremes([r.ends[name] for r in reports]) for name in first.ends},
        )

    def finished(self) -> ChunkReport:
        """The merged frames as tables sorted by instance id, ready for rows."""
        return replace(
            self,
            minima={name: minimised(frame) for name, frame in self.minima.items()},
            histograms={name: histograms_of(frame) for name, frame in self.histograms.items()},
            ends=self.ends if self.exists else {},   # nothing to be near: no tip distance, where the whole-instance one reads as the cap
        )


@dataclass(frozen=True)
class _Plan:
    """What measuring one target needs, still lazy: one report per chunk of its field, the chunks grouped in slabs."""

    target: Structure
    sources: list[Structure]
    slabs: list[list]     # per slab of chunks along the first axis, one lazy ChunkReport each
    excluded: tuple[str, ...]
    upper: float          # the top of the histograms: the reach, or the longest distance found where there is none

    @staticmethod
    def of(sample: Sample, target: Structure, settings: Settings, tips: dict) -> _Plan:
        target_voxels = sample.distance_target(target.name)
        field = distance_to(target_voxels, sample.voxel_size, settings.reach)
        if settings.reach is None:
            field = field.persist()   # read twice: for its largest value now, for the reports after
        sources = [s for s in sample.labelled() if s is not target]
        named = [s for s in sample.structures.values() if normalised(s.name) in settings.baseline_exclude]
        region = sample.region & ~target_voxels   # the target is always out of it: its distance to itself is zero
        for structure in named:
            if structure is not target:
                region = region & ~structure.foreground
        # Everything read against a chunk of the field is read in the one task that makes it, so no chunk waits in memory
        # for a reduction that dask would otherwise order after all the others.
        upper = _histogram_top(field, target_voxels, sample, settings)
        instance_bins = settings.instance_histogram_bins if settings.distance_histograms else None
        slabs: dict[int, list] = {}
        reports = over_chunks(_report_of_chunk, [field, region, *(s.data for s in sources)], tuple(s.name for s in sources), tips,
                              instance_bins, upper, FINE_PER_STORED_BIN * settings.histogram_bins)
        for origin, report in reports:
            slabs.setdefault(int(origin[0]), []).append(report)
        return _Plan(target, sources, [slabs[start] for start in sorted(slabs)], tuple(s.name for s in named), upper)


def _histogram_top(field, target_voxels, sample: Sample, settings: Settings) -> float:
    """The reach as the field holds it; with no reach, the largest distance anywhere in the object (the diagonal if there is no target)."""
    if settings.reach is not None:
        return float(reach_cap(settings.reach))
    if not bool(target_voxels.any().compute()):
        return longest_distance(sample.shape, sample.voxel_size)
    return max(float(field.max().compute()), float(min(sample.voxel_size.size)))


def _report_of_chunk(origin: np.ndarray, field: np.ndarray, region: np.ndarray, *rest) -> ChunkReport:
    """``rest`` is the chunk of each source, then what every chunk shares: the sources' names, the tips, the options."""
    *labels, names, tips, instance_bins, upper, fine_bins = rest
    return ChunkReport.of_chunk(origin, field, region, dict(zip(names, labels, strict=True)), tips, instance_bins, upper, fine_bins)


def _computed_by_slab(plans: list[_Plan]) -> list[ChunkReport]:
    """One finished report per plan.

    A slab of chunks is computed at a time, for every target in it, so only one slab is in flight."""
    merged_slabs: list[list[ChunkReport]] = [[] for _ in plans]
    counter = Counter(log, "slabs", len(plans[0].slabs))
    for slab in range(len(plans[0].slabs)):
        computed = iter(dask.compute(*(report for plan in plans for report in plan.slabs[slab])))
        for plan, so_far in zip(plans, merged_slabs, strict=True):
            so_far.append(ChunkReport.merged([next(computed) for _ in plan.slabs[slab]]))
        counter.reached(slab + 1)
    return [ChunkReport.merged(slabs).finished() for slabs in merged_slabs]


def _distance_rows(plans: list[_Plan], reports: list[ChunkReport], settings: Settings) -> pl.DataFrame:
    frames = [_distance_frame(source, plan.target, report, settings, plan.upper)
              for plan, report in zip(plans, reports, strict=True) for source in plan.sources if report.minima[source.name].height]
    return pl.concat(frames, how="diagonal_relaxed") if frames else pl.DataFrame()


def _baseline_rows(plans: list[_Plan], reports: list[ChunkReport], settings: Settings) -> pl.DataFrame:
    frames = [_baseline_frame(plan.target, report.fine, plan.excluded, settings, plan.upper)
              for plan, report in zip(plans, reports, strict=True) if report.exists]
    return pl.concat(frames) if frames else pl.DataFrame()


def _tip_voxels(sample: Sample, tips_phys: dict) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """Each skeletonised structure's tips as voxels ``(n, ndim)``, and which instance each belongs to."""
    edge, shape, found = np.array(sample.voxel_size.size), np.array(sample.shape), {}
    for name, by_label in tips_phys.items():
        owned = [(label, t) for label, t in by_label.items() if len(t)]
        if owned:
            voxels = np.concatenate([np.clip(np.rint(t / edge).astype(np.int64), 0, shape - 1) for _, t in owned])
            found[name] = (voxels, np.concatenate([np.full(len(t), label) for label, t in owned]))
    return found


def _require_halo_fits(sample: Sample, settings: Settings) -> None:
    assert settings.reach is not None      # the caller checks halos only for a run with a reach
    halo = max(sample.voxel_size.voxels_within(settings.reach))
    if halo >= settings.chunk_edge:
        raise ValueError(
            f"reach {settings.reach} µm is {halo} voxels, which does not fit chunks of "
            f"{settings.chunk_edge}: lower --reach or raise --chunk-edge"
        )


def _require_whole_object_fits(sample: Sample) -> None:
    """Without a reach the object is transformed as one block: a field, the target, and the transform's working copies."""
    need = int(np.prod(sample.shape)) * WHOLE_OBJECT_BYTES_PER_VOXEL
    have = _physical_memory()
    if have and need > have * 0.6:
        raise ValueError(
            f"{sample.id}: the whole object ({need / 2**30:.0f} GB to transform at once) does not fit this machine's memory "
            f"({have / 2**30:.0f} GB): give --reach, the farthest distance you need, to read it in blocks"
        )


def _physical_memory() -> int | None:
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        return None   # Windows has no sysconf: no check


def _capped(values: np.ndarray, settings: Settings) -> np.ndarray:
    """Distances as µm, a capped one reading exactly the reach that was asked for."""
    if settings.reach is None:
        return values.astype(np.float64)
    return np.where(values >= reach_cap(settings.reach), settings.reach, values.astype(np.float64))


def _beyond_reach(minima: np.ndarray, settings: Settings) -> np.ndarray:
    return minima >= reach_cap(settings.reach) if settings.reach is not None else np.zeros(len(minima), dtype=bool)


def _distance_frame(source: Structure, target: Structure, report: ChunkReport, settings: Settings, upper: float) -> pl.DataFrame:
    nearest = report.minima[source.name]
    ids, minima = nearest["id"].to_numpy(), nearest["min"].to_numpy()
    frame = pl.DataFrame({
        "distance_entity": source.name,
        "distance_label": ids,
        "distance_target": target.name,
        "distance": _capped(minima, settings),
        "distance_beyond_reach": _beyond_reach(minima, settings),
    })
    ends, histograms = report.ends.get(source.name), report.histograms.get(source.name)
    if ends is not None:
        tips = frame.select(pl.col("distance_label").alias("id")).join(ends, on="id", how="left")
        frame = frame.with_columns(
            distance_end_min=pl.Series(_capped(tips["end_min"].fill_null(np.nan).to_numpy(), settings)).fill_nan(None),
            distance_end_max=pl.Series(_capped(tips["end_max"].fill_null(np.nan).to_numpy(), settings)).fill_nan(None),
        )
    if histograms is not None:
        both = frame.select(pl.col("distance_label").alias("id")).join(histograms, on="id", how="left")
        counts = both["counts"].to_list()
        voxels = np.array([sum(c) if c is not None else 0 for c in counts], dtype=float)
        frame = frame.with_columns(
            distance_mean=pl.Series(both["total"].to_numpy() / np.maximum(voxels, 1)),
            distance_hist_min=0.0, distance_hist_max=upper,
            distance_hist_counts=pl.Series([json.dumps(c) for c in counts]),
        )
    return frame


def _median(counts: np.ndarray, upper: float) -> float:
    """The median of a binned population over 0..``upper``, interpolated inside the bin that holds it."""
    total = int(counts.sum())
    if total <= 0:
        return float("nan")
    cumulative = np.cumsum(counts)
    at = min(int(np.searchsorted(cumulative, total / 2.0, side="left")), len(counts) - 1)
    before = float(cumulative[at - 1]) if at else 0.0
    share = (total / 2.0 - before) / counts[at] if counts[at] > 0 else 0.0
    return (at + share) * upper / len(counts)


def _baseline_frame(target: Structure, fine: np.ndarray, excluded: tuple[str, ...], settings: Settings, upper: float) -> pl.DataFrame:
    stored = fine.reshape(settings.histogram_bins, -1).sum(axis=1)
    centres = (np.arange(fine.size) + 0.5) * upper / fine.size
    return pl.DataFrame({
        "baseline_target": target.name,
        "baseline_excluded": ",".join(excluded) or None,
        "baseline_voxels": int(fine.sum()),
        "baseline_mean": float((centres * fine).sum() / max(fine.sum(), 1)),
        "baseline_median": _median(fine, upper),
        "baseline_hist_min": 0.0,
        "baseline_hist_max": upper,
        "baseline_hist_counts": json.dumps(stored.astype(int).tolist()),
    }, schema_overrides={"baseline_excluded": pl.String})


def minimum_in_chunk(chunk: np.ndarray, field: np.ndarray) -> pl.DataFrame:
    """Per instance in this chunk: the smallest value of ``field`` over its voxels.

    Only instance voxels are sorted; ``scipy.ndimage.minimum`` sorts the background too, at 25 to 100 times the cost.
    """
    foreground = chunk > 0
    ids, values = chunk[foreground], field[foreground]
    if not ids.size:
        return pl.DataFrame({"id": np.empty(0, chunk.dtype), "min": np.empty(0, field.dtype)})
    order = np.argsort(ids, kind="stable")
    ids, values = ids[order], values[order]
    first = np.flatnonzero(np.r_[True, ids[1:] != ids[:-1]])
    return pl.DataFrame({"id": ids[first], "min": np.minimum.reduceat(values, first)})


def smallest(reports: list[pl.DataFrame]) -> pl.DataFrame:
    return pl.concat(reports).group_by("id").min()


def minimised(total: pl.DataFrame) -> pl.DataFrame:
    total = total.sort("id")
    return pl.DataFrame({"id": _ids_as_int64(total["id"].to_numpy()), "min": total["min"].to_numpy()})


def ends_in_chunk(field: np.ndarray, origin: np.ndarray, points: np.ndarray, owners: np.ndarray) -> pl.DataFrame:
    inside = np.all((points >= origin) & (points < origin + field.shape), axis=1)
    local = (points[inside] - origin).T
    return pl.DataFrame({"id": owners[inside], "end_min": field[tuple(local)].astype(np.float64)}).with_columns(
        end_max=pl.col("end_min"))


def extremes(reports: list[pl.DataFrame]) -> pl.DataFrame:
    return pl.concat(reports).group_by("id").agg(pl.col("end_min").min(), pl.col("end_max").max())


def histogram_in_chunk(chunk: np.ndarray, field: np.ndarray, bins: int, upper: float) -> pl.DataFrame:
    foreground = chunk > 0
    present, inverse = np.unique(chunk[foreground], return_inverse=True)
    values = field[foreground].astype(np.float64)
    which = np.minimum((values / upper * bins).astype(np.int64), bins - 1)   # past the range reads as the last bin
    counts = np.bincount(inverse * bins + which, minlength=present.size * bins).reshape(-1, bins)
    return pl.DataFrame({"id": present, "total": np.bincount(inverse, weights=values, minlength=present.size).astype(np.float64),
                         **{f"h{b}": counts[:, b].astype(np.int64) for b in range(bins)}})


def histograms_of(total: pl.DataFrame) -> pl.DataFrame:
    total = total.sort("id")
    return pl.DataFrame({"id": _ids_as_int64(total["id"].to_numpy()), "total": total["total"],
                         "counts": total.select(pl.col(c) for c in total.columns if c.startswith("h")).to_numpy().tolist()})
