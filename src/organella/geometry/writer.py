"""One geometry file per object, beside the report: the 3D views read it for the handful of instances they draw.

Meshes are not columns of the report: they would multiply the size of what every stats query loads.
"""
from __future__ import annotations

import hashlib
import json
import logging
import shutil
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Mapping

import polars as pl

from organella.code_version import code_digest
from organella.core import Kind, RowType, Sample
from organella.core.settings import Settings
from organella.geometry import multires
from organella.geometry.file import write_parquet
from organella.geometry.rows import ChunkedJob, contact_rows, instance_rows, mask_rows, object_rows
from organella.geometry import fit
from organella.geometry.meshing.levels import assembled
from organella.geometry.meshing.stored import stored_surfaces
from organella.progress import phase

# The folder beside a geometry file its tiles are written to while it is made.
SPILL_DIRNAME = ".tiles"
log = logging.getLogger(__name__)

FILENAME = "geometry.parquet"
SETTINGS_FILENAME = "settings.json"
# What a run is configured with that does not change the geometry; every other setting is part of its fingerprint, so a setting
# added later counts until it is listed here.
NOT_GEOMETRY = frozenset({"unit", "reach", "polarity_spread", "distance_histograms", "baseline_exclude", "histogram_bins",
                          "instance_histogram_bins", "chunk_edge"})

@dataclass(frozen=True)
class GeometryWriter:
    """Where geometry goes, and whether an earlier run's usable files are kept."""

    folder: Path
    reuse: bool = False
    signature: str = ""    # the sample's own files as they are now and how they are read (``SampleRef.signature``), set for each sample; part of what makes geometry reusable

    def reference(self, sample_id: str) -> str:
        """Where the geometry of ``sample_id`` is, as the report names it: from the folder that holds the geometry folder, so it moves with them."""
        return (Path(self.folder.name) / sample_id / FILENAME).as_posix()

    def write(self, sample: Sample, cell: int, tables: Mapping[RowType, pl.DataFrame], found: Mapping[str, Any], settings: Settings) -> Path:
        """The geometry of one object of a sample from its rows so far (entities, instances, contacts) and the metrics' products (``stats``,
        ``skeletons``)."""
        name = sample.object_id(cell)
        destination = self.folder / name / FILENAME
        fingerprint = _fingerprint(sample, settings, f"{self.signature}/{cell}")
        if self.reuse and _usable(destination, fingerprint):
            log.info("%s: reusing the geometry already at %s", name, destination)
            return destination.resolve()
        sample = sample.only(cell)
        # Tiles are written here as the chunks make them, beside the geometry, where every worker of a cluster can write.
        spill = destination.parent / SPILL_DIRNAME
        shutil.rmtree(spill, ignore_errors=True)
        spill.mkdir(parents=True)
        try:
            with phase(log, "geometry: rows and whole-structure surfaces"):
                rows, jobs = self._rows(sample, tables, found, settings, spill)
            for job in jobs:
                with phase(log, f"geometry: {job.rows[0]['entity_name']}{job.suffix} by chunks"):
                    self._chunked(job, destination.parent)
        finally:
            shutil.rmtree(spill, ignore_errors=True)
        field = "outline" if len(sample.voxel_size.size) == 2 else "surface"
        for row in rows:
            row["object_id"], row["group_id"] = name, sample.group or ""
        path = write_parquet(destination, rows)
        (path.parent / SETTINGS_FILENAME).write_text(json.dumps({"fingerprint": fingerprint}, indent=2) + "\n", encoding="utf-8")
        drawn = sum(1 for r in rows if r.get(field))
        log.info("%s: %d/%d rows drawable -> %s (%.1f MB)", name, drawn, len(rows), path, path.stat().st_size / 1024 ** 2)
        return path.resolve()

    def write_objects(self, sample: Sample, settings: Settings) -> Path | None:
        """For a sample of several objects, one geometry file with every object's surface where it lies, beside the objects' own files and
        named after the sample; None for a sample of one object, whose own file is that."""
        if len(sample.objects.ids) < 2:
            return None
        destination = self.folder / sample.id / FILENAME
        fingerprint = _fingerprint(sample, settings, f"{self.signature}/objects")
        if self.reuse and _usable(destination, fingerprint):
            log.info("%s: reusing the objects' geometry already at %s", sample.id, destination)
            return destination.resolve()
        spill = destination.parent / SPILL_DIRNAME
        shutil.rmtree(spill, ignore_errors=True)
        spill.mkdir(parents=True)
        try:
            rows, jobs = object_rows(sample, settings, spill)
            for job in jobs:
                with phase(log, f"geometry: every {sample.object_mask} of {sample.id} by chunks"):
                    self._chunked(job, destination.parent)
        finally:
            shutil.rmtree(spill, ignore_errors=True)
        path = write_parquet(destination, rows)
        (path.parent / SETTINGS_FILENAME).write_text(json.dumps({"fingerprint": fingerprint}, indent=2) + "\n", encoding="utf-8")
        log.info("%s: %d objects in place -> %s (%.1f MB)", sample.id, len(rows), path, path.stat().st_size / 1024 ** 2)
        return path.resolve()

    @staticmethod
    def _chunked(job: ChunkedJob, folder: Path) -> None:
        """Draw a mask, or the big instances of a structure, chunk by chunk, write the tileset, and give each row its coarse surface and the tileset."""
        import dask
        levels = assembled(job.levels, dask.compute(job.tiles)[0])
        if not levels:
            return
        meshes = stored_surfaces(levels, len(job.rows), job.stored_limit, job.areas)
        # A row that has no surface at any level (too small to be drawn) is left as it is.
        shown = [(i, row, mesh) for i, (row, mesh) in enumerate(zip(job.rows, meshes, strict=True)) if len(mesh[0])]
        if not shown:
            return
        multires.store_levels([row for _, row, _ in shown], [multires.sphere(mesh[0]) for _, _, mesh in shown], folder, levels, suffix=job.suffix,
                              ids=[i for i, _, _ in shown], count=len(job.rows))
        if job.stored:
            for _, row, (xyz, faces) in shown:
                row["surface"], row["surface_kind"] = multires.coarsest_payload(xyz, faces), "mesh"

    @staticmethod
    def _rows(sample: Sample, tables: Mapping[RowType, pl.DataFrame], found: Mapping[str, Any], settings: Settings, spill: Path):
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
                made = instance_rows(structure, sample, stats, own, skeletons.get(structure.name), settings, spill)
            elif structure.kind is Kind.MASK:
                made = mask_rows(structure, sample, stats, entities[structure.name], settings, spill)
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
