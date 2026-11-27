"""How an instance is drawn: a marching-cubes mesh, an outline in a plane, or a far smaller primitive.

    ellipsoid   round and compact          15 floats, drawn from one shared sphere
    tube        elongated, one branch      a centre line with a radius per node
    mesh        everything else            marching cubes on a signed distance field

The kind is chosen from measurements the report already has. It changes nothing that is measured.
"""
from __future__ import annotations

import logging
import math
import struct
from typing import Sequence

import edt
import numpy as np
from scipy.ndimage import gaussian_filter
from skimage.measure import find_contours, marching_cubes

from organella.geometry import levels
from organella.geometry.levels import DECIMATION_AGGRESSION, decimated, pieces
from organella.geometry.payloads import quantised_payload

log = logging.getLogger(__name__)

# Above this sphericity an instance is near its ellipsoid, unless elongated.
# A short smooth rod also passes, and the ellipsoid draws it too fat.
ELLIPSOID_MIN_SPHERICITY = 0.75
ELLIPSOID_MAX_ASPECT = 3.0
# Ellipsoids are for small instances; on a big one (a nucleus) the mismatch with the outline shows.
ELLIPSOID_MAX_VOLUME_UM3 = 0.5
# Smallest intersection over union between an ellipsoid and the instance's voxels.
ELLIPSOID_MIN_FIT = 0.85
# Below this aspect a skeleton is one branch as long as the diameter, and a tube would be a stub.
TUBE_MIN_ASPECT = 3.0
# An aspect ratio below this is a collapsed measurement.
ASPECT_FLOOR = 1.0
# A marching-cubes mesh past this many vertices is sampled on a wider grid instead of decimated.
RAW_VERTICES = 4_000_000
# A coarse level on the true surface may have this many times the finest level's pieces, plus a slack, before it is taken outside.
COARSE_PIECES_GROWTH = 1.1
COARSE_PIECES_SLACK = 5
# What marching cubes and contour tracing raise when a field has no surface to give.
_MESHING_ERRORS = (ValueError, RuntimeError)


def choose_surface(sphericity: float | None, aspect: float | None, branches: float | None, has_skeleton: bool,
                   volume_um3: float | None) -> str:
    """Which kind of surface to store for one instance. A missing metric gives a mesh."""
    def known(value) -> bool:
        return value is not None and not (isinstance(value, float) and math.isnan(value))

    if known(aspect) and aspect < ASPECT_FLOOR:
        aspect = None
    if has_skeleton and known(aspect) and aspect >= TUBE_MIN_ASPECT and known(branches) and branches >= 1:
        return "tube"
    if (known(sphericity) and sphericity >= ELLIPSOID_MIN_SPHERICITY and known(aspect) and aspect <= ELLIPSOID_MAX_ASPECT
            and known(volume_um3) and volume_um3 <= ELLIPSOID_MAX_VOLUME_UM3):
        return "ellipsoid"
    return "mesh"


def ellipsoid_fit(binary: np.ndarray, origin_zyx: Sequence[float], voxel_edge: Sequence[float], payload: bytes) -> float:
    """Intersection over union of an ellipsoid payload and one instance's voxels; 0 for no usable payload.

    ``binary`` is the instance's bounding box in (Z, Y, X), ``origin_zyx`` its first voxel in voxels of ``voxel_edge``.
    The part of the ellipsoid outside the box is counted from its volume.
    """
    if len(payload) != 60:
        return 0.0
    centre, radii, axes = (np.array(v, dtype=float) for v in (struct.unpack_from("<3f", payload, 0),
                                                              struct.unpack_from("<3f", payload, 12),
                                                              struct.unpack_from("<9f", payload, 24)))
    spacing = np.asarray(voxel_edge, dtype=float)
    grid = np.meshgrid(*[(np.arange(n) + o) * s for n, o, s in zip(binary.shape, origin_zyx, spacing)], indexing="ij")
    offset = np.stack(grid[::-1], axis=-1) - centre          # x, y, z, as the payload is
    inside = (((offset @ axes.reshape(3, 3).T) / radii) ** 2).sum(axis=-1) <= 1.0
    overlap = float(np.count_nonzero(binary & inside))
    total = float(np.count_nonzero(binary)) + 4.0 / 3.0 * math.pi * float(np.prod(radii)) / float(np.prod(spacing)) - overlap
    return overlap / total if total > 0 else 0.0


def sigma_for_shape(sphericity: float, fill_ratio: float, sigma_min: float = 0.3, sigma_max: float = 1.5) -> float:
    """Gaussian sigma from roundness and fill ratio (voxels over box voxels): blobs get more smoothing, thin structures less."""
    if math.isnan(sphericity) or math.isnan(fill_ratio):
        return (sigma_min + sigma_max) / 2.0
    blob = math.sqrt(sphericity * min(1.0, fill_ratio / (math.pi / 6.0)))
    return sigma_min + (sigma_max - sigma_min) * blob


def instance_sigma(option: float | Sequence[float], sphericity: float, fill_ratio: float):
    """The option's smoothing for one instance, shape-scaled: a number, or one per axis. 0 is no smoothing."""
    def one(value: float) -> float:
        return 0.0 if value <= 0 else sigma_for_shape(sphericity, fill_ratio, sigma_max=value * 2)

    return one(float(option)) if isinstance(option, (int, float)) else tuple(one(float(v)) for v in option)


def _distance_to_background(mask: np.ndarray, spacing: Sequence[float]) -> np.ndarray:
    """µm from every True voxel of ``mask`` to the nearest False one, float32."""
    return edt.edt(np.ascontiguousarray(mask), anisotropy=tuple(float(v) for v in spacing), black_border=False)


def _grown(stride: int, first: int, finest: float) -> float:
    """How far outside the true surface (µm) to take a field sampled every ``stride`` voxels, ``first`` being the finest step.

    Half the difference in step."""
    return 0.5 * (stride - first) * finest


def generate_mesh_levels(binary: np.ndarray, origin_zyx: Sequence[int], voxel_edge: Sequence[float], step_size: int = 1,
                         smooth_sigma: float | Sequence[float] = 0.7, target_reduction: float = 0.8,
                         level: float | None = None, max_vertices: int = 0, coarser: int = 0,
                         coarsest_vertices: int = levels.COARSEST_VERTICES, min_vertices: int = levels.MIN_VERTICES) -> tuple[bytes, list[tuple[np.ndarray, np.ndarray]]]:
    """Mesh a (Z, Y, X) mask by marching cubes on a signed distance field.

    Return a quantised payload (empty if meshing fails) and up to ``coarser`` further meshes as (vertices, faces).
    Each further mesh is sampled on a grid twice as wide as the one before; they stop at ``coarsest_vertices``.
    The surface is the zero level of the inside minus the outside distance, optionally smoothed, at the voxel boundary.
    A level that falls apart on the true surface (a sheet thinner than the step) is taken a little outside it.
    """
    if binary.sum() < 8:
        return b"", []
    try:
        spacing = tuple(float(v) for v in voxel_edge)
        finest, coarsest = min(spacing), max(spacing)
        # One sigma is in the finest voxel: the same blur in µm along every axis. Three are each in voxels of their axis.
        if isinstance(smooth_sigma, (int, float)):
            sigma_phys = (max(0.0, float(smooth_sigma)) * finest,) * len(spacing)
        else:
            sigma_phys = tuple(max(0.0, float(v)) * s for v, s in zip(smooth_sigma, spacing))
        # Padded with background so the field settles to "outside" before the border.
        pads = tuple(1 if su <= 0 else int(math.ceil(3.0 * su / s)) + 1 for su, s in zip(sigma_phys, spacing))
        padded = np.pad(binary.astype(bool), [(p, p) for p in pads])
        inside = _distance_to_background(padded, spacing)
        field = inside - _distance_to_background(~padded, spacing)
        # Limit the kernel to half the inscribed radius and the step to the radius.
        radius_phys = float(inside.max())
        del inside, padded
        sigma_phys = tuple(min(su, radius_phys / 2.0) for su in sigma_phys)
        step = max(1, min(step_size, int(radius_phys / coarsest) - 1))
        if any(su > 0 for su in sigma_phys):
            field = gaussian_filter(field, sigma=tuple(su / s for su, s in zip(sigma_phys, spacing)))
        base = 0.0 if level is None else level
        origin = np.asarray(origin_zyx)

        def mesh_at(stride: int, grow: float) -> tuple[np.ndarray, np.ndarray]:
            iso = base - grow
            if grow > 0:
                # A rim of "outside" one step wide closes a surface that reaches the array's edge.
                rim = stride
                grid = np.pad(field, rim, mode="constant", constant_values=min(float(field.min()), iso) - 1.0)
            else:
                rim, grid = 0, field
            vertices, faces, _, _ = marching_cubes(grid, level=iso, step_size=stride)
            vertices = vertices - np.asarray(pads) - rim
            oz, oy, ox = origin
            sz, sy, sx = spacing
            xyz = np.column_stack([(vertices[:, 2] + ox) * sx, (vertices[:, 1] + oy) * sy,
                                   (vertices[:, 0] + oz) * sz]).astype(np.float32)
            return xyz, faces

        first = step
        xyz, faces = mesh_at(step, 0.0)
        # Decimating a big mask takes minutes (10 million vertices, one thread). A grid twice as wide gives a quarter of the vertices in seconds.
        # A surface past RAW_VERTICES is sampled at the next step up, a little outside, and is not decimated.
        while len(xyz) > RAW_VERTICES and min(field.shape) > 16 * step:
            step *= 2
            xyz, faces = mesh_at(step, _grown(step, first, finest))
        decimating = target_reduction > 0 and step == first
        if decimating and len(faces) > 100:
            xyz, faces = decimated(xyz, faces, target_reduction, agg=DECIMATION_AGGRESSION)
        if max_vertices and len(xyz) > max_vertices and len(faces) > 100:
            xyz, faces = decimated(xyz, faces, 1.0 - max_vertices / len(xyz))
        payload = quantised_payload(xyz, faces.astype(np.uint32))
    except _MESHING_ERRORS as error:   # marching cubes and the distance transform refuse a speck that encloses no surface
        log.warning("meshing failed (%s); emitting no geometry", error)
        return b"", []
    finest_pieces = pieces(xyz, faces)
    levels, previous, stride = [], len(xyz), step
    if previous < min_vertices:
        coarser = 0
    while len(levels) < coarser and previous > coarsest_vertices and min(field.shape) > 4 * stride * 2:
        stride *= 2
        try:
            # Not decimated: collapsing thin sheets leaves folds and needles.
            # The level is the field's zero level; only when it falls apart is it taken a little outside.
            cx, cf = mesh_at(stride, 0.0)
            if pieces(cx, cf) > COARSE_PIECES_GROWTH * finest_pieces + COARSE_PIECES_SLACK:
                cx, cf = mesh_at(stride, _grown(stride, first, finest))
        except _MESHING_ERRORS as error:   # a level the field cannot give (nothing left at this step) ends the ladder
            log.warning("no coarser mesh at step %d (%s)", stride, error)
            break
        if len(cx) < 4 or len(cx) >= previous * 0.7:
            continue
        levels.append((cx, cf.astype(np.uint32)))
        previous = len(cx)
    return payload, levels


def generate_outline(binary: np.ndarray, origin_yx: Sequence[int], voxel_edge: Sequence[float]) -> bytes:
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
