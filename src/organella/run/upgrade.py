"""Bring a report made before the unit became a footer field up to date: its columns lose the unit in their name, and the footer says um."""
from __future__ import annotations

from pathlib import Path

import pyarrow.parquet as pq

from organella.report.file import UNIT_KEY, read_report, upgraded, upgraded_name, write_report


def upgrade_geometry(path: Path) -> int:
    """Rename the columns of one geometry file in place; returns how many were renamed."""
    file = pq.ParquetFile(path)
    names = file.schema_arrow.names
    renamed = [upgraded_name(n) for n in names]
    if renamed == names:
        return 0
    table = file.read().rename_columns(renamed)
    compression = file.metadata.row_group(0).column(0).compression if file.metadata.num_row_groups else "zstd"
    partial = path.with_name(path.name + ".partial")
    pq.write_table(table.replace_schema_metadata(file.schema_arrow.metadata), partial, compression=compression)
    partial.replace(path)        # a run that stops half way leaves the old file, not half of a new one
    return sum(a != b for a, b in zip(names, renamed))


def upgrade(report: Path) -> str:
    """Upgrade ``report`` in place, and the geometry beside it (``<name>_meshes/<object>/geometry.parquet``) if there is any."""
    rows, footer = read_report(report)
    if footer.get(UNIT_KEY) and not any(upgraded_name(c) != c for c in rows.columns):
        return f"{report} is up to date"
    new_rows, new_footer = upgraded(rows, footer)
    partial = report.with_name(report.name + ".partial")
    write_report(new_rows, partial, new_footer)
    partial.replace(report)
    meshes = report.with_name(report.stem + "_meshes")
    files = sorted(meshes.glob("*/geometry.parquet")) if meshes.is_dir() else []
    for path in files:
        upgrade_geometry(path)
    return f"{report} upgraded" + (f", and the geometry of {len(files)} object(s) in {meshes}" if files else "")
