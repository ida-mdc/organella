"""Whether a drawn surface stands for its voxels: one test for every kind of surface.

A surface fits when these hold:

    edge     95% of its boundary lies within MAX_EDGE_VOXELS of the voxels' boundary, and 95% of theirs within that of it
    volume   it encloses between VOLUME_RANGE[0] and VOLUME_RANGE[1] times the voxels' volume, when they are at least MIN_VOLUME_VOXELS
    surface  a mesh is a surface: no edge belongs to more than two triangles and no two triangles turn opposite ways along one
             (see topology_defects), so it can be shaded, simplified and measured as one

Distances are counted in voxels of each axis, so an anisotropic grid is held to the same number of its own voxels along
every axis. The edge alone lets a thin object pass at half its volume (its whole surface is within a voxel or two of the
right one); the volume alone lets a wrong shape pass at the right size.

Ellipsoids and tubes are tested by filling them in on the voxel grid; meshes by their vertices' distance to the voxels'
boundary, the boundary voxels' distance to their vertices and the volume they enclose, without filling them in. A surface within half a
voxel of the voxels' faces can still enclose much less than an object of a few voxels, so their volume is not tested.
"""
from __future__ import annotations

import struct

import edt
import numpy as np
from scipy import ndimage

from organella.geometry.payloads import Floats

MAX_EDGE_VOXELS = 1.5
VOLUME_RANGE = (0.8, 1.25)
MIN_VOLUME_VOXELS = 1000
EDGE_PERCENTILE = 95
MIN_SURFACE_SIDE = 5        # an object of fewer voxels than a cube of this many a side is too small for the voxels' surface to be held to the mesh
MIN_PIECE_SIDE = 3          # a piece of the voxels smaller than a cube of this many voxels a side is not expected to be drawn


def _boundary(mask: np.ndarray) -> np.ndarray:
    """The True voxels of ``mask`` with a False face neighbour (or the array's edge)."""
    return mask & ~ndimage.binary_erosion(mask, border_value=0)


def _to(target: np.ndarray) -> np.ndarray:
    """Distance in voxels from every voxel to the nearest True voxel of ``target``."""
    return edt.edt(np.ascontiguousarray(~target), black_border=False)


def edge_distance(drawn: np.ndarray, voxels: np.ndarray) -> float:
    """The EDGE_PERCENTILE of the distances, in voxels, from each boundary voxel of one mask to the other's boundary, both ways."""
    if not drawn.any() or not voxels.any():
        return float("inf")
    a, b = _boundary(drawn), _boundary(voxels)
    return float(np.percentile(np.concatenate([_to(b)[a], _to(a)[b]]), EDGE_PERCENTILE))


def volume_ratio(drawn_volume: float, voxel_volume: float) -> float:
    return drawn_volume / voxel_volume if voxel_volume > 0 else float("inf")


def within(edge: float, ratio: float) -> bool:
    return edge <= MAX_EDGE_VOXELS and VOLUME_RANGE[0] <= ratio <= VOLUME_RANGE[1]


def filled_fits(drawn: np.ndarray, voxels: np.ndarray) -> bool:
    """The test for a shape filled in on the same grid as ``voxels``."""
    return within(edge_distance(drawn, voxels), volume_ratio(float(drawn.sum()), float(voxels.sum())))


def _grown(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, low_um: np.ndarray, high_um: np.ndarray):
    """``binary`` padded with background so the box ``low_um``..``high_um`` (µm, z, y, x) also lies on it; with its new origin."""
    spacing, origin = np.asarray(voxel_edge, float), np.asarray(origin_zyx, float)
    before = np.maximum(np.ceil(origin - low_um / spacing).astype(int) + 1, 0)
    after = np.maximum(np.ceil(high_um / spacing - (origin + np.array(binary.shape) - 1)).astype(int) + 1, 0)
    return np.pad(binary, list(zip(before, after, strict=True))), origin - before


def _centres(shape: Floats, origin: np.ndarray, spacing: np.ndarray, low: np.ndarray) -> np.ndarray:
    """Voxel centres (µm, z, y, x) of the sub-box of ``shape`` starting at index ``low``, one row per voxel."""
    return (np.indices(tuple(int(n) for n in shape)).reshape(len(shape), -1).T + origin + low) * spacing


def _clipped(drawn: np.ndarray, origin: np.ndarray, clip: tuple[np.ndarray, np.ndarray] | None) -> np.ndarray:
    """``drawn`` (on a grid whose first voxel is ``origin``) without the voxels outside ``clip``, the voxels ``low`` .. ``high`` (exclusive)."""
    if clip is None:
        return drawn
    inside = np.ones(drawn.shape, bool)
    for axis, (low, high) in enumerate(zip(*clip, strict=True)):
        at = np.arange(drawn.shape[axis]) + origin[axis]
        shape = [1] * drawn.ndim
        shape[axis] = -1
        inside &= ((at >= low) & (at < high)).reshape(shape)
    return drawn & inside


def ellipsoid_fits(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, payload: bytes,
                   clip: tuple[np.ndarray, np.ndarray] | None = None) -> bool:
    """Whether an ellipsoid payload (centre x, y, z; three radii; axes as rows, all µm) fits the voxels of ``binary``.
    ``origin_zyx`` is the box's first voxel, in voxels of ``voxel_edge``. With ``clip`` (voxels ``low`` .. ``high``, exclusive) only what lies
    there is compared: ``binary`` is then a piece of the instance, and so is the ellipsoid."""
    if len(payload) != 60:
        return False
    centre = np.array(struct.unpack_from("<3f", payload, 0), float)[::-1]
    radii = np.array(struct.unpack_from("<3f", payload, 12), float)
    axes = np.array(struct.unpack_from("<9f", payload, 24), float).reshape(3, 3)[:, ::-1]     # rows in z, y, x
    reach = radii.max()
    grid, origin = _grown(binary, origin_zyx, voxel_edge, centre - reach, centre + reach)
    spacing = np.asarray(voxel_edge, float)
    offset = _centres(grid.shape, origin, spacing, np.zeros(3)) - centre
    drawn = ((((offset @ axes.T) / radii) ** 2).sum(axis=1) <= 1.0).reshape(grid.shape)
    return filled_fits(_clipped(drawn, origin, clip), grid)


def tube_voxels(shape: Floats, origin_zyx: Floats, voxel_edge: Floats, vertices_zyx: np.ndarray,
                edges: np.ndarray, radii: np.ndarray) -> np.ndarray:
    """A tube filled in on a grid of ``shape``: each edge a cone between its nodes' radii, a ball at every node that ends or divides."""
    spacing, origin = np.asarray(voxel_edge, float), np.asarray(origin_zyx, float)
    inside = np.zeros(tuple(int(n) for n in shape), bool)

    def stamp(low_um, high_um, test):
        low = np.maximum(np.floor(low_um / spacing - origin).astype(int), 0)
        high = np.minimum(np.ceil(high_um / spacing - origin).astype(int) + 1, shape)
        if np.any(high <= low):
            return
        inside[tuple(slice(a, b) for a, b in zip(low, high, strict=True))] |= test(_centres(high - low, origin, spacing, low)).reshape(tuple(high - low))

    for a, b in np.asarray(edges, int):
        pa, pb, ra, rb = vertices_zyx[a], vertices_zyx[b], radii[a], radii[b]
        along = pb - pa
        length2 = max(float(along @ along), 1e-12)

        def cone(points, pa=pa, along=along, length2=length2, ra=ra, rb=rb):
            t = np.clip((points - pa) @ along / length2, 0.0, 1.0)
            return np.linalg.norm(points - (pa + t[:, None] * along), axis=1) <= ra + t * (rb - ra)
        reach = max(ra, rb)
        stamp(np.minimum(pa, pb) - reach, np.maximum(pa, pb) + reach, cone)
    degree = np.bincount(np.asarray(edges, int).ravel(), minlength=len(vertices_zyx))
    for v in np.flatnonzero((degree != 2) & (degree > 0)):
        centre, r = vertices_zyx[v], radii[v]
        stamp(centre - r, centre + r, lambda points, centre=centre, r=r: np.linalg.norm(points - centre, axis=1) <= r)
    return inside


def tube_fits(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, vertices_zyx: np.ndarray,
              edges: np.ndarray, radii: np.ndarray, clip: tuple[np.ndarray, np.ndarray] | None = None) -> bool:
    """Whether a tube (centre line in µm, z, y, x, and a radius per node) fits the voxels of ``binary``; with ``clip`` as ``ellipsoid_fits``."""
    reach = float(np.max(radii)) if len(radii) else 0.0
    grid, origin = _grown(binary, origin_zyx, voxel_edge, vertices_zyx.min(axis=0) - reach, vertices_zyx.max(axis=0) + reach)
    return filled_fits(_clipped(tube_voxels(grid.shape, origin, voxel_edge, vertices_zyx, edges, radii), origin, clip), grid)


def enclosed_volume(xyz: np.ndarray, faces: np.ndarray) -> float:
    """The volume a closed triangle mesh encloses (divergence theorem)."""
    t = np.asarray(xyz, float)[np.asarray(faces, int).reshape(-1, 3)]
    return abs(float(np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum())) / 6.0


def mesh_edge_distance(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, xyz: np.ndarray) -> float:
    """The EDGE_PERCENTILE of how far, in voxels, a mesh's vertices (µm, x, y, z) lie from the voxels' surface.

    The voxels' surface is where a voxel meets background: halfway between their centres, as marching cubes puts it."""
    spacing = np.asarray(voxel_edge, float)
    padded = np.pad(binary.astype(bool), 2)
    # Signed distance in voxels to the surface (inside positive): to the centre of the nearest voxel across, less half a voxel.
    # Signed so that interpolating between an inside and an outside voxel crosses zero on the surface.
    signed = np.where(padded, _to(~padded) - 0.5, 0.5 - _to(padded))
    at = np.asarray(xyz, float)[:, ::-1] / spacing - np.asarray(origin_zyx, float) + 2
    return float(np.percentile(np.abs(ndimage.map_coordinates(signed, at.T, order=1, mode="nearest")), EDGE_PERCENTILE))


def surface_fits(kind: str, payload: bytes, binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats) -> bool:
    """Whether a stored surface of ``kind`` (mesh, ellipsoid or tube, as the geometry file has it) fits the voxels of ``binary``."""
    from organella.geometry.payloads import decode_quantised
    if kind == "ellipsoid":
        return ellipsoid_fits(binary, origin_zyx, voxel_edge, payload)
    if kind == "tube":
        count = int(np.frombuffer(payload, np.uint32, count=1)[0])
        xyz, edges = decode_quantised(payload[:len(payload) - 4 * count], 2)
        radii = np.frombuffer(payload, np.float32, count=count, offset=len(payload) - 4 * count)
        return tube_fits(binary, origin_zyx, voxel_edge, xyz[:, ::-1].astype(float), edges, radii.astype(float))
    xyz, faces = decode_quantised(payload, 3)
    return mesh_fits(binary, origin_zyx, voxel_edge, xyz, faces)


def topology_defects(faces: np.ndarray) -> int:
    """How many edges of a triangle mesh make it something other than a surface: an edge that belongs to more than two triangles, and an edge
    that two triangles run along the same way (one of them is flipped). Zero for a surface; an open edge, where it is cut off, is not counted."""
    faces = np.asarray(faces, dtype=np.int64)
    if len(faces) == 0:
        return 0
    directed = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    base = int(faces.max()) + 1
    shared = np.unique(np.minimum(directed[:, 0], directed[:, 1]) * base + np.maximum(directed[:, 0], directed[:, 1]), return_counts=True)[1]
    along = np.unique(directed[:, 0] * base + directed[:, 1], return_counts=True)[1]
    return int((shared > 2).sum() + (along > 1).sum())


def _without_specks(binary: np.ndarray) -> np.ndarray:
    """The voxels without the pieces smaller than a MIN_PIECE_SIDE cube; all of them where none is that large."""
    pieces, count = ndimage.label(binary, np.ones((3,) * binary.ndim))
    sizes = np.bincount(pieces.ravel(), minlength=count + 1)
    kept = sizes >= MIN_PIECE_SIDE ** binary.ndim
    kept[0] = False
    return kept[pieces] if kept.any() else binary


def voxel_to_mesh_distance(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, xyz: np.ndarray) -> float:
    """The EDGE_PERCENTILE of how far, in voxels, the surface of the voxels' pieces that are not specks (half a voxel out from each boundary
    voxel's centre) lies from the nearest vertex of a mesh (µm, x, y, z)."""
    from scipy.spatial import cKDTree
    spacing = np.asarray(voxel_edge, float)
    boundary = np.argwhere(_boundary(_without_specks(binary.astype(bool)))) + np.asarray(origin_zyx, float)
    vertices = np.asarray(xyz, float)[:, ::-1] / spacing
    if not len(boundary) or not len(vertices):
        return float("inf")
    return float(np.percentile(np.maximum(cKDTree(vertices).query(boundary)[0] - 0.5, 0), EDGE_PERCENTILE))


def mesh_fits(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, xyz: np.ndarray, faces: np.ndarray) -> bool:
    """Whether a closed mesh (vertices in µm, x, y, z) fits the voxels of ``binary``: it is a surface, its vertices lie near the voxels' surface
    and the voxels' surface near its vertices, and an object of at least MIN_VOLUME_VOXELS encloses about its voxels' volume."""
    if topology_defects(faces) or mesh_edge_distance(binary, origin_zyx, voxel_edge, xyz) > MAX_EDGE_VOXELS:
        return False
    count = int(binary.sum())
    if count >= MIN_SURFACE_SIDE ** binary.ndim and voxel_to_mesh_distance(binary, origin_zyx, voxel_edge, xyz) > MAX_EDGE_VOXELS:
        return False
    if count < MIN_VOLUME_VOXELS:
        return True
    ratio = volume_ratio(enclosed_volume(xyz, faces), count * float(np.prod(voxel_edge)))
    return VOLUME_RANGE[0] <= ratio <= VOLUME_RANGE[1]
