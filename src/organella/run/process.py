"""Measuring every sample of a source and writing one report."""
from __future__ import annotations

import logging
import time
import traceback
from pathlib import Path
from typing import Sequence

import polars as pl

from organella.code_version import code_digest
from organella.core.contracts import Metric, SampleSource
from organella.core.settings import Settings
from organella.core.source import SampleRef
from organella.geometry import workers
from organella.geometry.workers import WorkersFailed
from organella.geometry.writer import GeometryWriter
from organella.report.footer import RunInfo
from organella.report.sink import ParquetSink
from organella.run.measure import check_order, measure
from organella.run.parts import ParquetParts
from organella.run.resources import Meter
from organella.run.prepare import prepared

log = logging.getLogger(__name__)


def process(
    source: SampleSource,
    metrics: Sequence[Metric],
    sink: ParquetSink | None,
    settings: Settings,
    geometry: GeometryWriter | None = None,
    parts: ParquetParts | None = None,
    failure_log: Path | None = None,
) -> dict[str, str]:
    """Measure every sample and write one report to ``sink``, and the geometry beside it if asked.

    Without a sink only the geometry is written. ``parts`` keeps each sample's rows as it finishes. A failed sample's traceback goes to ``failure_log``. Returns the failures by sample id."""
    check_order(metrics)   # a mistake in the metrics is one error now, not the same failure for every sample
    frames: list[pl.DataFrame] = []
    failures: dict[str, str] = {}
    tracebacks: list[str] = []
    seconds: dict[str, float] = {}
    started = time.time()
    meter = Meter()
    run_fingerprint = settings.fingerprint(geometry is not None, [m.NAME for m in metrics], code_digest())
    for ref in source.samples():
        began = time.time()
        # Kept rows are reused only if the sample's own files and the way they are read are unchanged too.
        fingerprint = settings.fingerprint(run_fingerprint, ref.signature) if ref.signature else run_fingerprint
        try:
            frames.extend(_rows_of(ref, fingerprint, metrics, settings, geometry, parts))
            seconds[ref.id] = time.time() - began
        except WorkersFailed:
            raise   # the machine, not the sample, is what failed: every later sample would fail the same way
        except Exception as error:  # a failed sample is listed; the others are kept
            log.debug("%s failed", ref.id, exc_info=True)   # `-v` shows this traceback
            tracebacks.append(f"== {ref.id}\n{traceback.format_exc()}")
            failures[ref.id] = f"{type(error).__name__}: {error}"
    if tracebacks and failure_log is not None:
        failure_log.parent.mkdir(parents=True, exist_ok=True)
        failure_log.write_text("\n".join(tracebacks))
    if not frames and not failures:
        failures["input"] = "no samples found"
    if frames and sink is not None:
        sink.write(pl.concat(frames, how="diagonal_relaxed"), RunInfo(time.time() - started, seconds, failures, settings.reach, settings.unit,
                                                    {c: d for m in metrics for c, d in getattr(m, "COLUMNS", {}).items()}, _resources(meter)))
        if parts and not failures:
            parts.discard()   # kept after a failure, for the next attempt
    return failures


def _rows_of(ref: SampleRef, fingerprint: str, metrics: Sequence[Metric], settings: Settings,
             geometry: GeometryWriter | None, parts: ParquetParts | None) -> list[pl.DataFrame]:
    """The rows of one sample: the ones an earlier run kept, or measured now and kept for the next."""
    kept = parts.load(ref.id, fingerprint) if parts else None
    if kept is not None:
        log.info("%s: reusing the rows an earlier run measured", ref.id)
        return kept
    sample = ref.open()
    if sample.voxel_size.unit != settings.unit:
        raise ValueError(f"its voxel size is in {sample.voxel_size.unit} but the run is in {settings.unit}: pass --unit {sample.voxel_size.unit}")
    rows = measure(prepared(sample, settings), metrics, settings, geometry)
    if parts:
        parts.save(ref.id, fingerprint, rows)
    return rows


def _resources(meter: Meter) -> dict:
    """What the run cost. The meshing workers are finished with first, so their CPU time and memory are counted."""
    workers.shutdown()
    return meter.snapshot()
