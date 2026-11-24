"""The geometry file: one parquet with a fixed schema, a row per drawable thing and the payloads as binary columns."""
from __future__ import annotations

import math
from pathlib import Path

import polars as pl

from organella.view.geometry.payloads import payload_counts
from organella.view.geometry.rows import CARRIED

_TEXT, _INT, _FLOAT, _BLOB = pl.Utf8, pl.Int64, pl.Float64, pl.Binary
# The geometry file's columns in file order, with their types. The payload headers are columns of their own, so how big a
# surface is can be read without decoding it.
GEOMETRY_SCHEMA = {
    "object_id": _TEXT, "group_id": _TEXT, "entity_name": _TEXT, "entity_kind": _TEXT, "row_type": _TEXT, "label_id": _INT,
    "spatial_dims": _INT, "volume_um3": _FLOAT, "surface_area_um2": _FLOAT, "sphericity": _FLOAT, "area_um2": _FLOAT,
    "perimeter_um": _FLOAT, "circularity": _FLOAT, **{name: _FLOAT for name in CARRIED},
    "entity_a": _TEXT, "label_a": _INT, "entity_b": _TEXT, "label_b": _INT, "gap_um": _FLOAT, "surface_kind": _TEXT,
    "surface_vertices": _INT, "surface_elements": _INT, "skeleton_vertices": _INT, "skeleton_edges": _INT,
    "outline_vertices": _INT, "outline_edges": _INT,
    "surface": _BLOB, "skeleton": _BLOB, "outline": _BLOB, "multires": _BLOB,
}
GEOMETRY_COLUMNS = list(GEOMETRY_SCHEMA)
# The columns the writer counts from the payload headers, each with the payload and the count it reads.
_COUNTED = {"surface_vertices": ("surface", 0), "surface_elements": ("surface", 1), "skeleton_vertices": ("skeleton", 0),
            "skeleton_edges": ("skeleton", 1), "outline_vertices": ("outline", 0), "outline_edges": ("outline", 1)}


def _counts(row: dict, field: str) -> tuple[int | None, int | None]:
    if field == "surface" and row.get("surface_kind") == "ellipsoid":
        return None, None   # an ellipsoid's counts would describe how the viewer tessellated it, which is not data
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


def write_parquet(path: Path, rows: list[dict]) -> Path:
    """An explicit schema, so every object writes the same columns whether or not it has anything in them.

    Without it, an object whose instances all failed to mesh would leave polars a column of nothing to guess a type from."""
    columns = {name: _column(rows, name, dtype) for name, dtype in GEOMETRY_SCHEMA.items()}
    path.parent.mkdir(parents=True, exist_ok=True)
    pl.DataFrame(columns, schema=GEOMETRY_SCHEMA).write_parquet(path, compression="zstd")
    return path
