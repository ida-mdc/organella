"""Measuring one sample: its metrics in order, their columns joined into the rows of the report, and the geometry beside them.

Each metric reads the products of the metrics before it (``NEEDS``) and leaves its own (``PROVIDES``). The rows of the object, its
structures and their instances are made by the first metric that writes them; every later metric adds columns to those rows, by their keys
(``RowType.keys``). Contact, distance and baseline rows are written whole, each by one metric.
"""
from __future__ import annotations

import logging
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Sequence

import polars as pl

from organella.core import RowType, Sample
from organella.core.contracts import Metric, Result
from organella.core.settings import Settings
from organella.geometry.writer import GeometryWriter
from organella.progress import phase
from organella.report.column_descriptions import description_of

log = logging.getLogger(__name__)

# The rows the geometry reads; it is written once no metric is left that writes to them, while the others run.
GEOMETRY_READS = frozenset({RowType.ENTITY, RowType.INSTANCE, RowType.CONTACT})


def check_order(metrics: Sequence[Metric]) -> None:
    """Every metric comes after the metrics whose products it needs, and no two leave a product of one name."""
    provided: dict[str, str] = {}
    for metric in metrics:
        missing = [need for need in metric.NEEDS if need not in provided]
        if missing:
            raise ValueError(f"metric {metric.NAME} needs {', '.join(missing)}, which no metric before it provides")
        for product in metric.PROVIDES:
            if product in provided:
                raise ValueError(f"metrics {provided[product]} and {metric.NAME} both provide {product}")
            provided[product] = metric.NAME


def measure(sample: Sample, metrics: Sequence[Metric], settings: Settings, geometry: GeometryWriter | None = None) -> list[pl.DataFrame]:
    """The rows of one sample, a frame per row type, stamped with the sample's id; the object row names its geometry file if one is written."""
    check_order(metrics)
    tables: dict[RowType, pl.DataFrame] = {}
    found: dict[str, Any] = {}
    written: Future | None = None
    geometry_after = max((i for i, m in enumerate(metrics) if GEOMETRY_READS & set(m.ROWS)), default=-1)
    with ThreadPoolExecutor(1) as writing:
        for i, metric in enumerate(metrics):
            with phase(log, metric.NAME):
                result = metric.measure(sample, settings, found)
            _check_result(metric, result)
            found.update(result.products)
            for row_type, frame in result.rows.items():
                if (added := _added(tables.get(row_type), frame, row_type, metric)) is not None:
                    tables[row_type] = added
            if geometry is not None and i == geometry_after:
                written = writing.submit(geometry.write, sample, dict(tables), dict(found), settings)
        if geometry is not None and written is None:
            written = writing.submit(geometry.write, sample, tables, found, settings)
        where = written.result() if written is not None else None
    frames = {row_type: _stamped(rows, row_type, sample) for row_type, rows in tables.items() if rows.width}
    if geometry is not None and where is not None:
        frames[RowType.OBJECT] = frames[RowType.OBJECT].with_columns(mesh_geometry_file=pl.lit(geometry.reference(sample.id)))
    return list(frames.values())


def _check_result(metric: Metric, result: Result) -> None:
    """The metric left the products and wrote the row types it said, and every column it wrote has a description."""
    if set(result.products) != set(metric.PROVIDES):
        raise ValueError(f"metric {metric.NAME} provides {sorted(metric.PROVIDES)} but left {sorted(result.products)}")
    if set(result.rows) - set(metric.ROWS):
        raise ValueError(f"metric {metric.NAME} writes {sorted(metric.ROWS)} but wrote {sorted(result.rows)}")
    own = getattr(metric, "COLUMNS", {})
    for row_type, frame in result.rows.items():
        undescribed = [c for c in frame.columns if c not in (row_type.keys or ()) and not description_of(c) and c not in own]
        if undescribed:
            raise ValueError(f"metric {metric.NAME} writes {', '.join(undescribed)} without saying what {'it means' if len(undescribed) == 1 else 'they mean'}: add {'it' if len(undescribed) == 1 else 'them'} to its COLUMNS")


def _added(table: pl.DataFrame | None, frame: pl.DataFrame, row_type: RowType, metric: Metric) -> pl.DataFrame | None:
    """``table`` with the rows or columns of ``frame``: the columns joined on the keys of the row type, or the rows appended."""
    keys = row_type.keys
    if keys is not None and frame.height == 0:   # no columns for rows that are not there
        return table
    if table is None:
        return frame
    if keys is None:
        return pl.concat([table, frame], how="diagonal_relaxed")
    clash = set(frame.columns) & set(table.columns) - set(keys)
    if clash:
        raise ValueError(f"metric {metric.NAME} writes {', '.join(sorted(clash))}, which a metric before it wrote")
    if not keys:   # the one object row
        return pl.concat([table, frame], how="horizontal")
    unknown = frame.join(table.select(keys), on=list(keys), how="anti").height
    if unknown:
        raise ValueError(f"metric {metric.NAME} writes {unknown} {row_type.value} row(s) that no metric before it wrote, so they would be dropped")
    try:
        return table.join(frame, on=list(keys), how="left", maintain_order="left", validate="m:1")
    except pl.exceptions.ComputeError as error:
        raise ValueError(f"metric {metric.NAME} writes more than one {row_type.value} row for the same {', '.join(keys)}") from error


def _stamped(rows: pl.DataFrame, row_type: RowType, sample: Sample) -> pl.DataFrame:
    return rows.with_columns(
        object_id=pl.lit(sample.id),
        row_type=pl.lit(row_type.value),
        obs_level=pl.lit(row_type.level, dtype=pl.Int64),
    )
