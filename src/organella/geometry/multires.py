"""A big mesh as several levels of detail, each cut into spatial fragments (the tiles of a 3D Tiles tileset, see tileset.py).

Level 0 is the mesh as meshed. Every further level is the one before it, decimated to about a quarter of the vertices,
down to a few thousand. A level is cut on a regular grid, and each triangle goes to the cell holding its centroid.
So a fragment is a small mesh of its own, and the fragments of one level together are the whole surface.
The grids are nested (one origin, a cell twice as wide per level), which makes the fragments a tree.
Neighbouring fragments of different levels do not meet exactly. These cracks are the price of loading only what is close.

A structure is one tileset. It lives in ``tiles/<structure>.3tz`` under the object's folder, a 3D Tiles archive holding a
``tileset.json`` and a glb per fragment. The fragments of a level cover every big instance of the structure, and each vertex
carries the id of its instance (EXT_mesh_features). So a viewer draws a whole structure from one set of tiles, and colours,
hides or moves instances by id. A whole-structure mask is a tileset of its own.
The geometry file's ``multires`` column holds, per instance, the tileset's path, the instance's id and its bounding sphere.
"""
from __future__ import annotations

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import fast_simplification
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from organella.geometry import archive, workers
from organella.geometry.payloads import decode_quantised, payload_counts, quantised_payload
from organella.geometry.tileset import glb, write_tileset

DIRNAME = "tiles"
# Where a row carries the coarser meshes the writer made from the distance field, until its levels are built.
COARSER = "_coarser"

# A mesh with fewer vertices than this is not worth fragmenting: one payload in the geometry file is as cheap.
MIN_VERTICES = 6_000
# What a fragment aims at, and where the levels stop. Fragments with 8-16k vertices are a few tens of kB deflated.
FRAGMENT_VERTICES = 12_000
COARSEST_VERTICES = 2_000
# A whole-structure mask is one mesh for the whole cell. Its stored surface is what is drawn before any fragment arrives.
# That surface is the finest level with at most this many vertices. A few thousand vertices is a handful of triangles
# across the cell. An instance keeps its coarsest level instead.
MASK_STORED_VERTICES = 200_000
# A level is cut only if its error is at most this share of the structure's extent. A coarser level would be drawn only
# while the whole structure is under about 150 px across (a 1.5 px error target over a hundredth). At that size the surface
# kept in the geometry file does as well, and tiles would be the most expensive way to show almost nothing.
# The two finest levels are always cut, so there is always a choice.
LEVEL_ERROR_SHARE = 0.01
# Each level keeps about this share of the vertices of the one before.
LEVEL_KEEP = 0.25
MAX_LEVELS = 8
# How much of the way to the next level's edge length counts as "the error" of a level: the 95th percentile of its edge
# lengths, because a few long slivers say nothing about how coarse the surface looks.
ERROR_PERCENTILE = 95
# A level is kept only if it still looks like the one before it: it keeps this share of its surface area, and it is not in
# more pieces. Simplifying a thin double-sided sheet (an ER network) past the point where its two sides meet loses both.
MIN_AREA_KEPT = 0.85
MAX_PIECES_GROWTH = 1.1
# A level is worth having only if it is clearly smaller than the one before: a simplifier that stalls leaves 24k, 18k, 16k
# vertices of nearly the same mesh, which are three levels to fetch and none to choose between.
MAX_LEVEL_SIZE = 0.6
# A level sampled from the volume must keep this share of the finest level's surface area: a sheet thinner than the grid step
# loses most of it, and the ladder ends there.
MIN_COARSE_AREA = 0.3
# And a level is not kept if more than this share of its edges are folded over (see _folded): the finest levels have next to none.
MAX_FOLDED = 0.01
# Under this many faces the share of folded edges is a handful of edges and says nothing, so the gate leaves such a level alone.
MIN_FACES_FOR_FOLD_GATE = 1000
# How hard fast_simplification may collapse an edge (0 to 10; its own default is 7). On thin convoluted networks, ER
# sheets one to three voxels thick, 7 cracked the sheets into shards at the 80% reduction every mesh gets.
DECIMATION_AGGRESSION = 3
# Mesh decimation is not safe to run in two threads at once: some meshes came back as the wrong surface. It is the last and
# cheapest stage of a mesh, so the rest still runs in parallel.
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
    """The share of edges (those with two faces) where the surface turns back on itself by more than 140 degrees.

    A smooth surface has none. A mesh wrecked by collapsing or merging vertices has a great many."""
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
    """The largest share of the vertices the next level may still have. A small mesh is allowed 0.9, because it may stop short of
    a quarter without that meaning anything."""
    return MAX_LEVEL_SIZE if vertices >= 2 * MIN_FACES_FOR_FOLD_GATE else 0.9


def _grid(xyz: np.ndarray, faces: np.ndarray, fragment_vertices: int) -> tuple[np.ndarray, float]:
    """Where the grid starts, and the side of a cell on the finest level.

    The side is chosen so that a cell the surface passes through holds about ``fragment_vertices`` of the mesh's vertices.
    Such a cell is taken to hold 1.5 side² of surface."""
    low, high = xyz.min(axis=0).astype(np.float64), xyz.max(axis=0).astype(np.float64)
    side = float(np.sqrt(fragment_vertices * max(area(xyz, faces), 1e-12) / (1.5 * len(xyz))))
    return low, max(side, float((high - low).max()) / 256.0)     # never a grid of millions of cells for a thin, long mesh


def _fragments(xyz: np.ndarray, faces: np.ndarray, origin: np.ndarray, side: float, ids: np.ndarray | None = None,
               error_um: float | None = None) -> Level:
    """One level cut on the grid that starts at ``origin``; each triangle goes to the cell holding its centroid. ``ids`` is the instance of each vertex."""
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
    """The mesh at each level of detail, finest first, and the mesh the geometry file keeps as the instance's surface.

    The kept surface is the finest level with at most ``stored_vertices`` vertices. If none is that small, it is the coarsest
    level. With 0 it is always the coarsest.

    A level has about a quarter of the vertices of the one before. ``coarser`` are meshes of the same surface made from the
    volume (the distance field sampled on wider grids), finest first. They are the levels after the first, as far as they go.
    A sheet or a tube survives being sampled coarsely, where it does not survive collapsing its edges.
    Once they run out, or when there are none, the last level is decimated further.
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
        # A field sampled too coarsely for the structure gives a blob with a fraction of its surface.
        # An example is an ER network at a step wider than the gaps between its sheets.
        # That grid and every wider one are not levels of this surface.
        # The exception is while the last level is still too big to start from. A whole cell's ER has to get small somehow,
        # and a coarse blob of it is better than a root of millions of vertices.
        if area(next_xyz, np.asarray(next_faces, dtype=np.int64)) < MIN_COARSE_AREA * finest_area and len(xyz) <= MASK_STORED_VERTICES:
            break
        if len(next_faces) >= MIN_FACES_FOR_FOLD_GATE and _folded(np.asarray(next_xyz, dtype=np.float32), next_faces) > MAX_FOLDED:
            continue
        xyz, faces = np.asarray(next_xyz, dtype=np.float32), np.asarray(next_faces, dtype=np.int64)
        levels.append((xyz, faces))
        stored = stored or ((xyz, faces) if len(xyz) <= stored_vertices else None)
    # With meshes from the volume the ladder is theirs: they run to the widest grid that still holds the surface, and
    # simplifying the last of them would only add the folds that sampling does not have.
    while not coarser and len(xyz) > coarsest_vertices and len(levels) < MAX_LEVELS and len(faces) > 100:
        smaller_xyz, smaller_faces = decimated(xyz, faces, 1.0 - LEVEL_KEEP, agg=DECIMATION_AGGRESSION)
        if len(smaller_xyz) >= len(xyz) * _level_size_limit(len(xyz)) or not _still_the_same_surface(xyz, faces, smaller_xyz, smaller_faces):
            break      # simplifying stalls, or wrecks the surface (folds, lost area, pieces): this is the coarsest level it can have
        xyz, faces = smaller_xyz, smaller_faces.astype(np.int64)
        levels.append((xyz, faces))
        stored = stored or ((xyz, faces) if len(xyz) <= stored_vertices else None)
    return levels, stored or (xyz, faces)


def cut_levels(instances: list[list[tuple[np.ndarray, np.ndarray]]], fragment_vertices: int = FRAGMENT_VERTICES,
               error_share: float | None = LEVEL_ERROR_SHARE) -> list[Level]:
    """The levels of a structure as fragments.

    ``instances`` holds the ``level_meshes`` of each instance. A level is all of the instances together.
    An instance with no coarser mesh than it has keeps its coarsest one.
    Every vertex carries the position of its instance in the list, so a viewer can tell the instances apart inside one tile.

    The ladder ends before the first level whose error is more than ``error_share`` of the structure's extent,
    but never before the two finest levels. ``None`` cuts every level.

    The grids are nested: one origin, a cell twice the side of the level below it, so a coarse fragment is the union
    of at most eight finer ones and the viewer can swap one for the others anywhere on the surface without a gap or an
    overlap. A level has a quarter of the vertices of the one before and a cell of four times the area, so fragments stay
    about the same size all the way up.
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


def coarsest_payload(xyz: np.ndarray, faces: np.ndarray) -> bytes:
    """The surface the geometry file keeps for a multires instance: the coarsest level, whole and not deflated."""
    return quantised_payload(np.asarray(xyz, dtype=np.float32), np.asarray(faces, dtype=np.uint32))


def _is_big(row: dict, min_vertices: int) -> bool:
    payload = row.get("surface")
    if row.get("surface_kind") != "mesh" or not payload:
        return False
    vertices, _ = payload_counts(payload)
    return vertices is not None and vertices >= min_vertices


def is_mask(row: dict) -> bool:
    return row.get("entity_kind") == "mask"


def _tile_name(row: dict) -> str:
    """The folder of a structure's tiles: its name, and ``_mask`` for the whole-structure mask, which is a mesh of its own beside the instances."""
    return f"{row['entity_name']}{'_mask' if is_mask(row) else ''}".replace("/", "_")


def sphere(xyz: np.ndarray) -> dict:
    """Centre and radius (µm) of the sphere around a mesh's bounding box."""
    low, high = xyz.min(axis=0).astype(np.float64), xyz.max(axis=0).astype(np.float64)
    return {"centre": ((low + high) / 2).tolist(), "radius": float(np.linalg.norm(high - low) / 2)}


def store_levels(rows: list[dict], spheres: list[dict], folder: Path, levels: list[Level]) -> None:
    """Write the tileset that holds ``rows`` under ``folder``, and point each row's ``multires`` at it.

    ``rows`` are the instances of one structure, in the order the levels were cut. A row's ``multires`` cell holds the tileset,
    the row's id (the feature id its vertices carry in the tiles), and how many ids there are. It also holds the row's own
    bounding sphere as ``centre`` and ``radius``, and the tileset's as ``tileset_centre`` and ``tileset_radius``."""
    name = f"{DIRNAME}/{_tile_name(rows[0])}{archive.EXTENSION}"
    whole = write_tileset(folder / name, levels)
    for position, (row, sphere) in enumerate(zip(rows, spheres)):
        row["multires"] = json.dumps({"tileset": name, "id": position, "count": len(rows), **sphere,
                                      "tileset_centre": whole["centre"], "tileset_radius": whole["radius"]}, separators=(",", ":")).encode()


def give_levels(rows: list[dict], folder: Path, min_vertices: int = MIN_VERTICES, fragment_vertices: int = FRAGMENT_VERTICES,
                coarsest_vertices: int = COARSEST_VERTICES, mask_vertices: int = MASK_STORED_VERTICES) -> int:
    """Give every big mesh row levels of detail.

    The big instances of a structure share one tileset in ``folder/tiles/<name>.3tz``. A structure's whole-cell mask has a
    tileset of its own. The tileset's path goes to the row's ``multires`` and its coarsest level to ``surface``.
    Returns how many rows got them.

    ``min_vertices`` of 0 turns it off. Rows are changed in place.
    """
    done = 0
    if min_vertices > 0:
        groups: dict[tuple[str, bool], list[dict]] = {}
        for row in rows:
            if _is_big(row, min_vertices):
                groups.setdefault((row["entity_name"], is_mask(row)), []).append(row)
        # Several meshes at a time: each one's decimation runs in a worker process, so the threads only wait on them.
        # A window of them, not all, so decoded meshes are not all alive together (only their levels are, until the structure is cut).
        width = max(1, workers.pool_size())
        with ThreadPoolExecutor(width) as threads:
            for members in groups.values():
                made = []
                for start in range(0, len(members), 2 * width):
                    window = members[start:start + 2 * width]
                    stored_limit = mask_vertices if is_mask(window[0]) else 0
                    made += zip(window, threads.map(lambda row: level_meshes(*decode_quantised(row["surface"]), coarsest_vertices,
                                                                             row.pop(COARSER, None), stored_limit), window))
                # A mesh that decimation gave nothing coarser has nothing to choose between: it stays one payload in the geometry file.
                kept = [(row, ladder, stored) for row, (ladder, stored) in made if len(ladder) >= 2]
                if not kept:
                    continue
                levels = cut_levels([ladder for _, ladder, _ in kept], fragment_vertices)
                store_levels([row for row, _, _ in kept], [sphere(ladder[0][0]) for _, ladder, _ in kept], folder, levels)
                for row, _, (coarse_xyz, coarse_faces) in kept:
                    row["surface"] = coarsest_payload(coarse_xyz, coarse_faces)
                    done += 1
    for row in rows:
        row.pop(COARSER, None)     # the meshes of rows that were not big enough, or when levels are off, are not kept
    return done
