"""How an instance is drawn: a marching-cubes mesh, an outline in a plane, or a far smaller primitive.

    ellipsoid   round and compact          15 floats, drawn from one shared sphere
    tube        elongated, one branch      a centre line with a radius per node
    mesh        everything else            marching cubes on a signed distance field

The kind is chosen from measurements the report already has. It changes nothing that is measured.
"""
from __future__ import annotations

import logging
import math
from typing import TypeGuard

import edt
import numpy as np
from scipy.ndimage import gaussian_filter
from skimage.measure import find_contours, marching_cubes

from organella.geometry import levels
from organella.geometry.fit import enclosed_volume, topology_defects
from organella.geometry.levels import DECIMATION_AGGRESSION, MAX_PIECES_GROWTH, MIN_FACES_TO_SIMPLIFY, PIECES_SLACK, decimated, pieces
from organella.geometry.payloads import quantised_payload, Floats

log = logging.getLogger(__name__)

# Above this sphericity an instance is near its ellipsoid, unless elongated.
# A short smooth rod also passes, and the ellipsoid draws it too fat.
ELLIPSOID_MIN_SPHERICITY = 0.75
ELLIPSOID_MAX_ASPECT = 3.0
# Ellipsoids are for small instances; on a big one (a nucleus) the mismatch with the outline shows.
ELLIPSOID_MAX_VOLUME_UM3 = 0.5
# Below this aspect a skeleton is one branch as long as the diameter, and a tube would be a stub.
TUBE_MIN_ASPECT = 3.0
# An aspect ratio below this is a collapsed measurement.
ASPECT_FLOOR = 1.0
# A marching-cubes mesh past this many vertices is sampled on a wider grid instead of decimated.
RAW_VERTICES = 4_000_000
# A mesh further than this share off its voxels' volume is taken at another level. Marching cubes cuts the corners of a
# structure one or two voxels thick: unsmoothed, such a mesh encloses about four fifths of its voxels.
VOLUME_TOLERANCE = 0.05
# Each try is a marching cubes, so only meshes up to this many vertices are re-levelled; a bigger one is within tolerance.
VOLUME_MATCH_VERTICES = 50_000
VOLUME_MATCH_TRIES = 12
# What marching cubes and contour tracing raise when a field has no surface to give.
_MESHING_ERRORS = (ValueError, RuntimeError)


def choose_surface(sphericity: float | None, aspect: float | None, branches: float | None, has_skeleton: bool,
                   volume_um3: float | None) -> str:
    """Which kind of surface to store for one instance. A missing metric gives a mesh."""
    def known(value) -> TypeGuard[float]:
        return value is not None and not (isinstance(value, float) and math.isnan(value))

    if known(aspect) and aspect < ASPECT_FLOOR:
        aspect = None
    if has_skeleton and known(aspect) and aspect >= TUBE_MIN_ASPECT and known(branches) and branches >= 1:
        return "tube"
    if (known(sphericity) and sphericity >= ELLIPSOID_MIN_SPHERICITY and known(aspect) and aspect <= ELLIPSOID_MAX_ASPECT
            and known(volume_um3) and volume_um3 <= ELLIPSOID_MAX_VOLUME_UM3):
        return "ellipsoid"
    return "mesh"


def sigma_for_shape(sphericity: float, fill_ratio: float, sigma_min: float = 0.3, sigma_max: float = 1.5) -> float:
    """Gaussian sigma from roundness and fill ratio (voxels over box voxels): blobs get more smoothing, thin structures less."""
    if math.isnan(sphericity) or math.isnan(fill_ratio):
        return (sigma_min + sigma_max) / 2.0
    blob = math.sqrt(sphericity * min(1.0, fill_ratio / (math.pi / 6.0)))
    return sigma_min + (sigma_max - sigma_min) * blob


def instance_sigma(option: float | Floats, sphericity: float, fill_ratio: float):
    """The option's smoothing for one instance, shape-scaled: a number, or one per axis. 0 is no smoothing."""
    def one(value: float) -> float:
        return 0.0 if value <= 0 else sigma_for_shape(sphericity, fill_ratio, sigma_min=min(0.3, value * 2), sigma_max=value * 2)

    return one(float(option)) if isinstance(option, (int, float)) else tuple(one(float(v)) for v in option)


def _distance_to_background(mask: np.ndarray, spacing: Floats) -> np.ndarray:
    """µm from every True voxel of ``mask`` to the nearest False one, float32."""
    return edt.edt(np.ascontiguousarray(mask), anisotropy=tuple(float(v) for v in spacing), black_border=False)


def _grown(stride: int, first: int, finest: float) -> float:
    """How far outside the true surface (µm) to take a field sampled every ``stride`` voxels, ``first`` being the finest step.

    Half the difference in step."""
    return 0.5 * (stride - first) * finest


def _keeping_count(values: np.ndarray, count: int) -> float:
    """The level with ``count`` voxel centres above it: halfway between the count-th and the next highest value.

    Smoothing pulls a convex surface inwards, and a small instance loses most of its volume at level 0; at this level the
    surface keeps the shape smoothing gave it and encloses about the instance's own voxels. Unsmoothed, it is level 0."""
    flat = values.ravel()
    if count <= 0 or count >= flat.size:
        return 0.0
    cut = flat.size - count
    lower, upper = np.partition(flat, (cut - 1, cut))[[cut - 1, cut]]
    return float(lower + upper) / 2.0


class _SurfaceField:
    """The field a mask is meshed from: inside minus outside distance at the voxel boundary, smoothed, with where its voxels
    sit in space, and the level that keeps the mask's voxel count."""

    def __init__(self, binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, smooth_sigma: float | Floats,
                 step_size: int, level: float | None) -> None:
        self.spacing = tuple(float(v) for v in voxel_edge)
        self.finest, coarsest = min(self.spacing), max(self.spacing)
        # One sigma is in the finest voxel: the same blur in µm along every axis. Three are each in voxels of their axis.
        if isinstance(smooth_sigma, (int, float)):
            sigma_phys = (max(0.0, float(smooth_sigma)) * self.finest,) * len(self.spacing)
        else:
            sigma_phys = tuple(max(0.0, float(v)) * s for v, s in zip(smooth_sigma, self.spacing, strict=True))
        # Padded with background so the field settles to "outside" before the border.
        self.pads = tuple(1 if su <= 0 else int(math.ceil(3.0 * su / s)) + 1 for su, s in zip(sigma_phys, self.spacing, strict=True))
        padded = np.pad(binary.astype(bool), [(p, p) for p in self.pads])
        inside = _distance_to_background(padded, self.spacing)
        self.values = inside - _distance_to_background(~padded, self.spacing)
        # Limit the kernel to half the inscribed radius and the step to the radius.
        radius_phys = float(inside.max())
        sigma_phys = tuple(min(su, radius_phys / 2.0) for su in sigma_phys)
        self.first_step = max(1, min(step_size, int(radius_phys / coarsest) - 1))
        if any(su > 0 for su in sigma_phys):
            self.values = gaussian_filter(self.values, sigma=tuple(su / s for su, s in zip(sigma_phys, self.spacing, strict=True)))
        count = int(np.count_nonzero(binary))
        self.iso = _keeping_count(self.values, count) if level is None else level
        self.free_level = level is None
        self.volume = count * float(np.prod(self.spacing))
        self.origin = np.asarray(origin_zyx)

    def room_for(self, stride: int, voxels: int) -> bool:
        """Whether the field is wider than ``voxels`` steps of ``stride`` along every axis."""
        return min(self.values.shape) > voxels * stride

    def mesh(self, stride: int, grow: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
        """The surface sampled every ``stride`` voxels, ``grow`` µm outside the field's level, as (vertices in µm x, y, z, faces)."""
        iso = self.iso - grow
        if grow > 0:
            # A rim of "outside" one step wide closes a surface that reaches the array's edge.
            rim = stride
            grid = np.pad(self.values, rim, mode="constant", constant_values=min(float(self.values.min()), iso) - 1.0)
        else:
            rim, grid = 0, self.values
        vertices, faces, _, _ = marching_cubes(grid, level=iso, step_size=stride)
        vertices = vertices - np.asarray(self.pads) - rim
        oz, oy, ox = self.origin
        sz, sy, sx = self.spacing
        xyz = np.column_stack([(vertices[:, 2] + ox) * sx, (vertices[:, 1] + oy) * sy, (vertices[:, 0] + oz) * sz]).astype(np.float32)
        return xyz, faces

    def grown(self, stride: int) -> float:
        """How far outside the surface a level at ``stride`` is taken when it falls apart on the true surface."""
        return _grown(stride, self.first_step, self.finest)


def _keeping_volume(field: _SurfaceField, xyz: np.ndarray, faces: np.ndarray, step: int) -> tuple[np.ndarray, np.ndarray]:
    """The mesh at the level whose enclosed volume is the voxels', by bisection, when the field's level is off by more than
    VOLUME_TOLERANCE. The field keeps the level found, so its coarser meshes are taken at it too."""
    def off(mesh) -> float:
        return enclosed_volume(*mesh) / field.volume - 1.0

    error = off((xyz, faces))
    if not field.free_level or abs(error) <= VOLUME_TOLERANCE or len(xyz) > VOLUME_MATCH_VERTICES:
        return xyz, faces
    best = (abs(error), field.iso, xyz, faces)
    # A lower level encloses more. Two voxels either way covers a structure one voxel thick.
    reach = 2.0 * max(field.spacing)
    low, high = (field.iso - reach, field.iso) if error < 0 else (field.iso, field.iso + reach)
    for _ in range(VOLUME_MATCH_TRIES):
        field.iso = (low + high) / 2.0
        try:
            mesh = field.mesh(step)
            error = off(mesh)
        except _MESHING_ERRORS:     # nothing left at this level: it is too high
            mesh, error = None, -1.0
        if mesh is not None and abs(error) < best[0]:
            best = (abs(error), field.iso, *mesh)
        if error < 0:
            high = field.iso
        else:
            low = field.iso
        if best[0] <= VOLUME_TOLERANCE / 2:
            break
    field.iso = best[1]
    return best[2], best[3]


# The finest mesh is simplified by this share of its faces, or by the largest half of it that leaves no more edges that are not a surface's.
# Below this share simplifying is not worth the work.
MIN_REDUCTION = 0.05


def _decimated_as_a_surface(xyz: np.ndarray, faces: np.ndarray, reduction: float) -> tuple[np.ndarray, np.ndarray]:
    """The mesh with ``reduction`` of its faces removed, or the most of that which does not make it less of a surface (an edge of three triangles,
    a flipped neighbour: see ``fit.topology_defects``) than it was; the mesh itself where nothing does."""
    before = topology_defects(faces)
    while reduction >= MIN_REDUCTION:
        smaller_xyz, smaller_faces = decimated(xyz, faces, reduction, agg=DECIMATION_AGGRESSION)
        if topology_defects(smaller_faces) <= before:
            return smaller_xyz, smaller_faces
        reduction /= 2
    return xyz, faces


def _finest_mesh(field: _SurfaceField, target_reduction: float, max_vertices: int) -> tuple[np.ndarray, np.ndarray, int]:
    """The mesh the object is drawn with, and the step it was sampled at."""
    step = field.first_step
    xyz, faces = _keeping_volume(field, *field.mesh(step), step)
    # Decimating a big mask takes minutes (10 million vertices, one thread). A grid twice as wide gives a quarter of the vertices in seconds.
    # A surface past RAW_VERTICES is sampled at the next step up, a little outside, and is not decimated.
    while len(xyz) > RAW_VERTICES and field.room_for(step, 16):
        step *= 2
        xyz, faces = field.mesh(step, field.grown(step))
    if target_reduction > 0 and step == field.first_step and len(faces) > MIN_FACES_TO_SIMPLIFY:
        xyz, faces = _decimated_as_a_surface(xyz, faces, target_reduction)
    if max_vertices and len(xyz) > max_vertices and len(faces) > MIN_FACES_TO_SIMPLIFY:
        xyz, faces = decimated(xyz, faces, 1.0 - max_vertices / len(xyz))
    return xyz, faces, step


def _coarser_meshes(field: _SurfaceField, finest: tuple[np.ndarray, np.ndarray], step: int, count: int,
                    coarsest_vertices: int) -> list[tuple[np.ndarray, np.ndarray]]:
    """Up to ``count`` meshes, each sampled on a grid twice as wide as the one before, until one has ``coarsest_vertices`` or fewer."""
    xyz, faces = finest
    finest_pieces = pieces(xyz, faces)
    levels: list[tuple[np.ndarray, np.ndarray]] = []
    previous, stride = len(xyz), step
    while len(levels) < count and previous > coarsest_vertices and field.room_for(stride, 8):
        stride *= 2
        try:
            # Not decimated: collapsing thin sheets leaves folds and needles.
            # The level is the field's own; only when it falls apart is it taken a little outside.
            cx, cf = field.mesh(stride)
            if pieces(cx, cf) > MAX_PIECES_GROWTH * finest_pieces + PIECES_SLACK:
                cx, cf = field.mesh(stride, field.grown(stride))
        except _MESHING_ERRORS as error:   # a level the field cannot give (nothing left at this step) ends the ladder
            log.warning("no coarser mesh at step %d (%s)", stride, error)
            break
        if len(cx) < 4 or len(cx) >= previous * 0.7:
            continue
        levels.append((cx, cf.astype(np.uint32)))
        previous = len(cx)
    return levels


def generate_mesh_levels(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, step_size: int = 1,
                         smooth_sigma: float | Floats = 0.7, target_reduction: float = 0.8,
                         level: float | None = None, max_vertices: int = 0, coarser: int = 0,
                         coarsest_vertices: int = levels.COARSEST_VERTICES, min_vertices: int = levels.MIN_VERTICES) -> tuple[bytes, list[tuple[np.ndarray, np.ndarray]]]:
    """Mesh a (Z, Y, X) mask by marching cubes on a signed distance field.

    Return a quantised payload (empty if meshing fails) and up to ``coarser`` further meshes as (vertices, faces).
    Each further mesh is sampled on a grid twice as wide as the one before; they stop at ``coarsest_vertices``.
    The surface is a level of the inside minus the outside distance, optionally smoothed: the one with as many voxel
    centres inside as the mask has voxels (unsmoothed, the voxel boundary), moved until the mesh encloses the voxels'
    volume where it is still off by more than VOLUME_TOLERANCE. A level that falls apart on the true surface (a sheet
    thinner than the step) is taken a little outside it.
    """
    if binary.sum() < 8:
        return b"", []
    try:
        field = _SurfaceField(binary, origin_zyx, voxel_edge, smooth_sigma, step_size, level)
        xyz, faces, step = _finest_mesh(field, target_reduction, max_vertices)
        payload = quantised_payload(xyz, faces.astype(np.uint32))
    except _MESHING_ERRORS as error:   # marching cubes and the distance transform refuse a speck that encloses no surface
        log.warning("meshing failed (%s); emitting no geometry", error)
        return b"", []
    if len(xyz) < min_vertices:
        return payload, []
    return payload, _coarser_meshes(field, (xyz, faces), step, coarser, coarsest_vertices)


def generate_outline(binary: np.ndarray, origin_yx: Floats, voxel_edge: Floats) -> bytes:
    """Trace a (Y, X) mask's boundary as closed line loops, in the skeleton payload with z at 0. Holes are loops."""
    if binary.sum() < 1:
        return b""
    try:
        loops = find_contours(np.pad(binary.astype(float), 1), level=0.5)  # padded so a box-filling instance still closes
        oy, ox = origin_yx
        sy, sx = (float(v) for v in voxel_edge)
        vertices, edges, offset = [], [], 0
        for loop in loops:
            loop = loop - 1.0
            if len(loop) < 3:
                continue
            if np.allclose(loop[0], loop[-1]):  # find_contours repeats the first point to close a ring
                loop = loop[:-1]
            n = len(loop)
            vertices.append(np.column_stack([(loop[:, 1] + ox) * sx, (loop[:, 0] + oy) * sy, np.zeros(n)]).astype(np.float32))
            edges.append((np.column_stack([np.arange(n), (np.arange(n) + 1) % n]) + offset).astype(np.uint32))
            offset += n
        return quantised_payload(np.vstack(vertices), np.vstack(edges)) if vertices else b""
    except _MESHING_ERRORS as error:
        log.warning("outlining failed (%s); emitting no geometry", error)
        return b""
