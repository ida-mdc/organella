"""One geometry file per object, beside the report: the 3D views read it for the handful of instances they draw.

Meshes are not columns of the report: they would multiply the size of what every stats query loads.
"""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Mapping

import polars as pl

from organella.code_version import code_digest
from organella.arrays.windows import compute_in_batches
from organella.core import Kind, RowType, Sample
from organella.core.settings import Settings
from organella.geometry import multires
from organella.geometry.file import write_parquet
from organella.geometry import chunked
from organella.geometry.rows import ChunkedJob, ChunkedLabelsJob, contact_rows, instance_rows, mask_rows
from organella.geometry import fit
from organella.progress import phase

log = logging.getLogger(__name__)

FILENAME = "geometry.parquet"
SETTINGS_FILENAME = "settings.json"
# What a run is configured with that does not change the geometry; every other setting is part of its fingerprint, so a setting
# added later counts until it is listed here.
NOT_GEOMETRY = frozenset({"unit", "reach", "polarity_spread", "distance_histograms", "baseline_exclude", "histogram_bins",
                          "instance_histogram_bins", "chunk_edge", "surface_batch"})

@dataclass(frozen=True)
class GeometryWriter:
    """Where geometry goes, and whether an earlier run's usable files are kept."""

    folder: Path
    reuse: bool = False
    signature: str = ""    # the sample's own files as they are now and how they are read (``SampleRef.signature``), set for each sample; part of what makes geometry reusable

    def reference(self, sample_id: str) -> str:
        """Where the geometry of ``sample_id`` is, as the report names it: from the folder that holds the geometry folder, so it moves with them."""
        return (Path(self.folder.name) / sample_id / FILENAME).as_posix()

    def write(self, sample: Sample, tables: Mapping[RowType, pl.DataFrame], found: Mapping[str, Any], settings: Settings) -> Path:
        """The geometry of one sample from its rows so far (entities, instances, contacts) and the metrics' products (``stats``, ``skeletons``)."""
        destination = self.folder / sample.id / FILENAME
        fingerprint = _fingerprint(sample, settings, self.signature)
        if self.reuse and _usable(destination, fingerprint):
            log.info("%s: reusing the geometry already at %s", sample.id, destination)
            return destination.resolve()
        with phase(log, "geometry: rows and whole-structure surfaces"):
            rows, jobs = self._rows(sample, tables, found, settings)
        # Biggest boxes first.
        for job in (j for j in jobs if isinstance(j, (ChunkedJob, ChunkedLabelsJob))):
            with phase(log, f"geometry: {(job.row if isinstance(job, ChunkedJob) else job.rows[0])['entity_name']} by chunks"):
                self._chunked(job, destination.parent)
        jobs = [j for j in jobs if not isinstance(j, (ChunkedJob, ChunkedLabelsJob))]
        order = sorted(range(len(jobs)), key=lambda i: -jobs[i].voxels)
        done: list[Any] = [None] * len(jobs)
        with phase(log, "geometry: instance surfaces"):
            for i, result in zip(order, compute_in_batches([jobs[i].surface for i in order], settings.surface_batch, "surfaces"), strict=True):
                done[i] = result
        field = "outline" if len(sample.voxel_size.size) == 2 else "surface"
        for job, (kind, payload, coarser) in zip(jobs, done, strict=True):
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
        (path.parent / SETTINGS_FILENAME).write_text(json.dumps({"fingerprint": fingerprint}, indent=2) + "\n", encoding="utf-8")
        drawn = sum(1 for r in rows if r.get(field))
        log.info("%s: %d/%d rows drawable, %d with levels of detail -> %s (%.1f MB)", sample.id, drawn, len(rows), leveled, path,
                 path.stat().st_size / 1024 ** 2)
        return path.resolve()

    @staticmethod
    def _chunked(job: ChunkedJob | ChunkedLabelsJob, folder: Path) -> None:
        """Draw a mask, or the big instances of a structure, chunk by chunk, write the tileset, and give each row its coarse surface and the tileset."""
        import dask
        pending = job.levels
        done = dask.compute(*[fragments for _, fragments in pending])
        levels = []
        for (level, _), fragments in zip(pending, done, strict=True):
            level.fragments = [f for f in fragments if f is not None]
            if level.fragments:
                levels.append(level)
        if not levels:
            return
        if isinstance(job, ChunkedJob):
            multires.store_levels([job.row], [chunked.sphere_of(levels[0])], folder, levels)
            job.row[multires.CHUNKED] = True
            job.row["surface"], job.row["surface_kind"] = multires.coarsest_payload(*chunked.stored_surface(levels, multires.MASK_STORED_VERTICES)), "mesh"
            return
        meshes = chunked.stored_surfaces(levels, len(job.rows))
        # An instance too small to have been drawn at any level has no surface, and is left as it is.
        drawn = [(i, row, mesh) for i, (row, mesh) in enumerate(zip(job.rows, meshes, strict=True)) if len(mesh[0])]
        if not drawn:
            return
        multires.store_levels([row for _, row, _ in drawn], [multires.sphere(mesh[0]) for _, _, mesh in drawn], folder, levels, suffix="_large",
                              ids=[i for i, _, _ in drawn], count=len(job.rows))
        for _, row, (xyz, faces) in drawn:
            row[multires.CHUNKED] = True
            row["surface"], row["surface_kind"] = multires.coarsest_payload(xyz, faces), "mesh"

    @staticmethod
    def _rows(sample: Sample, tables: Mapping[RowType, pl.DataFrame], found: Mapping[str, Any], settings: Settings):
        rows: list[dict] = []
        jobs: list[Any] = []
        entities = {e["entity_name"]: e for e in tables[RowType.ENTITY].to_dicts()}
        instances = tables.get(RowType.INSTANCE)
        skeletons = found.get("skeletons", {})
        for structure in sample.structures.values():
            stats = found["stats"][structure.name]
            made: tuple[list[dict], list[Any]]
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


def _fingerprint(sample: Sample, settings: Settings, signature: str = "") -> str:
    """A digest of what the geometry depends on, the code that makes it included: anything not identical means meshing again."""
    plain = {k: (sorted(v) if isinstance(v, frozenset) else v) for k, v in asdict(settings).items() if k not in NOT_GEOMETRY}
    blob = json.dumps({**plain, "fit": [fit.MAX_EDGE_VOXELS, *fit.VOLUME_RANGE], "code": code_digest(), "voxel": sample.voxel_size.size,
                       "mask": sample.object_mask, "shape": sample.shape,
                       "structures": sorted((name, s.kind.name) for name, s in sample.structures.items()), "files": signature}, sort_keys=True, default=str).encode()
    return hashlib.sha256(blob).hexdigest()[:16]


def _usable(path: Path, fingerprint: str) -> bool:
    """Whether an existing file was written under the same settings and holds rows."""
    try:
        recorded = json.loads((path.parent / SETTINGS_FILENAME).read_text(encoding="utf-8"))["fingerprint"]
        return recorded == fingerprint and pl.scan_parquet(path).select(pl.len()).collect().item() > 0
    except FileNotFoundError:
        return False
    except (OSError, ValueError, KeyError, TypeError, pl.exceptions.PolarsError) as error:   # unreadable json or parquet
        log.warning("not reusing the geometry at %s: %s", path, error)
        return False
