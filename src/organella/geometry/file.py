"""The geometry file: one parquet with a fixed schema, a row per drawable thing and the payloads as binary columns."""
from __future__ import annotations

import math
from pathlib import Path

import polars as pl
import pyarrow.parquet as pq

from organella.geometry.payloads import payload_counts
from organella.geometry.rows import CARRIED

_TEXT, _INT, _FLOAT, _BLOB = pl.Utf8, pl.Int64, pl.Float64, pl.Binary
# The geometry file's columns in file order, with their types. The payload headers are columns of their own, so how big a
# surface is can be read without decoding it.
GEOMETRY_SCHEMA = {
    "object_id": _TEXT, "group_id": _TEXT, "entity_name": _TEXT, "entity_kind": _TEXT, "row_type": _TEXT, "label_id": _INT,
    "spatial_dims": _INT, "volume": _FLOAT, "surface_area": _FLOAT, "sphericity": _FLOAT, "area": _FLOAT,
    "perimeter": _FLOAT, "circularity": _FLOAT, **{name: _FLOAT for name in CARRIED},
    "entity_a": _TEXT, "label_a": _INT, "entity_b": _TEXT, "label_b": _INT, "gap": _FLOAT, "surface_kind": _TEXT,
    "surface_vertices": _INT, "surface_elements": _INT, "skeleton_vertices": _INT, "skeleton_edges": _INT,
    "outline_vertices": _INT, "outline_edges": _INT,
    "surface": _BLOB, "skeleton": _BLOB, "outline": _BLOB, "multires": _BLOB,
}
# The columns the writer counts from the payload headers, each with the payload and the count it reads.
_COUNTED = {"surface_vertices": ("surface", 0), "surface_elements": ("surface", 1), "skeleton_vertices": ("skeleton", 0),
            "skeleton_edges": ("skeleton", 1), "outline_vertices": ("outline", 0), "outline_edges": ("outline", 1)}


def _counts(row: dict, field: str) -> tuple[int | None, int | None]:
    if field == "surface" and row.get("surface_kind") == "ellipsoid":
        return None, None   # no counts for an ellipsoid
    return payload_counts(row.get(field) or b"")


def _column(rows: list[dict], name: str, dtype) -> list:
    if name in _COUNTED:
        field, which = _COUNTED[name]
        return [_counts(r, field)[which] for r in rows]
    if dtype == _BLOB:
        return [r.get(name) or None for r in rows]   # NULL, never empty, so "has geometry" is IS NOT NULL
    if dtype == _INT:
        return [None if r.get(name) is None or math.isnan(r[name]) else int(r[name]) for r in rows]
    return [r.get(name) for r in rows]


# A parquet page holds at most 2 GiB, and a row group's blobs of one column go in one page: the rows are written in groups of at most this many bytes.
ROW_GROUP_BYTES = 2**30


def _group_key(row: dict) -> tuple[str, str, str]:
    return row.get("row_type") or "", row.get("entity_name") or "", row.get("surface_kind") or ""


def write_parquet(path: Path, rows: list[dict]) -> Path:
    """Write ``rows`` with an explicit schema, so every object has the same columns even when some are empty.

    Rows are written a row group per row type, structure and kind of surface, so a reader that wants only some of them (a structure's
    fitted ellipsoids, say) reads only their group's blobs and not every mesh of the file."""
    rows = sorted(rows, key=_group_key)
    columns = {name: _column(rows, name, dtype) for name, dtype in GEOMETRY_SCHEMA.items()}
    path.parent.mkdir(parents=True, exist_ok=True)
    table = pl.DataFrame(columns, schema=GEOMETRY_SCHEMA).to_arrow()
    sizes = [sum(len(columns[name][i] or b"") for name, dtype in GEOMETRY_SCHEMA.items() if dtype == _BLOB) for i in range(len(rows))]
    with pq.ParquetWriter(path, table.schema, compression="zstd") as writer:
        start, held = 0, 0
        for i, size in enumerate(sizes):
            if i > start and (held + size > ROW_GROUP_BYTES or _group_key(rows[i]) != _group_key(rows[i - 1])):
                writer.write_table(table.slice(start, i - start))
                start, held = i, 0
            held += size
        writer.write_table(table.slice(start, len(rows) - start))
    return path
