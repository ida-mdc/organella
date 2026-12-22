"""The rows of one object's geometry file: instances with their surface, whole-structure masks, and touching pairs.

Each row has the report's measurements, so it can be sorted and coloured alone."""
from __future__ import annotations

import dataclasses
from pathlib import Path
from dataclasses import dataclass

import numpy as np
import polars as pl
from dask.delayed import Delayed

from organella.core.settings import Settings
from organella.plugins.sources.voxel_size import micrometres_per
from organella.core import Sample, Structure
from organella.geometry import outlines, shapes
from organella.geometry.levels import MASK_STORED_VERTICES, Level
from organella.geometry.payloads import skeleton_payload
from organella.geometry.surfaces import choose_surface
from organella.geometry.meshing.levels import lazy_levels, memory_edge_for

CARRIED = ["aspect_ratio_major_minor", "branches", "length", "tortuosity", "distance_to_closest_same_type",
           "polar_dist", "polar_az_deg", "polar_el_deg", "polar_angle_deg", "polar_nz", "polar_ny", "polar_nx",
           "polar_spread_deg"]
SHAPE = {3: ["volume", "surface_area", "sphericity"], 2: ["area", "perimeter", "circularity"]}


@dataclass
class ChunkedJob:
    """Surfaces drawn chunk by chunk (see ``meshing``): for every level, the lazy tiles of each memory chunk, each vertex carrying its row's position
    in ``rows``. They come with levels of detail from the start, in a tileset named ``suffix`` after the structure; the geometry file keeps the
    finest level within ``stored_limit`` vertices (0: the coarsest)."""

    rows: list[dict]
    levels: list[Level]
    tiles: list[list[Delayed]]
    suffix: str = ""
    stored_limit: int = 0
    areas: list[float | None] | None = None      # what each row's surface measures: the coarse surface keeps a share of it
    stored: bool = True     # whether each row also keeps a surface of its own in the geometry file, or only its place in the tileset


def volume_in_um3(volume: float | None, unit: str) -> float | None:
    """A volume measured in ``unit``³ as µm³, which is what the ellipsoid cut-off is written in; unchanged for a unit that is not a known length."""
    scale = micrometres_per(unit)
    return volume if volume is None or scale is None else volume * scale ** 3


def _bounds(stats: pl.DataFrame, row: int, ndim: int) -> tuple[np.ndarray, np.ndarray]:
    return (np.array([stats[f"lo{i}"][row] for i in range(ndim)]), np.array([stats[f"hi{i}"][row] for i in range(ndim)]))


def instance_rows(structure: Structure, sample: Sample, stats: pl.DataFrame, report: pl.DataFrame, traced: list | None,
                  settings: Settings, spill: Path | None = None) -> tuple[list[dict], list[ChunkedJob]]:
    """The rows of a labelled structure's instances, and the meshes still to be computed for them.

    Which instances are an ellipsoid or a tube comes from their metrics; the shape is kept where it stands for every piece of the instance
    (``geometry.shapes``) and the rest are meshed, every chunk where they are. In a plane every instance is outlined."""
    voxel = np.array(sample.voxel_size.size)
    ndim = len(voxel)
    forced = settings.forced_surface(structure.name)
    # The report's instance rows, the stats and the traced skeletons are paired by position: refuse rows that are not the same instances.
    if report["instance_label"].to_list() != stats["id"].to_list():
        raise ValueError(f"{structure.name}: the instance rows of the report are not the instances the statistics were taken of, in the same order")
    if traced is not None and len(traced) != stats.height:
        raise ValueError(f"{structure.name}: {len(traced)} traced skeletons for {stats.height} instances")
    measured = report.rename({c: c.removeprefix("instance_") for c in report.columns}).to_dicts()
    rows: list[dict] = []
    candidates: dict[int, shapes.Shape] = {}        # by label
    for r, found in enumerate(measured):
        label = int(stats["id"][r])
        roundness = found.get("sphericity", found.get("circularity", float("nan")))
        skeleton = traced[r] if traced is not None else None
        has_skeleton = skeleton is not None and skeleton.vertices is not None and len(skeleton.vertices) > 0
        kind = "mesh" if ndim == 2 else (forced or choose_surface(roundness, found.get("aspect_ratio_major_minor"),
                                                                    skeleton.branches if skeleton is not None else None, has_skeleton,
                                                                    volume_in_um3(found.get("volume"), sample.voxel_size.unit)))
        drawn = skeleton if has_skeleton else None      # the skeleton, only where it has vertices
        if kind == "ellipsoid":
            covariance = np.array([[stats[f"v{min(i, j)}{max(i, j)}"][r] for j in range(ndim)] for i in range(ndim)])
            payload = shapes.ellipsoid_of(covariance, np.array([stats[f"c{i}"][r] for i in range(ndim)]), voxel, int(stats["count"][r]))
            if payload:
                candidates[label] = shapes.Shape("ellipsoid", payload=payload)
        elif kind == "tube" and drawn is not None and drawn.radii is not None and len(drawn.edges):
            candidates[label] = shapes.Shape("tube", line=shapes.line_of(drawn.vertices, drawn.edges, drawn.radii))
        rows.append({**{k: v for k, v in found.items() if k in CARRIED or k in SHAPE[ndim]},
                     "entity_name": structure.name, "entity_kind": "label", "row_type": "instance", "label_id": label,
                     "spatial_dims": ndim, "surface_kind": "mesh", "surface": b"", "outline": b"",
                     "skeleton": skeleton_payload(drawn.vertices, drawn.edges) if drawn is not None else b""})
    if ndim == 2:
        drawn_outlines = outlines.outlines_of(structure.data, stats["id"], tuple(voxel), sample.first_voxel)
        for row in rows:
            row["outline"] = drawn_outlines.get(int(row["label_id"]), b"")
        return rows, []
    kept = _kept_shapes(structure.data, candidates, tuple(voxel), sample.first_voxel, check=forced is None)
    for row in rows:
        if row["label_id"] in kept:
            shape = kept[row["label_id"]]
            row["surface_kind"] = shape.kind
            row["surface"] = shape.payload if shape.kind == "ellipsoid" else shapes.tube_payload_of(shape)
    meshed = [r for r, row in enumerate(rows) if row["label_id"] not in kept]
    if not meshed:
        return rows, []
    levels, tiles = lazy_levels(structure.data, [int(stats["id"][r]) for r in meshed], sample.first_voxel, tuple(voxel), memory_edge_for(settings.chunk_edge),
                                settings.mesh_smooth_sigma, spill=spill)
    return rows, [ChunkedJob([rows[r] for r in meshed], levels, tiles, areas=[rows[r].get("surface_area") for r in meshed])]


def _kept_shapes(data, candidates: dict[int, shapes.Shape], voxel_edge: tuple[float, ...], offset: tuple[int, ...], check: bool) -> dict[int, shapes.Shape]:
    """The candidates, tubes with their radii measured on the voxels, that stand for every piece of their instance (all of them when
    ``check`` is off: a kind asked for by name is drawn as asked). ``offset`` is where ``data``'s first voxel is in the candidates' frame."""
    lines = {label: shape.line for label, shape in candidates.items() if shape.kind == "tube" and shape.line is not None}
    radii = shapes.tube_radii(data, lines, voxel_edge, offset) if lines else {}
    shaped = {label: dataclasses.replace(shape, radii=radii[label]) if label in radii else shape for label, shape in candidates.items()}
    if not check:
        return shaped
    fits = shapes.fitting(data, shaped, voxel_edge, offset)
    return {label: shape for label, shape in shaped.items() if fits[label]}


def mask_rows(structure: Structure, sample: Sample, stats: pl.DataFrame, entity: dict, settings: Settings,
              spill: Path | None = None) -> tuple[list[dict], list[ChunkedJob]]:
    """The row of a whole-structure mask: its measurements and its surface, or nothing if it is empty."""
    if stats.height == 0:
        return [], []
    voxel = tuple(sample.voxel_size.size)
    ndim = len(voxel)
    low, high = _bounds(stats, 0, ndim)
    row = {**{k: v for k, v in entity.items() if k in SHAPE[ndim] or k == "aspect_ratio_major_minor"},
           "entity_name": structure.name, "entity_kind": "mask", "row_type": "file", "label_id": None,
           "spatial_dims": ndim, "surface_kind": "mesh", "surface": b"", "outline": b"", "skeleton": b""}
    if ndim == 2:
        row["outline"] = outlines.outlines_of((structure.foreground > 0).astype(np.uint8), [1], voxel, sample.first_voxel).get(1, b"")
        return [row], []
    levels, tiles = lazy_levels(structure.foreground.astype(np.uint8), [1], sample.first_voxel, voxel, memory_edge_for(settings.chunk_edge),
                                settings.mesh_smooth_sigma, spill=spill)
    return [row], [ChunkedJob([row], levels, tiles, stored_limit=MASK_STORED_VERTICES)]


def object_rows(sample: Sample, settings: Settings, spill: Path | None = None) -> tuple[list[dict], list[ChunkedJob]]:
    """A row per object of a sample that holds several, each with the surface of its object mask where it lies in the volume: drawn from the
    map of the objects in one pass, chunk by chunk, so a whole file can be shown with every object in place."""
    voxel = tuple(sample.voxel_size.size)
    ndim = len(voxel)
    ids = list(sample.objects.ids)
    rows = [{"object_id": sample.object_id(cell), "group_id": sample.group or "", "entity_name": sample.object_mask, "entity_kind": "label",
             "row_type": "instance", "label_id": cell, "spatial_dims": ndim, "surface_kind": "mesh", "surface": b"", "outline": b"", "skeleton": b""}
            for cell in ids]
    if ndim == 2:
        drawn = outlines.outlines_of(sample.objects.map, ids, voxel)
        for row in rows:
            row["outline"] = drawn.get(int(str(row["label_id"])), b"")
        return rows, []
    levels, tiles = lazy_levels(sample.objects.map, ids, (0,) * ndim, voxel, memory_edge_for(settings.chunk_edge), settings.mesh_smooth_sigma, spill=spill)
    # Only the tileset: a file of thousands of objects is drawn from its coarse levels, never from a surface per row.
    return rows, [ChunkedJob(rows, levels, tiles, stored=False)]


def contact_rows(contacts: pl.DataFrame | None) -> list[dict]:
    """The touching pairs, as rows. Both sides are one structure."""
    if contacts is None:
        return []
    return [{"row_type": "contact", "entity_a": c["contact_entity"], "label_a": c["contact_label_a"],
             "entity_b": c["contact_entity"], "label_b": c["contact_label_b"], "gap": c["contact_gap"],
             "surface": b"", "skeleton": b""} for c in contacts.to_dicts()]
