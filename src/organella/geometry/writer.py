"""One geometry file per object, beside the report: the 3D views read it for the handful of instances they draw.

Meshes are never columns of the report, because they would multiply the size of what every stats query loads.
Parquet keeps the payloads queryable, which a blob file would not. So opening one structure costs only its own few MB.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
from dataclasses import dataclass
from pathlib import Path

import polars as pl

from organella.core.settings import Settings
from organella.core.findings import Findings, Shared
from organella.core import Kind, Sample
from organella.geometry import multires
from organella.geometry.payloads import payload_counts
from organella.geometry.rows import CARRIED, contact_rows, instance_rows, mask_rows
from organella.geometry.surfaces import ELLIPSOID_MIN_FIT
from organella.measure.windows import compute_in_batches

log = logging.getLogger(__name__)

FILENAME = "geometry.parquet"
SETTINGS_FILENAME = "settings.json"
# Part of the geometry fingerprint. The settings alone cannot tell that the meshing code changed, and without this number
# a rerun with --reuse-geometry keeps geometry the current code would no longer write.
# Bump it when a change to surfaces.py or multires.py alters the surfaces written under the same settings (how a level is
# sampled, closed or cut).
MESH_CODE_VERSION = 3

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


@dataclass(frozen=True)
class GeometryWriter:
    """Where geometry goes, and whether an earlier run's usable files are kept."""

    folder: Path
    reuse: bool = False

    def write(self, sample: Sample, shared: Shared, settings: Settings) -> Path:
        destination = self.folder / sample.id / FILENAME
        fingerprint = _fingerprint(sample, settings)
        if self.reuse and _usable(destination, fingerprint):
            log.info("%s: reusing the geometry already at %s", sample.id, destination)
            return destination.resolve()
        rows, jobs = self._rows(sample, shared.findings, settings)
        # Biggest boxes first. A few of them take most of the time, and one that starts last would be the whole run's tail.
        order = sorted(range(len(jobs)), key=lambda i: -jobs[i].voxels)
        done = [None] * len(jobs)
        for i, result in zip(order, compute_in_batches([jobs[i].surface for i in order], settings.surface_batch)):
            done[i] = result
        field = "outline" if len(sample.voxel_size.um) == 2 else "surface"
        for job, (kind, payload, coarser) in zip(jobs, done):
            row = job.row
            row[field], row["surface_kind"] = payload, kind
            if coarser:
                row[multires.COARSER] = coarser
        for row in rows:
            row["object_id"], row["group_id"] = sample.id, sample.group or ""
        leveled = multires.give_levels(rows, destination.parent, settings.multires_min_vertices, settings.multires_fragment_vertices) \
            if field == "surface" else 0
        path = write_parquet(destination, rows)
        (path.parent / SETTINGS_FILENAME).write_text(json.dumps({"fingerprint": fingerprint}, indent=2) + "\n")
        drawn = sum(1 for r in rows if r.get(field))
        log.info("%s: %d/%d rows drawable, %d with levels of detail -> %s (%.1f MB)", sample.id, drawn, len(rows), leveled, path,
                 path.stat().st_size / 1024 ** 2)
        return path.resolve()

    @staticmethod
    def _rows(sample: Sample, findings: Findings, settings: Settings):
        rows, jobs = [], []
        entities = {e["entity_name"]: e for e in findings.entities.to_dicts()}
        for structure in sample.structures.values():
            stats = findings.stats[structure.name]
            if structure.kind is Kind.LABEL and structure.name in findings.instances:
                made = instance_rows(structure, sample, stats, findings.instances[structure.name],
                                     findings.skeletons.get(structure.name), settings)
            elif structure.kind is Kind.MASK:
                made = mask_rows(structure, sample, stats, entities[structure.name], settings)
            else:
                continue
            rows += made[0]
            jobs += made[1]
        return rows + contact_rows(findings.contacts), jobs


def _fingerprint(sample: Sample, settings: Settings) -> str:
    """A digest of what the geometry depends on: anything not identical means meshing again."""
    keys = ("mesh_smooth_sigma", "mesh_step_size", "mesh_target_reduction", "mesh_level", "mesh_max_vertices", "geometry_as",
            "skeletons", "max_skeleton_voxels", "skeleton_scale", "skeleton_const_voxels", "skeleton_prune",
            "contacts", "contact_max_um", "clip_to_object_mask", "coarse_voxels")
    # These are left out while at their defaults, so geometry written before they were counted still matches a default run.
    optional = ("multires_min_vertices", "multires_fragment_vertices", "instances", "polarity_spread")
    keys += tuple(k for k in optional if getattr(settings, k) != getattr(type(settings), k))
    plain = {k: (sorted(v) if isinstance(v, frozenset) else v) for k, v in ((k, getattr(settings, k)) for k in keys)}
    blob = json.dumps({**plain, "ellipsoid_min_fit": ELLIPSOID_MIN_FIT, "mesh_code": MESH_CODE_VERSION, "voxel": sample.voxel_size.um, "mask": sample.object_mask, "shape": sample.shape},
                      sort_keys=True, default=str).encode()
    return hashlib.sha256(blob).hexdigest()[:16]


def _usable(path: Path, fingerprint: str) -> bool:
    """An existing file is kept only if it was written under the same settings and holds rows.

    A run killed mid-write can leave a file that opens but holds nothing. Geometry from other settings is worse than none."""
    try:
        recorded = json.loads((path.parent / SETTINGS_FILENAME).read_text())["fingerprint"]
        return recorded == fingerprint and pl.scan_parquet(path).select(pl.len()).collect().item() > 0
    except FileNotFoundError:
        return False
    except (OSError, ValueError, KeyError, TypeError, pl.exceptions.PolarsError) as error:   # unreadable json, or a parquet that does not open
        log.warning("not reusing the geometry at %s: %s", path, error)
        return False
