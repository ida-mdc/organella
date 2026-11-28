"""A report is one parquet file: the rows, a description on every column, and a footer saying how it was made."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Sequence

import polars as pl
import pyarrow as pa
import pyarrow.parquet as pq

from organella.report.column_descriptions import descriptions_for

FOOTER = "organella_"
DESCRIPTIONS_KEY = FOOTER + "column_descriptions"
DESCRIPTION_KEY = FOOTER + "description"
NOUN_KEY = FOOTER + "object_noun"
STATS_KEY = FOOTER + "processing_stats"
REACH_KEY = FOOTER + "reach"
UNIT_KEY = FOOTER + "unit"


# Columns written before the unit was a footer field of its own, with the unit in their name (volume_um3, distance_um, ...).
# ``upgraded_name`` gives the name they have now; a report or geometry file made before has them renamed by ``upgraded``.
UNIT_NAMED = frozenset("""area_um2 baseline_hist_max_um baseline_hist_min_um baseline_mean_um baseline_median_um contact_gap_um distance_end_max_um
distance_end_min_um distance_hist_max_um distance_hist_min_um distance_mean_um distance_um length_um gap_um perimeter_um polar_depth_um
polar_dist_um segmented_area_um2 segmented_volume_um3 surface_area_um2 total_area_um2 total_volume_um3 volume_um3 object_area_um2
object_volume_um3 object_center_x_um object_center_y_um object_center_z_um distance_to_closest_same_type_um
centroid_x_um centroid_y_um centroid_z_um""".split())


def upgraded_name(column: str) -> str:
    """The column's name without the unit, whether or not it is a column of the instance rows (``instance_volume_um3``)."""
    bare = column.removeprefix("instance_")
    return re.sub(r"_um[23]?$", "", column) if bare in UNIT_NAMED else column


def upgraded(rows: pl.DataFrame, footer: dict[str, str]) -> tuple[pl.DataFrame, dict[str, str]]:
    """A report written before the unit was a footer field: its columns renamed, ``organella_reach_um`` as ``organella_reach``,
    and ``organella_unit`` set to um, which is what every such report is in."""
    renamed = {c: upgraded_name(c) for c in rows.columns if upgraded_name(c) != c}
    moved = {(REACH_KEY if k == FOOTER + "reach_um" else k): v for k, v in footer.items()}
    return rows.rename(renamed), {**moved, UNIT_KEY: moved.get(UNIT_KEY, "um")}


def read_report(path: Path) -> tuple[pl.DataFrame, dict[str, str]]:
    """The rows and the footer of a report."""
    if not path.is_file():
        raise FileNotFoundError(f"no report at {path}")
    raw = pq.read_metadata(path).metadata or {}
    footer = {k.decode(): v.decode() for k, v in raw.items() if not k.startswith(b"ARROW:")}
    return pl.read_parquet(path), footer


def write_report(rows: pl.DataFrame, path: Path, footer: dict[str, str]) -> None:
    """Rows, a description on every field that has one, and the footer, which holds the descriptions too: a browser's
    parquet reader drops field metadata, so the page reads the footer copy to explain a metric under its chart."""
    planar = "spatial_dims" in rows.columns and rows["spatial_dims"].drop_nulls().unique().to_list() == [2]
    described = descriptions_for(rows.columns, footer.get(NOUN_KEY), planar, footer.get(UNIT_KEY))
    table = rows.to_arrow()
    fields = [f.with_metadata({**(f.metadata or {}), b"description": described[f.name].encode()}) if f.name in described else f
              for f in table.schema]
    footer = {**footer, DESCRIPTIONS_KEY: json.dumps(described, sort_keys=True)}
    path.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table.cast(pa.schema(fields, metadata={k: v.encode() for k, v in footer.items()})), path, compression="zstd")


def set_description(path: Path, text: str) -> None:
    """Put ``text`` in an existing report's footer without measuring again."""
    rows, footer = read_report(path)
    write_report(rows, path, {**footer, DESCRIPTION_KEY: text})


def cast_null_columns(rows: pl.DataFrame) -> pl.DataFrame:
    """A column that is empty everywhere has no type; the viewer's parquet reader needs one."""
    return rows.with_columns(pl.col(c).cast(pl.String) for c, t in rows.schema.items() if t == pl.Null)


def coloured(rows: pl.DataFrame, colours: dict[str, str]) -> pl.DataFrame:
    """The rows with an ``entity_colour`` column: the colour of each row's structure, null where the palette has none."""
    return rows.with_columns(entity_colour=pl.col("entity_name").replace_strict(colours, default=None))


def recolour(path: Path, colours: dict[str, str]) -> int:
    """Write ``colours`` into an existing report's entity rows; returns how many structures were coloured. Colouring is
    presentation, and a run takes minutes, so this lets a palette be tried against a report that already exists."""
    rows, footer = read_report(path)
    if "entity_name" not in rows.columns:
        raise ValueError(f"{path} has no entity rows to colour")
    recoloured = coloured(rows, colours)
    write_report(recoloured, path, footer)
    return int(recoloured.filter(pl.col("row_type") == "entity")["entity_colour"].is_not_null().sum())


def merge_reports(sources: Sequence[Path], output: Path) -> int:
    """One report from several, for objects measured in separate runs; returns how many objects it holds. The footer is
    the first report's, with the run statistics added up. The runs went side by side, so the longest one is the wall time."""
    if not sources:
        raise ValueError("no reports to merge")
    parts = [read_report(path) for path in sources]
    seen: dict[str, Path] = {}
    for path, (rows, _) in zip(sources, parts):
        for object_id in rows["object_id"].unique().to_list():
            if object_id in seen:
                raise ValueError(f"{object_id} is in both {seen[object_id]} and {path}: an object may be in only one report.")
            seen[object_id] = path
    rows = pl.concat([r for r, _ in parts], how="diagonal_relaxed").sort("object_id", "obs_level", maintain_order=True)
    rows = cast_null_columns(rows)
    footers = [f for _, f in parts]
    units = {f.get(UNIT_KEY) for f in footers}
    if len(units) > 1:
        raise ValueError(f"these reports are in different units ({', '.join(sorted(str(u) for u in units))}); a merged report has one.")
    # Distances are exact only up to the shortest reach any part was measured with.
    reaches = [float(f[REACH_KEY]) for f in footers if REACH_KEY in f]
    write_report(rows, output, {**footers[0], FOOTER + "project_name": output.stem, STATS_KEY: json.dumps(_combined(footers)),
                                **({REACH_KEY: repr(min(reaches))} if reaches else {}),
                                FOOTER + "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")})
    return len(seen)


def _combined(footers: list[dict[str, str]]) -> dict:
    stats = [json.loads(f.get(STATS_KEY, "{}")) for f in footers]
    return {"wall_s": max((s.get("wall_s", 0.0) for s in stats), default=0.0),
            "n_objects": sum(s.get("n_objects", 0) for s in stats), "n_failed": sum(s.get("n_failed", 0) for s in stats),
            "seconds_per_object": {k: v for s in stats for k, v in s.get("seconds_per_object", {}).items()}}
