"""Levels of detail of a big mesh, each cut into spatial fragments (the tiles of a tileset, see tileset.py).

Level 0 is the mesh as meshed. Each further level has about a quarter of the vertices of the one before.
A level is cut on a regular grid; each triangle goes to the cell holding its centroid.
The grids are nested (one origin, a cell twice as wide per level), so the fragments form a tree.
Fragments of different levels do not meet exactly; there are cracks between them.
"""
from __future__ import annotations

import threading
from dataclasses import dataclass, field

import fast_simplification
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from organella.model.geometry import workers
from organella.model.geometry.tileset import glb

# A mesh with fewer vertices than this is not worth fragmenting: one payload in the geometry file is as cheap.
MIN_VERTICES = 6_000
# Vertices a fragment aims at, and where the levels stop. A fragment of 8-16k vertices is a few tens of kB deflated.
FRAGMENT_VERTICES = 12_000
COARSEST_VERTICES = 2_000
# Stored surface of a whole-structure mask: the finest level with at most this many vertices. Drawn until the fragments load.
# An instance keeps its coarsest level.
MASK_STORED_VERTICES = 200_000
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
# Decimation in two threads at once returned wrong surfaces for some meshes.
_DECIMATION_LOCK = threading.Lock()


@dataclass
class Fragment:
    cell: tuple[int, int, int]
    tile: bytes               # the glb
    vertices: int
    triangles: int


@dataclass
class Level:
    error_um: float
    origin: tuple[float, float, float]
    cell_um: tuple[float, float, float]
    fragments: list[Fragment] = field(default_factory=list)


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
    """Whether the coarser mesh keeps the surface: most of its area, and no more pieces than before."""
    if len(smaller_faces) == 0:
        return False
    if area(smaller_xyz, smaller_faces) < MIN_AREA_KEPT * area(xyz, faces):
        return False
    if len(smaller_faces) >= MIN_FACES_FOR_FOLD_GATE and _folded(smaller_xyz, smaller_faces) > MAX_FOLDED:
        return False
    return pieces(smaller_xyz, smaller_faces) <= MAX_PIECES_GROWTH * pieces(xyz, faces) + 5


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
               error_um: float | None = None) -> Level:
    """One level cut on the grid at ``origin``. ``ids`` is the instance of each vertex."""
    centroids = xyz[faces].astype(np.float64).mean(axis=1)
    cells = np.clip(np.floor((centroids - origin) / side), 0, 2 ** 20 - 1).astype(np.int64)
    keys = (cells[:, 0] << 40) | (cells[:, 1] << 20) | cells[:, 2]
    order = np.argsort(keys, kind="stable")
    keys, faces, cells = keys[order], faces[order], cells[order]
    starts = np.flatnonzero(np.r_[True, keys[1:] != keys[:-1]])
    stops = np.r_[starts[1:], len(keys)]
    level = Level(error_um=_edge_error(xyz, faces) if error_um is None else error_um, origin=tuple(float(v) for v in origin), cell_um=(side, side, side))
    for start, stop in zip(starts, stops):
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
        if area(next_xyz, np.asarray(next_faces, dtype=np.int64)) < MIN_COARSE_AREA * finest_area and len(xyz) <= MASK_STORED_VERTICES:
            break
        if len(next_faces) >= MIN_FACES_FOR_FOLD_GATE and _folded(np.asarray(next_xyz, dtype=np.float32), next_faces) > MAX_FOLDED:
            continue
        xyz, faces = np.asarray(next_xyz, dtype=np.float32), np.asarray(next_faces, dtype=np.int64)
        levels.append((xyz, faces))
        stored = stored or ((xyz, faces) if len(xyz) <= stored_vertices else None)
    # With meshes from the volume the ladder is theirs; decimating the last one would add folds.
    while not coarser and len(xyz) > coarsest_vertices and len(levels) < MAX_LEVELS and len(faces) > 100:
        smaller_xyz, smaller_faces = decimated(xyz, faces, 1.0 - LEVEL_KEEP, agg=DECIMATION_AGGRESSION)
        if len(smaller_xyz) >= len(xyz) * _level_size_limit(len(xyz)) or not _still_the_same_surface(xyz, faces, smaller_xyz, smaller_faces):
            break      # the simplifier stalls or wrecks the surface: this is the coarsest level
        xyz, faces = smaller_xyz, smaller_faces.astype(np.int64)
        levels.append((xyz, faces))
        stored = stored or ((xyz, faces) if len(xyz) <= stored_vertices else None)
    return levels, stored or (xyz, faces)


def cut_levels(instances: list[list[tuple[np.ndarray, np.ndarray]]], fragment_vertices: int = FRAGMENT_VERTICES,
               error_share: float | None = LEVEL_ERROR_SHARE) -> list[Level]:
    """The levels of a structure as fragments.

    ``instances`` holds the ``level_meshes`` of each instance; a level is all of them together.
    An instance with no coarser mesh keeps its coarsest. Each vertex has its instance's position in the list.
    The ladder ends before the first level whose error is over ``error_share`` of the extent, but keeps two. ``None`` cuts all.
    The grids are nested: a coarse fragment is the union of at most eight finer ones.
    """
    levels, origin, side, extent = [], None, 0.0, 0.0
    for k in range(max(len(ladder) for ladder in instances)):
        meshes = [ladder[min(k, len(ladder) - 1)] for ladder in instances]
        counts = np.array([len(m[0]) for m in meshes])
        xyz = np.concatenate([m[0] for m in meshes]).astype(np.float32)
        faces = np.concatenate([m[1].astype(np.int64) + start for m, start in zip(meshes, np.cumsum(counts) - counts)])
        error = _edge_error(xyz, faces)
        if origin is None:
            origin, side = _grid(xyz, faces, fragment_vertices)
            extent = float((xyz.max(axis=0) - xyz.min(axis=0)).max())
        elif error_share is not None and k >= 2 and error > error_share * extent:
            break
        ids = np.repeat(np.arange(len(meshes), dtype=np.uint32), counts)
        levels.append(_fragments(xyz, faces, origin, side * 2 ** k, ids, error))
    return levels
