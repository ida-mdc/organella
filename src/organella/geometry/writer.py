"""One geometry file per object, beside the report: the 3D views read it for the handful of instances they draw.

Meshes are not columns of the report: they would multiply the size of what every stats query loads.
"""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

import polars as pl

from organella.arrays.windows import compute_in_batches
from organella.core import Kind, RowType, Sample
from organella.core.settings import Settings
from organella.geometry import multires
from organella.geometry.file import write_parquet
from organella.geometry.rows import contact_rows, instance_rows, mask_rows
from organella.geometry import fit
from organella.progress import phase

log = logging.getLogger(__name__)

FILENAME = "geometry.parquet"
SETTINGS_FILENAME = "settings.json"
# Part of the geometry fingerprint. Bump it when a change to surfaces.py, tubes.py, fit.py or multires.py alters surfaces under the same settings.
MESH_CODE_VERSION = 4


@dataclass(frozen=True)
class GeometryWriter:
    """Where geometry goes, and whether an earlier run's usable files are kept."""

    folder: Path
    reuse: bool = False

    def write(self, sample: Sample, tables: Mapping[RowType, pl.DataFrame], found: Mapping[str, Any], settings: Settings) -> Path:
        """The geometry of one sample from its rows so far (entities, instances, contacts) and the metrics' products (``stats``, ``skeletons``)."""
        destination = self.folder / sample.id / FILENAME
        fingerprint = _fingerprint(sample, settings)
        if self.reuse and _usable(destination, fingerprint):
            log.info("%s: reusing the geometry already at %s", sample.id, destination)
            return destination.resolve()
        with phase(log, "geometry: rows and whole-structure surfaces"):
            rows, jobs = self._rows(sample, tables, found, settings)
        # Biggest boxes first.
        order = sorted(range(len(jobs)), key=lambda i: -jobs[i].voxels)
        done = [None] * len(jobs)
        with phase(log, "geometry: instance surfaces"):
            for i, result in zip(order, compute_in_batches([jobs[i].surface for i in order], settings.surface_batch, "surfaces")):
                done[i] = result
        field = "outline" if len(sample.voxel_size.size) == 2 else "surface"
        for job, (kind, payload, coarser) in zip(jobs, done):
            row = job.row
            row[field], row["surface_kind"] = payload, kind
            if coarser:
                row[multires.COARSER] = coarser
        for row in rows:
            row["object_id"], row["group_id"] = sample.id, sample.group or ""
        with phase(log, "geometry: levels of detail"):
            leveled = multires.give_levels(rows, destination.parent, settings.multires_min_vertices, settings.multires_fragment_vertices) \
                if field == "surface" else 0
        path = write_parquet(destination, rows)
        (path.parent / SETTINGS_FILENAME).write_text(json.dumps({"fingerprint": fingerprint}, indent=2) + "\n")
        drawn = sum(1 for r in rows if r.get(field))
        log.info("%s: %d/%d rows drawable, %d with levels of detail -> %s (%.1f MB)", sample.id, drawn, len(rows), leveled, path,
                 path.stat().st_size / 1024 ** 2)
        return path.resolve()

    @staticmethod
    def _rows(sample: Sample, tables: Mapping[RowType, pl.DataFrame], found: Mapping[str, Any], settings: Settings):
        rows, jobs = [], []
        entities = {e["entity_name"]: e for e in tables[RowType.ENTITY].to_dicts()}
        instances = tables.get(RowType.INSTANCE)
        skeletons = found.get("skeletons", {})
        for structure in sample.structures.values():
            stats = found["stats"][structure.name]
            if structure.kind is Kind.LABEL and instances is not None and stats.height and settings.instances:
                own = instances.filter(pl.col("instance_entity") == structure.name)
                made = instance_rows(structure, sample, stats, own, skeletons.get(structure.name), settings)
            elif structure.kind is Kind.MASK:
                made = mask_rows(structure, sample, stats, entities[structure.name], settings)
            else:
                continue
            rows += made[0]
            jobs += made[1]
        return rows + contact_rows(tables.get(RowType.CONTACT)), jobs


def _fingerprint(sample: Sample, settings: Settings) -> str:
    """A digest of what the geometry depends on: anything not identical means meshing again."""
    keys = ("mesh_smooth_sigma", "mesh_step_size", "mesh_target_reduction", "mesh_level", "mesh_max_vertices", "geometry_as",
            "skeletons", "max_skeleton_voxels", "skeleton_scale", "skeleton_const_voxels", "skeleton_prune",
            "contacts", "contact_max", "clip_to_object_mask", "coarse_voxels")
    # These are left out while at their defaults, so geometry written before they were counted still matches a default run.
    optional = ("multires_min_vertices", "multires_fragment_vertices", "instances", "polarity_spread")
    keys += tuple(k for k in optional if getattr(settings, k) != getattr(type(settings), k))
    plain = {k: (sorted(v) if isinstance(v, frozenset) else v) for k, v in ((k, getattr(settings, k)) for k in keys)}
    blob = json.dumps({**plain, "fit": [fit.MAX_EDGE_VOXELS, *fit.VOLUME_RANGE], "mesh_code": MESH_CODE_VERSION, "voxel": sample.voxel_size.size, "mask": sample.object_mask, "shape": sample.shape},
                      sort_keys=True, default=str).encode()
    return hashlib.sha256(blob).hexdigest()[:16]


def _usable(path: Path, fingerprint: str) -> bool:
    """Whether an existing file was written under the same settings and holds rows."""
    try:
        recorded = json.loads((path.parent / SETTINGS_FILENAME).read_text())["fingerprint"]
        return recorded == fingerprint and pl.scan_parquet(path).select(pl.len()).collect().item() > 0
    except FileNotFoundError:
        return False
    except (OSError, ValueError, KeyError, TypeError, pl.exceptions.PolarsError) as error:   # unreadable json or parquet
        log.warning("not reusing the geometry at %s: %s", path, error)
        return False
