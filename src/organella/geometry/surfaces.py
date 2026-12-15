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

import numpy as np
from skimage.measure import find_contours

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
