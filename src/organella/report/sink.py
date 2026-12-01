"""Writing the report: the rows of every sample, sorted and coloured, with the footer that says how the run went."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping, Sequence

import polars as pl

from organella.report.file import cast_null_columns, coloured, write_report
from organella.report.footer import RunInfo, run_footer



@dataclass(frozen=True)
class ParquetSink:
    """The report as one parquet file: the rows, a description on every column, and a footer saying how it was made.

    The footer repeats the descriptions, because a browser's parquet reader drops field metadata.
    """

    path: Path
    noun: str | None = None          # what one measured thing is called, e.g. "cell" or "nucleus/nuclei"
    description: str = ""            # what the data is and who it credits
    colours: Mapping[str, str] = field(default_factory=dict)   # structure name -> #rrggbb
    paths: Sequence[str] = ()
    root: Path | None = None

    def write(self, rows: pl.DataFrame, run: RunInfo) -> None:
        rows = rows.sort("object_id", "obs_level", maintain_order=True).pipe(cast_null_columns).pipe(self._coloured)
        write_report(rows, self.path, run_footer(run, self.path.stem, self.description, self.paths, self.root, self.noun))

    def _coloured(self, rows: pl.DataFrame) -> pl.DataFrame:
        if not self.colours or "entity_name" not in rows.columns:
            return rows
        return coloured(rows, dict(self.colours))
