"""Measuring every sample of a source and writing one report."""
from __future__ import annotations

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Sequence

import polars as pl

from organella.model.core import RowType, Sample
from organella.model.core.source import SampleSource
from organella.view.geometry.writer import GeometryWriter
from organella.model.measure.protocol import Measurement
from organella.model.measure.prepare import prepared
from organella.model.core.settings import Settings
from organella.model.core.findings import Shared
from organella.view.report.footer import RunInfo
from organella.view.report.sink import ParquetSink
from organella.control.run.parts import ParquetParts

log = logging.getLogger(__name__)


def process(
    source: SampleSource,
    measurements: Sequence[Measurement],
    sink: ParquetSink | None,
    settings: Settings,
    geometry: GeometryWriter | None = None,
    parts: ParquetParts | None = None,
) -> dict[str, str]:
    """Measure every sample and write one report to ``sink``, and the geometry beside it if asked. Without a sink only
    the geometry is written. ``parts`` keeps each sample's rows as it finishes, so a run that dies can be resumed.
    Returns the failures by sample id."""
    frames: list[pl.DataFrame] = []
    failures: dict[str, str] = {}
    seconds: dict[str, float] = {}
    started = time.time()
    run_fingerprint = settings.fingerprint(geometry is not None, [type(m).__name__ for m in measurements])
    for ref in source.samples():
        began = time.time()
        # Kept rows are reused only if the sample's own files and the way they are read are unchanged too.
        fingerprint = settings.fingerprint(run_fingerprint, ref.signature) if ref.signature else run_fingerprint
        try:
            kept = parts.load(ref.id, fingerprint) if parts else None
            if kept is not None:
                log.info("%s: reusing the rows an earlier run measured", ref.id)
            else:
                kept = _measure(ref.open(), measurements, settings, geometry)
                if parts:
                    parts.save(ref.id, fingerprint, kept)
            frames.extend(kept)
            seconds[ref.id] = time.time() - began
        except Exception as error:  # one bad sample must not lose the report of the others
            log.debug("%s failed", ref.id, exc_info=True)   # the caller prints one line per failure; `-v` shows this traceback
            failures[ref.id] = f"{type(error).__name__}: {error}"
    if not frames and not failures:
        failures["input"] = "no samples found"
    if frames and sink is not None:
        sink.write(pl.concat(frames, how="diagonal_relaxed"), RunInfo(time.time() - started, seconds, failures, settings.reach_um))
        if parts and not failures:
            parts.discard()   # the report the parts were insurance for exists. With a failure, they are kept for the next attempt
    return failures


def _measure(sample: Sample, measurements: Sequence[Measurement], settings: Settings,
             geometry: GeometryWriter | None = None) -> list[pl.DataFrame]:
    sample, shared = prepared(sample, settings), Shared()
    frames, written = [], None
    # The geometry draws from what the statistics found, and nothing else reads it.
    # So it is written while the later measurements run (the distances, which keep the cores busy).
    # Its few big meshes use one core each.
    with ThreadPoolExecutor(1) as writing:
        for measurement in measurements:
            frames += [(row_type, _stamped(rows, row_type, sample))
                       for row_type, rows in measurement.measure(sample, settings, shared).items() if rows.width]
            if geometry is not None and written is None and shared.findings is not None:
                written = writing.submit(geometry.write, sample, shared, settings)
        if geometry is not None and written is None:
            written = writing.submit(geometry.write, sample, shared, settings)
        where = pl.lit(str(written.result())) if written is not None else None   # the object row says where its geometry went
    if geometry is None:
        return [frame for _, frame in frames]
    return [frame.with_columns(mesh_geometry_file=where) if row_type is RowType.OBJECT else frame for row_type, frame in frames]


def _stamped(rows: pl.DataFrame, row_type: RowType, sample: Sample) -> pl.DataFrame:
    return rows.with_columns(
        object_id=pl.lit(sample.id),
        row_type=pl.lit(row_type.value),
        obs_level=pl.lit(row_type.level, dtype=pl.Int64),
    )
