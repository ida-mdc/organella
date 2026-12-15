"""The rows of one object's geometry file: instances with their surface, whole-structure masks, and touching pairs.

Each row has the report's measurements, so it can be sorted and coloured alone."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import polars as pl
from dask.delayed import Delayed

from organella.core.settings import Settings
from organella.plugins.sources.voxel_size import micrometres_per
from organella.core import Sample, Structure
from organella.geometry import chunked
from organella.geometry.levels import MASK_STORED_VERTICES, Level
from organella.geometry.fit import ellipsoid_fits, tube_fits
from organella.geometry.payloads import ellipsoid_payload, skeleton_payload, tube_payload
from organella.geometry.surfaces import choose_surface, generate_mesh_levels, generate_outline, instance_sigma
from organella.geometry.tubes import fitted_tube
from organella.arrays.chunks import windowed
from organella.arrays.windows import box

CARRIED = ["aspect_ratio_major_minor", "branches", "length", "tortuosity", "distance_to_closest_same_type",
           "polar_dist", "polar_az_deg", "polar_el_deg", "polar_angle_deg", "polar_nz", "polar_ny", "polar_nx",
           "polar_spread_deg"]
# How many coarser meshes of a distance field a big mask or instance gets: grids of 2, 4 ... 64 times the first step.
MAX_COARSER = 6
# The ladder of a whole-structure mask stops at this many vertices. An instance's coarsest level is stored in every row, so its ladder stops sooner.
MASK_COARSEST_VERTICES = 12_000
SHAPE = {3: ["volume", "surface_area", "sphericity"], 2: ["area", "perimeter", "circularity"]}


@dataclass
class SurfaceJob:
    """A surface still to be computed for one row: ``surface`` resolves to what ``draw_surface`` returns."""

    row: dict
    surface: Delayed
    voxels: float      # voxels in the box that is read for it: what it will cost


@dataclass
class ChunkedJob:
    """Surfaces drawn chunk by chunk (see ``geometry.chunked``): a lazy tile for every cell of every level, each vertex carrying its row's position
    in ``rows``. They come with levels of detail from the start, in a tileset named ``suffix`` after the structure; the geometry file keeps the
    finest level within ``stored_limit`` vertices (0: the coarsest)."""

    rows: list[dict]
    levels: list[Level]
    tiles: list[Delayed]
    voxels: float
    suffix: str = ""
    stored_limit: int = 0
    areas: list[float | None] | None = None      # what each row's surface measures: the coarse surface keeps a share of it


def ellipsoid_of(covariance_voxels: np.ndarray, centroid_voxels: np.ndarray, voxel_edge: np.ndarray, voxels: int) -> bytes:
    """Ellipsoid payload: centre, diameters, axes (x, y, z; rows, ascending diameter).

    Diameters come from the second moments (variance r²/5 per axis), scaled to the instance's volume."""
    if len(voxel_edge) != 3:
        return b""
    values, vectors = np.linalg.eigh(covariance_voxels * np.outer(voxel_edge, voxel_edge))
    diameters = 2.0 * np.sqrt(5.0 * np.maximum(values, 0.0))
    implied = np.pi / 6.0 * np.prod(diameters)
    if implied > 0:
        diameters = diameters * (voxels * np.prod(voxel_edge) / implied) ** (1.0 / 3.0)
    return ellipsoid_payload((centroid_voxels * voxel_edge)[::-1], diameters, vectors.T[:, ::-1].ravel())


def draw_surface(window: np.ndarray, label: int | None, origin: np.ndarray, voxel_edge: tuple[float, ...], settings: Settings,
                 sigma, step: int, ellipsoid: bytes = b"", centre_line: tuple | None = None, check: bool = True) -> tuple[str, bytes, list]:
    """One instance's (or mask's) surface as (kind, payload, coarser meshes): a mesh in a volume, an outline in a plane.

    A given ellipsoid, or a tube made from a given centre line (vertices in µm, edges, inscribed radii), is drawn when it
    fits the voxels (``geometry.fit``), else the instance is meshed; with ``check`` off (a kind asked for by name) it is
    drawn as asked. A speck too small to mesh keeps its ellipsoid or tube.
    """
    binary = window > 0 if label is None else window == label
    spacing = tuple(v * step for v in voxel_edge)
    at = origin / step
    if ellipsoid and (not check or ellipsoid_fits(binary, at, spacing, ellipsoid)):
        return "ellipsoid", ellipsoid, []
    tube = b""
    if centre_line is not None:
        line = fitted_tube(binary, at, spacing, *centre_line)
        tube = tube_payload(*line)
        if tube and (not check or tube_fits(binary, at, spacing, *line)):
            return "tube", tube, []
    if len(voxel_edge) == 2:
        coarser: list = []
        mesh = generate_outline(binary, origin / step, spacing)
    else:
        mesh, coarser = generate_mesh_levels(
            binary, origin / step, spacing, step_size=settings.mesh_step_size, smooth_sigma=sigma,
            target_reduction=settings.mesh_target_reduction, level=settings.mesh_level, max_vertices=settings.mesh_max_vertices,
            coarser=MAX_COARSER if settings.multires_min_vertices > 0 else 0, min_vertices=settings.multires_min_vertices,
            **({"coarsest_vertices": MASK_COARSEST_VERTICES} if label is None else {}))
    if not mesh and (ellipsoid or tube):
        return ("ellipsoid", ellipsoid, []) if ellipsoid else ("tube", tube, [])
    return "mesh", mesh, coarser


def _step_for(voxels: float, settings: Settings, ndim: int) -> int:
    """The stride along each axis for a box past ``mesh_max_voxels``, for drawing only."""
    return max(1, int(np.ceil((voxels / settings.mesh_max_voxels) ** (1 / ndim))))


def volume_in_um3(volume: float | None, unit: str) -> float | None:
    """A volume measured in ``unit``³ as µm³, which is what the ellipsoid cut-off is written in; unchanged for a unit that is not a known length."""
    scale = micrometres_per(unit)
    return volume if volume is None or scale is None else volume * scale ** 3


def _bounds(stats: pl.DataFrame, row: int, ndim: int) -> tuple[np.ndarray, np.ndarray]:
    return (np.array([stats[f"lo{i}"][row] for i in range(ndim)]), np.array([stats[f"hi{i}"][row] for i in range(ndim)]))


def instance_rows(structure: Structure, sample: Sample, stats: pl.DataFrame, report: pl.DataFrame, traced: list | None,
                  settings: Settings) -> tuple[list[dict], list[SurfaceJob | ChunkedJob]]:
    """The rows of a labelled structure's instances, and the surfaces still to be computed for them."""
    voxel = np.array(sample.voxel_size.size)
    ndim, planar = len(voxel), len(voxel) == 2
    forced = settings.forced_surface(structure.name)
    # The report's instance rows, the stats and the traced skeletons are paired by position: refuse rows that are not the same instances.
    if report["instance_label"].to_list() != stats["id"].to_list():
        raise ValueError(f"{structure.name}: the instance rows of the report are not the instances the statistics were taken of, in the same order")
    if traced is not None and len(traced) != stats.height:
        raise ValueError(f"{structure.name}: {len(traced)} traced skeletons for {stats.height} instances")
    measured = report.rename({c: c.removeprefix("instance_") for c in report.columns}).to_dicts()
    rows: list[dict] = []
    jobs: list[SurfaceJob | ChunkedJob] = []
    by_chunks: list[tuple[dict, int, float, np.ndarray, np.ndarray]] = []     # (row, label, sigma, low, high) of the instances drawn by chunks
    for r, found in enumerate(measured):
        label = int(stats["id"][r])
        low, high = _bounds(stats, r, ndim)
        roundness = found.get("sphericity", found.get("circularity", float("nan")))
        skeleton = traced[r] if traced is not None else None
        has_skeleton = skeleton is not None and skeleton.vertices is not None and len(skeleton.vertices) > 0
        kind = "mesh" if planar else (forced or choose_surface(roundness, found.get("aspect_ratio_major_minor"),
                                                                 skeleton.branches if skeleton is not None else None, has_skeleton,
                                                                 volume_in_um3(found.get("volume"), sample.voxel_size.unit)))
        surface, centre_line = b"", None
        drawn = skeleton if has_skeleton else None      # the skeleton, only where it has vertices
        if kind == "ellipsoid":
            covariance = np.array([[stats[f"v{min(i, j)}{max(i, j)}"][r] for j in range(ndim)] for i in range(ndim)])
            surface = ellipsoid_of(covariance, np.array([stats[f"c{i}"][r] for i in range(ndim)]), voxel, int(stats["count"][r]))
        elif kind == "tube" and drawn is not None and drawn.radii is not None and len(drawn.edges):
            centre_line = (np.asarray(drawn.vertices, float), np.asarray(drawn.edges), np.asarray(drawn.radii, float))
        if (kind == "ellipsoid" and not surface) or (kind == "tube" and centre_line is None):
            kind = "mesh"   # no finite moments or centre line
        # A chosen ellipsoid is checked against the voxels; one asked for by name is not. A tube is made from the voxels
        # either way (its radii are measured on them), and checked when chosen.
        to_verify = kind == "ellipsoid" and forced is None
        row = {**{k: v for k, v in found.items() if k in CARRIED or k in SHAPE[ndim]},
               "entity_name": structure.name, "entity_kind": "label", "row_type": "instance", "label_id": label,
               "spatial_dims": ndim, "surface_kind": kind, "surface": b"" if to_verify else surface, "outline": b"",
               "skeleton": skeleton_payload(drawn.vertices, drawn.edges) if drawn is not None else b""}
        rows.append(row)
        if kind in ("mesh", "tube") or to_verify:
            voxels = float(np.prod(high - low + 1))
            fill = float(stats["count"][r]) / voxels
            sigma = instance_sigma(settings.mesh_smooth_sigma, roundness, fill)
            if kind == "mesh" and ndim == 3 and voxels > settings.mesh_max_voxels and settings.multires_min_vertices > 0:
                # Too big to hold as one array: drawn with the other big instances of the structure, every chunk where it is.
                by_chunks.append((row, label, float(np.mean(sigma)), low, high))
                continue
            step = _step_for(voxels, settings, ndim)
            drawing = windowed(box(structure.data, low, high, step=step), draw_surface, label, low, tuple(voxel),
                               settings, sigma, step, surface if to_verify else b"", centre_line, forced is None)
            jobs.append(SurfaceJob(row, drawing, voxels))
    if by_chunks:
        low = np.min([b[3] for b in by_chunks], axis=0)
        high = np.max([b[4] for b in by_chunks], axis=0)
        levels, tiles = chunked.lazy_levels(box(structure.data, low, high), [b[1] for b in by_chunks], [b[2] for b in by_chunks], low, tuple(voxel))
        jobs.append(ChunkedJob([b[0] for b in by_chunks], levels, tiles, float(np.prod(high - low + 1)), suffix="_large", areas=[b[0].get("surface_area") for b in by_chunks]))
    return rows, jobs


def mask_rows(structure: Structure, sample: Sample, stats: pl.DataFrame, entity: dict, settings: Settings) -> tuple[list[dict], list[SurfaceJob | ChunkedJob]]:
    """The row of a whole-structure mask: its measurements and its surface, or nothing if it is empty."""
    if stats.height == 0:
        return [], []
    ndim = len(sample.voxel_size.size)
    low, high = _bounds(stats, 0, ndim)
    roundness = entity.get("sphericity", entity.get("circularity", float("nan")))
    fill = float(stats["count"][0]) / float(np.prod(high - low + 1))
    row = {**{k: v for k, v in entity.items() if k in SHAPE[ndim] or k == "aspect_ratio_major_minor"},
           "entity_name": structure.name, "entity_kind": "mask", "row_type": "file", "label_id": None,
           "spatial_dims": ndim, "surface_kind": "mesh", "surface": b"", "outline": b"", "skeleton": b""}
    sigma = instance_sigma(settings.mesh_smooth_sigma, roundness, fill)
    if ndim == 3 and float(np.prod(high - low + 1)) > settings.mesh_max_voxels and settings.multires_min_vertices > 0:
        # Too big to hold as one array: every chunk is drawn where it is, at the finest grid, and the levels are a pyramid of the mask.
        levels, tiles = chunked.lazy_levels(box(structure.foreground, low, high).astype(np.uint8), [1], [float(np.mean(sigma))], low, tuple(sample.voxel_size.size))
        return [row], [ChunkedJob([row], levels, tiles, float(np.prod(high - low + 1)), stored_limit=MASK_STORED_VERTICES)]
    step = _step_for(float(np.prod(high - low + 1)), settings, ndim)
    drawing = windowed(box(structure.foreground, low, high, step=step), draw_surface, None, low, tuple(sample.voxel_size.size),
                       settings, sigma, step)
    return [row], [SurfaceJob(row, drawing, float(np.prod(high - low + 1)))]


def contact_rows(contacts: pl.DataFrame | None) -> list[dict]:
    """The touching pairs, as rows. Both sides are one structure."""
    if contacts is None:
        return []
    return [{"row_type": "contact", "entity_a": c["contact_entity"], "label_a": c["contact_label_a"],
             "entity_b": c["contact_entity"], "label_b": c["contact_label_b"], "gap": c["contact_gap"],
             "surface": b"", "skeleton": b""} for c in contacts.to_dicts()]
