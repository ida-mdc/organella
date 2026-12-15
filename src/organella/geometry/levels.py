"""Levels of detail of a big mesh, each cut into spatial fragments (the tiles of a tileset, see tileset.py).

Level 0 is the mesh as meshed. Each further level has about a quarter of the vertices of the one before.
A level is cut on a regular grid; each triangle goes to the cell holding its centroid.
The grids are nested (one origin, a cell twice as wide per level), so the fragments form a tree.
Fragments of different levels do not meet exactly; there are cracks between them.
"""
from __future__ import annotations

import threading
from typing import Any
from dataclasses import dataclass, field

import fast_simplification
import numpy as np
from scipy.spatial import cKDTree
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from organella.geometry import quadric, workers
from organella.geometry.fit import topology_defects
from organella.geometry.tileset import glb

# A mesh with fewer vertices than this is not worth fragmenting: one payload in the geometry file is as cheap.
MIN_VERTICES = 6_000
# Vertices a fragment aims at, and where the levels stop. A fragment of 8-16k vertices is a few tens of kB deflated.
FRAGMENT_VERTICES = 12_000
COARSEST_VERTICES = 2_000
# Stored surface of a whole-structure mask: the finest level with at most this many vertices. Drawn until the fragments load.
# An instance keeps its coarsest level.
MASK_STORED_VERTICES = 200_000
# A mask of more vertices than this may have a first coarse level that keeps under ``MIN_COARSE_AREA`` of its area, because it is too big to start from.
# A smaller one may not: a Golgi mask of 244,000 vertices had a level of a quarter of its area, and is drawn in full.
MASK_THINNED_VERTICES = 1_000_000
# A level is cut only if its error is at most this share of the structure's extent.
# Coarser levels would show below about 150 px, which the stored surface covers. The two finest levels are always cut.
LEVEL_ERROR_SHARE = 0.01
# Each level keeps about this share of the vertices of the one before.
LEVEL_KEEP = 0.25
MAX_LEVELS = 8
# The error of a level is this percentile of its edge lengths.
ERROR_PERCENTILE = 95
# A level keeps at least this share of the previous level's surface area, and has at most this growth in pieces.
# A thin double-sided sheet (ER) simplified until its two sides meet loses both.
MIN_AREA_KEPT = 0.85
MAX_PIECES_GROWTH = 1.1
# A level may also have this many pieces more than that growth allows, so a surface of a handful of pieces is not held to a fraction of one.
PIECES_SLACK = 5
# A mesh of fewer faces than this is not simplified: there is nothing to save.
MIN_FACES_TO_SIMPLIFY = 100
# A level has at most this share of the previous level's vertices. A stalled simplifier would give 24k, 18k, 16k.
MAX_LEVEL_SIZE = 0.6
# A level sampled from the volume keeps at least this share of the finest level's area. A sheet thinner than the grid step loses most of it.
MIN_COARSE_AREA = 0.3
# A level is dropped if more than this share of its edges are folded over (see _folded).
MAX_FOLDED = 0.01
# Under this many faces the fold check is skipped.
MIN_FACES_FOR_FOLD_GATE = 1000
# fast_simplification aggressiveness (0 to 10, default 7). At 7, ER sheets one to three voxels thick crack into shards.
DECIMATION_AGGRESSION = 3
# The levels of the instances of a structure end where each instance's own ladder does, so the last level is all their coarsest meshes
# together: thousands of small instances are millions of vertices there, however far away the structure is. Above it come levels made by
# giving each instance a share of a quarter of the vertices (see merged_levels), until the whole structure is about this many vertices.
MERGED_COARSEST_VERTICES = 20_000
MAX_MERGED_LEVELS = 8
# The fewest vertices a stand-in for an instance has (an icosahedron). An instance with a smaller share than this is left out.
MIN_PROXY_VERTICES = 12
# An ellipsoid stands in for an instance only if the instance's vertices are within this share of the ellipsoid's smallest diameter of it.
# Measured on the HeLa-3 cells: mitochondria, lysosomes, lipid droplets and endosomes have a median of 0.3 and 90 % under 0.6; an ER
# network, whose sheets spread through the volume the ellipsoid encloses, has a median of 0.8. A network that fails this is simplified or kept.
PROXY_MAX_DEVIATION = 0.6
# An instance is drawn as an ellipsoid only if it is no longer than this many times the error of the level below: a piece longer than that is
# off the ellipsoid by more than the level is allowed to be off (an ER tube several micrometres long drawn as an egg), and keeps its surface.
STAND_IN_MAX_EXTENT = 4.0
# An instance that is simplified may lie no farther from its simplified surface, nor that from it, than this many times the error of the level below.
SHAPE_SLACK = 2.0
# A level has at least this share of the vertices of the one before. Each is asked to keep a quarter, so one that keeps a twentieth has lost
# surface: the ladder ends before it.
MIN_LEVEL_SIZE = 0.05
SEAM_SLACK = 1.25
# A level leaves out the connected pieces of an instance whose largest extent is under this many times the error of the level below: from
# that far away such a piece is not seen. Measured on the HeLa-3 ER (2,679 pieces in one instance): the pieces under 0.2 um hold 1 % of the area,
# under 0.5 um 30 %. On HeLa-3 cell 1, 8 leaves the ER and golgi ladders where they were and gives the mitochondrial membrane two levels of
# errors 1.7 and 17.8 um; 2 changes no ladder there.
CULL_EXTENT_FACTOR = 2.0
# But a level never leaves out more than this share of the surface of its structure: the smallest pieces go first, all of a size together, so the
# threshold is one size for the whole structure. A Golgi mask of 9,212 pieces (HeLa-like beta cell) has 93 % of them under 0.5 um holding 46 % of its
# area, and a cull by size alone left 4 % of the area at its coarsest level.
CULL_AREA_SHARE = 0.1
# A mesh of more faces than this is simplified by fast_simplification, the quadric simplifier being written in Python.
QUADRIC_MAX_FACES = 1_000_000
# Decimation in two threads at once returned wrong surfaces for some meshes.
_DECIMATION_LOCK = threading.Lock()


@dataclass
class Fragment:
    cell: tuple[int, ...]
    tile: bytes               # the glb
    vertices: int
    triangles: int


@dataclass
class Level:
    error_phys: float
    origin: tuple[float, ...]
    cell_edge: tuple[float, float, float]
    fragments: list[Fragment] = field(default_factory=list)
    merged: bool = False        # made by merged_levels, not from the instances' own ladders


def decimated(xyz: np.ndarray, faces: np.ndarray, reduction: float, **options) -> tuple[np.ndarray, np.ndarray]:
    """The mesh with ``reduction`` of its faces removed, in a worker process when the run has them."""
    return workers.run(_decimated_here, xyz, faces, reduction, **options)


def _decimated_here(xyz: np.ndarray, faces: np.ndarray, reduction: float, **options) -> tuple[np.ndarray, np.ndarray]:
    with _DECIMATION_LOCK:
        xyz, faces = fast_simplification.simplify(xyz, faces.astype(int), target_reduction=reduction, verbose=False, **options)
    return xyz.astype(np.float32), faces


def _edge_error(xyz: np.ndarray, faces: np.ndarray) -> float:
    corners = xyz[faces]
    edges = np.concatenate([np.linalg.norm(corners[:, a] - corners[:, b], axis=1) for a, b in ((0, 1), (1, 2), (2, 0))])
    return float(np.percentile(edges, ERROR_PERCENTILE)) if len(edges) else 0.0


def area(xyz: np.ndarray, faces: np.ndarray) -> float:
    corners = xyz[faces].astype(np.float64)
    return float(0.5 * np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1).sum())


def pieces(xyz: np.ndarray, faces: np.ndarray) -> int:
    """How many separate connected surfaces the triangles make up."""
    n = len(xyz)
    graph = coo_matrix((np.ones(len(faces) * 3), (np.r_[faces[:, 0], faces[:, 1], faces[:, 2]], np.r_[faces[:, 1], faces[:, 2], faces[:, 0]])),
                       shape=(n, n))
    labels = connected_components(graph, directed=False)[1]
    return int(np.unique(labels[np.unique(faces)]).size)


def _folded(xyz: np.ndarray, faces: np.ndarray) -> float:
    """The share of edges with two faces where the surface turns back by more than 140 degrees."""
    faces = np.asarray(faces, dtype=np.int64)
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    if len(faces) < 2:
        return 0.0
    corners = xyz[faces].astype(np.float64)
    normals = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-18)
    edges = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    owner = np.tile(np.arange(len(faces)), 3)
    key = np.minimum(edges[:, 0], edges[:, 1]).astype(np.int64) * len(xyz) + np.maximum(edges[:, 0], edges[:, 1])
    order = np.argsort(key, kind="stable")
    key, owner = key[order], owner[order]
    pairs = np.flatnonzero(key[1:] == key[:-1])
    if not len(pairs):
        return 0.0
    turn = np.einsum("ij,ij->i", normals[owner[pairs]], normals[owner[pairs + 1]])
    return float((turn < np.cos(np.radians(140.0))).mean())


def _still_the_same_surface(xyz: np.ndarray, faces: np.ndarray, smaller_xyz: np.ndarray, smaller_faces: np.ndarray) -> bool:
    """Whether the coarser mesh keeps the surface: most of its area, no more pieces than before, and no more edges that are not a surface's."""
    if len(smaller_faces) == 0:
        return False
    # Simplifying can make an edge of three triangles or flip a neighbour: the coarser mesh is no worse than the finer in that.
    if topology_defects(smaller_faces) > topology_defects(faces):
        return False
    if area(smaller_xyz, smaller_faces) < MIN_AREA_KEPT * area(xyz, faces):
        return False
    if len(smaller_faces) >= MIN_FACES_FOR_FOLD_GATE and _folded(smaller_xyz, smaller_faces) > MAX_FOLDED:
        return False
    return pieces(smaller_xyz, smaller_faces) <= MAX_PIECES_GROWTH * pieces(xyz, faces) + PIECES_SLACK


def _level_size_limit(vertices: int) -> float:
    """The largest share of the vertices the next level may have. A small mesh is allowed 0.9."""
    return MAX_LEVEL_SIZE if vertices >= 2 * MIN_FACES_FOR_FOLD_GATE else 0.9


def _grid(xyz: np.ndarray, faces: np.ndarray, fragment_vertices: int) -> tuple[np.ndarray, float]:
    """Where the grid starts, and the side of a cell on the finest level.

    A cell the surface passes through holds about ``fragment_vertices``, taking 1.5 side² of surface per cell."""
    low, high = xyz.min(axis=0).astype(np.float64), xyz.max(axis=0).astype(np.float64)
    side = float(np.sqrt(fragment_vertices * max(area(xyz, faces), 1e-12) / (1.5 * len(xyz))))
    # At most 256 cells along the longest side.
    return low, max(side, float((high - low).max()) / 256.0)


def _fragments(xyz: np.ndarray, faces: np.ndarray, origin: np.ndarray, side: float, ids: np.ndarray | None = None,
               error_phys: float | None = None) -> Level:
    """One level cut on the grid at ``origin``. ``ids`` is the instance of each vertex."""
    centroids = xyz[faces].astype(np.float64).mean(axis=1)
    cells = np.clip(np.floor((centroids - origin) / side), 0, 2 ** 20 - 1).astype(np.int64)
    keys = (cells[:, 0] << 40) | (cells[:, 1] << 20) | cells[:, 2]
    order = np.argsort(keys, kind="stable")
    keys, faces, cells = keys[order], faces[order], cells[order]
    starts = np.flatnonzero(np.r_[True, keys[1:] != keys[:-1]])
    stops = np.r_[starts[1:], len(keys)]
    level = Level(error_phys=_edge_error(xyz, faces) if error_phys is None else error_phys, origin=tuple(float(v) for v in origin), cell_edge=(side, side, side))
    for start, stop in zip(starts, stops, strict=True):
        used, local = np.unique(faces[start:stop], return_inverse=True)
        level.fragments.append(Fragment(tuple(int(v) for v in cells[start]), glb(xyz[used], local.reshape(-1, 3), None if ids is None else ids[used]), len(used), int(stop - start)))
    return level


def level_meshes(xyz: np.ndarray, faces: np.ndarray, coarsest_vertices: int = COARSEST_VERTICES,
                 coarser: list[tuple[np.ndarray, np.ndarray]] | None = None,
                 stored_vertices: int = 0) -> tuple[list[tuple[np.ndarray, np.ndarray]], tuple[np.ndarray, np.ndarray]]:
    """The mesh at each level, finest first, and the mesh the geometry file keeps as the instance's surface.

    The kept surface is the finest level with at most ``stored_vertices`` vertices, else the coarsest. 0 means the coarsest.
    ``coarser`` are meshes from the distance field on wider grids, finest first; they are the levels after the first.
    When they run out, or there are none, the last level is decimated.
    """
    xyz, faces = np.asarray(xyz, dtype=np.float32), np.asarray(faces, dtype=np.int64)
    levels = [(xyz, faces)]
    finest_area = area(xyz, faces)
    stored = (xyz, faces) if len(xyz) <= stored_vertices else None
    for next_xyz, next_faces in coarser or []:
        if len(levels) >= MAX_LEVELS:
            break
        if len(next_xyz) >= len(xyz) * 0.7:
            continue
        # A field sampled too coarsely (ER at a step wider than its sheets) gives a blob; it and every wider grid are dropped.
        # Exception: while the last level is still too big to start from.
        if area(next_xyz, np.asarray(next_faces, dtype=np.int64)) < MIN_COARSE_AREA * finest_area and len(xyz) <= MASK_THINNED_VERTICES:
            break
        if len(next_faces) >= MIN_FACES_FOR_FOLD_GATE and _folded(np.asarray(next_xyz, dtype=np.float32), next_faces) > MAX_FOLDED:
            continue
        xyz, faces = np.asarray(next_xyz, dtype=np.float32), np.asarray(next_faces, dtype=np.int64)
        levels.append((xyz, faces))
        stored = stored or ((xyz, faces) if len(xyz) <= stored_vertices else None)
    # With meshes from the volume the ladder is theirs; decimating the last one would add folds.
    while not coarser and len(xyz) > coarsest_vertices and len(levels) < MAX_LEVELS and len(faces) > MIN_FACES_TO_SIMPLIFY:
        smaller_xyz, smaller_faces = decimated(xyz, faces, 1.0 - LEVEL_KEEP, agg=DECIMATION_AGGRESSION)
        if len(smaller_xyz) >= len(xyz) * _level_size_limit(len(xyz)) or not _still_the_same_surface(xyz, faces, smaller_xyz, smaller_faces):
            break      # the simplifier stalls or wrecks the surface: this is the coarsest level
        xyz, faces = smaller_xyz, smaller_faces.astype(np.int64)
        levels.append((xyz, faces))
        stored = stored or ((xyz, faces) if len(xyz) <= stored_vertices else None)
    return levels, stored or (xyz, faces)


def _icosahedron() -> tuple[np.ndarray, np.ndarray]:
    t = (1 + 5 ** 0.5) / 2
    xyz = np.array([[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
                    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]], dtype=np.float64)
    faces = np.array([[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
                      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]])
    return xyz / np.linalg.norm(xyz, axis=1, keepdims=True), faces


def _icosphere() -> tuple[np.ndarray, np.ndarray]:
    """The icosahedron with each edge cut once, pushed out to the sphere: 42 vertices, 80 faces."""
    xyz, faces = _icosahedron()
    points, middle, out = list(xyz), {}, []
    for a, b, c in faces:
        mids = []
        for u, v in ((a, b), (b, c), (c, a)):
            key = (min(u, v), max(u, v))
            if key not in middle:
                m = points[u] + points[v]
                points.append(m / np.linalg.norm(m))
                middle[key] = len(points) - 1
            mids.append(middle[key])
        ab, bc, ca = mids
        out += [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]
    return np.array(points), np.array(out)


_PROXIES = {12: _icosahedron(), 42: _icosphere()}


def proxy(xyz: np.ndarray, vertices: int) -> tuple[np.ndarray, np.ndarray]:
    """A stand-in for a small mesh: an ellipsoid with its centre, axes and spread, as a 12- or 42-vertex polyhedron."""
    unit, faces = _PROXIES[vertices]
    points = np.asarray(xyz, dtype=np.float64)
    centre = points.mean(axis=0)
    values, axes = np.linalg.eigh(np.cov((points - centre).T) if len(points) > 3 else np.eye(3) * 1e-12)
    # A surface of radius r has a variance of r² / 3 along each axis.
    radii = np.sqrt(3 * np.maximum(values, 1e-18))
    return (centre + (unit * radii) @ axes.T).astype(np.float32), faces.copy()


def _stands_in(xyz: np.ndarray, stand_in: tuple[np.ndarray, np.ndarray]) -> bool:
    """Whether the stand-in (an ellipsoid) is a fair picture of the mesh: its vertices are within ``PROXY_MAX_DEVIATION`` of the ellipsoid's smallest
    diameter of it. A compact body is; a network of sheets that fills the ellipsoid is not."""
    points = np.asarray(xyz, dtype=np.float64)
    values = np.linalg.eigvalsh(np.cov((points - points.mean(axis=0)).T)) if len(points) > 3 else np.zeros(3)
    smallest_diameter = 2 * float(np.sqrt(3 * max(values[0], 1e-18)))
    return deviation(xyz, *stand_in) <= PROXY_MAX_DEVIATION * smallest_diameter


def _pieces_of(xyz: np.ndarray, faces: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The label of each vertex's connected piece, and the length of each piece's bounding-box diagonal and its surface area."""
    n = len(xyz)
    graph = coo_matrix((np.ones(len(faces) * 3), (np.r_[faces[:, 0], faces[:, 1], faces[:, 2]], np.r_[faces[:, 1], faces[:, 2], faces[:, 0]])),
                       shape=(n, n))
    count, label = connected_components(graph, directed=False)
    low, high = np.full((count, 3), np.inf), np.full((count, 3), -np.inf)
    np.minimum.at(low, label, xyz)
    np.maximum.at(high, label, xyz)
    corners = xyz[faces].astype(np.float64)
    triangle = 0.5 * np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1)
    return label, np.linalg.norm(high - low, axis=1), np.bincount(label[faces[:, 0]], weights=triangle, minlength=count)


def cull_extent(meshes: list[tuple[np.ndarray, np.ndarray]], limit: float) -> float:
    """The size under which the pieces of ``meshes`` (the instances of one structure, or its one mask) are left out of a level: the pieces that
    are not seen from that far (``limit`` long or less), the smallest first and every piece of a size together, but not more than
    ``CULL_AREA_SHARE`` of their surface. 0 where nothing is left out."""
    if limit <= 0:
        return 0.0
    found = [_pieces_of(x, f)[1:] for x, f in meshes if len(f)]
    if not found:
        return 0.0
    size, surface = np.concatenate([e for e, _ in found]), np.concatenate([a for _, a in found])
    order = np.argsort(size)
    size, running = size[order], np.cumsum(surface[order])
    fits = (running <= CULL_AREA_SHARE * surface.sum())[np.searchsorted(size, size, side="right") - 1] & (size <= limit)
    return float(size[fits].max()) if fits.any() else 0.0


def cull_pieces(xyz: np.ndarray, faces: np.ndarray, extent: float) -> tuple[np.ndarray, np.ndarray] | None:
    """The mesh without the connected pieces whose bounding box is no longer than ``extent`` along its diagonal; None if nothing is left."""
    if extent <= 0 or len(faces) == 0:
        return xyz, faces
    label, size, _ = _pieces_of(xyz, faces)
    big = size > extent
    if big.all():
        return xyz, faces
    kept = faces[big[label[faces[:, 0]]]]
    if len(kept) == 0:
        return None
    used, inverse = np.unique(kept, return_inverse=True)
    return xyz[used], inverse.reshape(-1, 3).astype(np.int64)


def _simplified(xyz: np.ndarray, faces: np.ndarray, vertices: int, aggression: int = DECIMATION_AGGRESSION) -> tuple[np.ndarray, np.ndarray]:
    """The mesh at about ``vertices`` vertices: by ``quadric.simplify`` (which stays on the surface of a thin sheet and never makes an edge of
    three triangles), or by ``decimated`` for a mesh too big for it."""
    if len(faces) <= QUADRIC_MAX_FACES:
        smaller_xyz, smaller_faces = quadric.simplify(xyz, faces, max(int(len(faces) * vertices / len(xyz)), 4))
        return smaller_xyz.astype(np.float32), smaller_faces
    return decimated(xyz, faces, 1.0 - vertices / len(xyz), agg=aggression)


def _within(xyz: np.ndarray, faces: np.ndarray, other_xyz: np.ndarray, other_faces: np.ndarray, limit: float) -> bool:
    """Whether two surfaces are within ``limit`` of each other in both directions (see ``deviation``): neither has a part far from the other."""
    return deviation(xyz, other_xyz, other_faces) <= limit and deviation(other_xyz, xyz, faces) <= limit


def _reduced(xyz: np.ndarray, faces: np.ndarray, vertices: int, cull: float = 0.0, error: float = 0.0) -> tuple[np.ndarray, np.ndarray] | None:
    """The mesh at about ``vertices`` vertices, for a level that leaves out the pieces of ``cull`` long or less (see ``cull_extent``).

    Those pieces are left out first. The rest is simplified where that keeps the
    surface (its area, its pieces, no fold). Where the simplifier stops short, as it does at a couple of hundred vertices for a closed blob, an
    ellipsoid takes its place if the mesh is compact enough for one (see ``_stands_in``). A mesh that is neither, such as an ER network, stays
    as it is. None where nothing is left, or there is not room for even an ellipsoid."""
    culled = cull_pieces(xyz, faces, cull)
    if culled is None:
        return None
    xyz, faces = culled
    if vertices >= len(xyz) * 0.9:
        return xyz, faces
    if vertices >= 60:
        smaller_xyz, smaller_faces = _simplified(xyz, faces, vertices)
        smaller_faces = np.asarray(smaller_faces, dtype=np.int64)
        if (len(smaller_xyz) <= 1.5 * vertices and _still_the_same_surface(xyz, faces, smaller_xyz, smaller_faces)
                and (error <= 0 or _within(xyz, faces, smaller_xyz, smaller_faces, SHAPE_SLACK * error))):
            return smaller_xyz, smaller_faces
    if vertices < MIN_PROXY_VERTICES:
        return None
    if error > 0 and np.linalg.norm(xyz.max(axis=0) - xyz.min(axis=0)) > STAND_IN_MAX_EXTENT * error:
        return xyz, faces
    stand_in = proxy(xyz, 42 if vertices >= 24 else 12)
    return stand_in if _stands_in(xyz, stand_in) else (xyz, faces)


def deviation(fine_xyz: np.ndarray, coarse_xyz: np.ndarray, coarse_faces: np.ndarray, samples: int = 400_000,
              coarse_samples: int = 4_000_000) -> float:
    """How far the finer surface lies from the coarser one, at its worst typical: the ``ERROR_PERCENTILE`` of the distances from vertices
    of the finer to points of the coarser (its vertices and random points on its triangles). A surface the coarser level left out
    counts as far."""
    rng = np.random.default_rng(0)
    corners = coarse_xyz[coarse_faces]
    pick = rng.integers(0, len(corners), size=min(3 * len(corners), coarse_samples))
    u, v = rng.random(len(pick)), rng.random(len(pick))
    over = u + v > 1
    u, v = np.where(over, 1 - u, u), np.where(over, 1 - v, v)
    a, b, c = corners[pick, 0], corners[pick, 1], corners[pick, 2]
    if len(coarse_xyz) > coarse_samples:
        coarse_xyz = coarse_xyz[rng.choice(len(coarse_xyz), coarse_samples, replace=False)]
    points = np.concatenate([coarse_xyz, a + (b - a) * u[:, None] + (c - a) * v[:, None]])
    if len(fine_xyz) > samples:
        fine_xyz = fine_xyz[rng.choice(len(fine_xyz), samples, replace=False)]
    return float(np.percentile(cKDTree(points).query(fine_xyz)[0], ERROR_PERCENTILE))


def merged_levels(meshes: list[tuple[np.ndarray, np.ndarray]], origin: np.ndarray, side: float, first: int, error_phys: float = 0.0) -> list[Level]:
    """The levels above a structure's last one, which is ``meshes`` (each instance's coarsest) together.

    Each level has a quarter of the vertices of the one before, shared out among the instances by their surface area: a big one is
    simplified, a small one becomes an ellipsoid, and one whose share is too small to be a surface is left out. The vertex ids are the
    instances' positions in ``meshes``. ``first`` is the position of the first of them in the ladder, which sets the width of its cells
    on the nested grids. The ladder stops at about ``MERGED_COARSEST_VERTICES``, or where a level is no smaller than the one before.
    The error of a level is that of the one before, ``error_phys`` for the first, plus how far the finer surface is from it (see ``deviation``):
    not the length of its edges, which for an ellipsoid standing in for a mitochondrion is far more than it is off by."""
    out: list[Level] = []
    current = {i: (np.asarray(x, dtype=np.float32), np.asarray(f, dtype=np.int64)) for i, (x, f) in enumerate(meshes)}
    total = sum(len(x) for x, _ in current.values())
    while total > MERGED_COARSEST_VERTICES and len(out) < MAX_MERGED_LEVELS and current:
        budget = total * LEVEL_KEEP
        areas = {i: area(x, f) for i, (x, f) in current.items()}
        whole = sum(areas.values()) or 1.0
        # Below twelve vertices to an instance the budget cannot show them all: the biggest are kept.
        affordable = int(budget // MIN_PROXY_VERTICES)
        order = sorted(current, key=lambda i: -areas[i])[:max(affordable, 1)]
        made = {}
        cull = cull_extent(list(current.values()), CULL_EXTENT_FACTOR * error_phys)
        for i in order:
            share = max(budget * areas[i] / whole, MIN_PROXY_VERTICES if affordable >= len(current) else 0)
            result = _reduced(*current[i], int(share), cull, error_phys)
            # An instance already at or under its share stays as it is: only one too small for a stand-in is left out.
            if result is not None:
                made[i] = (np.asarray(result[0], dtype=np.float32), np.asarray(result[1], dtype=np.int64))
        smaller = sum(len(x) for x, _ in made.values())
        if not made or smaller >= total * MAX_LEVEL_SIZE or smaller < total * MIN_LEVEL_SIZE:
            break
        fine = np.concatenate([x for x, _ in current.values()])
        current, total = made, smaller
        ids = np.concatenate([np.full(len(x), i, dtype=np.uint32) for i, (x, _) in current.items()])
        starts = np.cumsum([0] + [len(x) for x, _ in current.values()])[:-1]
        xyz = np.concatenate([x for x, _ in current.values()])
        faces = np.concatenate([f + start for (_, f), start in zip(current.values(), starts, strict=True)])
        error_phys += deviation(fine, xyz, faces)
        out.append(_fragments(xyz, faces, origin, side * 2 ** (first + len(out)), ids, error_phys))
        out[-1].merged = True
    return out


# The simplifier is pushed harder for the coarse levels of a mask (they are looked at from far away), and a fold is allowed more.
# A thin sheet (ER) still stops at its area; a surface of separate blobs or a sphere goes on to about MERGED_COARSEST_VERTICES.
COARSE_AGGRESSION = 7
COARSE_MAX_FOLDED = 0.05
# The mesh a mask keeps becomes a level of its own if it has at most this share of the vertices of the level below.
STORED_AS_LEVEL = 0.7


def simplified_levels(xyz: np.ndarray, faces: np.ndarray, origin: np.ndarray, side: float, first: int, error_phys: float,
                      below_xyz: np.ndarray, below_vertices: int) -> list[Level]:
    """The levels above a single mesh's last (a whole-structure mask, say): ``xyz``/``faces`` is the surface it keeps, which is on
    the ladder of the volume's grids and may be much smaller than its last level, ``below_xyz`` (a sample of) the vertices of that level
    and ``below_vertices`` their number.

    The kept surface is a level of its own if it is much smaller than the one below; then it is simplified in steps of a quarter of
    its vertices while that keeps the surface (its area, its pieces, no more than ``COARSE_MAX_FOLDED`` of its edges folded) down to
    about ``MERGED_COARSEST_VERTICES``. ``first`` is the position of the first in the ladder and ``error_phys`` the error of the level below;
    each level has the error of the one before plus how far the finer is from it."""
    out: list[Level] = []
    current = (np.asarray(xyz, dtype=np.float32), np.asarray(faces, dtype=np.int64))
    state: dict[str, Any] = {"error": error_phys, "previous": np.asarray(below_xyz, dtype=np.float32)}

    def add(mesh_xyz: np.ndarray, mesh_faces: np.ndarray) -> None:
        state["error"] += deviation(state["previous"], mesh_xyz, mesh_faces)
        out.append(_fragments(mesh_xyz, mesh_faces, origin, side * 2 ** (first + len(out)), np.zeros(len(mesh_xyz), dtype=np.uint32), state["error"]))
        out[-1].merged = True
        state["previous"] = mesh_xyz

    if len(current[0]) <= STORED_AS_LEVEL * below_vertices:
        add(*current)
    while len(current[0]) > MERGED_COARSEST_VERTICES and len(out) < MAX_MERGED_LEVELS:
        # The pieces too small to be seen at the next level are left out first (see CULL_EXTENT_FACTOR and CULL_AREA_SHARE); the rest is held to
        # the surface that is left.
        culled = cull_pieces(*current, cull_extent([current], CULL_EXTENT_FACTOR * state["error"]))
        if culled is None:
            break
        smaller_xyz, smaller_faces = _simplified(*culled, int(LEVEL_KEEP * len(current[0])), COARSE_AGGRESSION)
        smaller_faces = np.asarray(smaller_faces, dtype=np.int64)
        if len(smaller_faces) == 0 or not MIN_LEVEL_SIZE * len(current[0]) <= len(smaller_xyz) < MAX_LEVEL_SIZE * len(current[0]):
            break
        if area(smaller_xyz, smaller_faces) < MIN_AREA_KEPT * area(*culled):
            break
        if not _within(*culled, smaller_xyz, smaller_faces, SHAPE_SLACK * state["error"]):
            break
        if len(smaller_faces) >= MIN_FACES_FOR_FOLD_GATE and _folded(smaller_xyz, smaller_faces) > COARSE_MAX_FOLDED:
            break
        if pieces(smaller_xyz, smaller_faces) > MAX_PIECES_GROWTH * pieces(*culled) + PIECES_SLACK:
            break
        current = (smaller_xyz, smaller_faces)
        add(*current)
    return out


def cut_levels(instances: list[list[tuple[np.ndarray, np.ndarray]]], fragment_vertices: int = FRAGMENT_VERTICES,
               error_share: float | None = LEVEL_ERROR_SHARE) -> list[Level]:
    """The levels of a structure as fragments.

    ``instances`` holds the ``level_meshes`` of each instance; a level is all of them together.
    An instance with no coarser mesh keeps its coarsest. Each vertex has its instance's position in the list.
    The ladder ends before the first level whose error is over ``error_share`` of the extent, but keeps two. ``None`` cuts all.
    The grids are nested: a coarse fragment is the union of at most eight finer ones.
    Where there are several instances and their last level is still big (many small ones), ``merged_levels`` go on above it.
    """
    levels, origin, side, extent = [], None, 0.0, 0.0
    last, previous, running = None, None, 0.0
    for k in range(max(len(ladder) for ladder in instances)):
        meshes = [ladder[min(k, len(ladder) - 1)] for ladder in instances]
        counts = np.array([len(m[0]) for m in meshes])
        xyz = np.concatenate([m[0] for m in meshes]).astype(np.float32)
        faces = np.concatenate([m[1].astype(np.int64) + start for m, start in zip(meshes, np.cumsum(counts) - counts, strict=True)])
        # The error of the first level is its own edge length (about a voxel); each coarser one adds how far the finer is from it.
        error = _edge_error(xyz, faces) if previous is None else running + deviation(previous, xyz, faces)
        running, previous = error, xyz
        if origin is None:
            origin, side = _grid(xyz, faces, fragment_vertices)
            extent = float((xyz.max(axis=0) - xyz.min(axis=0)).max())
        elif error_share is not None and k >= 2 and error > error_share * extent:
            break
        ids = np.repeat(np.arange(len(meshes), dtype=np.uint32), counts)
        levels.append(_fragments(xyz, faces, origin, side * 2 ** k, ids, error))
        last = meshes
    if len(instances) > 1 and last is not None and origin is not None:
        levels += merged_levels(last, origin, side, len(levels), levels[-1].error_phys)
    return levels


def ladder_problems(sizes: list[int], errors: list[float]) -> list[str]:
    """What is wrong with a ladder, finest level first: ``sizes`` are the vertices of each level and ``errors`` its errors (µm).

    A level may be as big as the one before (the instances' own ladders end at different levels) but not more than ``SEAM_SLACK`` times, a level has at least
    ``MIN_LEVEL_SIZE`` of the one before, and the error does not fall towards the coarser levels."""
    found = []
    for k in range(1, len(sizes)):
        # A fragment repeats the vertices on its seams, so a level that is no smaller than the one before can count a little more.
        if sizes[k] > SEAM_SLACK * sizes[k - 1]:
            found.append(f"level {k} has {sizes[k]} vertices, more than the {sizes[k - 1]} of the finer level")
        if sizes[k] < MIN_LEVEL_SIZE * sizes[k - 1]:
            found.append(f"level {k} has {sizes[k]} vertices, under {MIN_LEVEL_SIZE:.0%} of the {sizes[k - 1]} of the finer level")
        if errors[k] < errors[k - 1]:
            found.append(f"level {k} has an error of {errors[k]:.3g}, under the {errors[k - 1]:.3g} of the finer level")
    return found
