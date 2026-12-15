"""The tilesets of a structure's big meshes, built from their levels (see levels.py).

A structure is one tileset, in ``tiles/<structure>.3tz`` under the object's folder: a 3D Tiles archive with a
``tileset.json`` and a glb per fragment. Each vertex has the id of its instance (EXT_mesh_features).
A whole-structure mask is a tileset of its own.
The geometry file's ``multires`` column holds, per instance, the tileset's path, the instance's id and its bounding sphere.
"""
from __future__ import annotations

import itertools
import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from organella.geometry import archive
from organella.geometry import workers
from organella.geometry.levels import (area, COARSEST_VERTICES, deviation, FRAGMENT_VERTICES, ladder_problems, MASK_STORED_VERTICES, MASK_THINNED_VERTICES,
                                             MIN_COARSE_AREA, MIN_VERTICES, STAND_IN_MAX_EXTENT, Fragment, Level, cut_levels, level_meshes, merged_levels, simplified_levels)
from organella.geometry.payloads import decode_quantised, payload_counts, quantised_payload
from organella.geometry.tileset import TILE_MARGIN, level_vertices, read_glb, tileset, write_tileset

DIRNAME = "tiles"
# Row key for the coarser meshes made from the distance field, until the levels are built.
COARSER = "_coarser"
# Row key set on a mask that was drawn by chunks: its tileset is written, so it is not given levels from its surface.
CHUNKED = "_chunked"

def coarsest_payload(xyz: np.ndarray, faces: np.ndarray) -> bytes:
    """The surface the geometry file keeps for a multires instance: the coarsest level, whole and not deflated."""
    return quantised_payload(np.asarray(xyz, dtype=np.float32), np.asarray(faces, dtype=np.uint32))


def _is_big(row: dict, min_vertices: int) -> bool:
    payload = row.get("surface")
    if row.get("surface_kind") != "mesh" or not payload or row.get(CHUNKED):
        return False
    vertices, _ = payload_counts(payload)
    return vertices is not None and vertices >= min_vertices


def is_mask(row: dict) -> bool:
    return row.get("entity_kind") == "mask"


def _tile_name(row: dict) -> str:
    """The name of a structure's tileset, with ``_mask`` for the whole-structure mask."""
    return f"{row['entity_name']}{'_mask' if is_mask(row) else ''}".replace("/", "_")


def sphere(xyz: np.ndarray) -> dict:
    """Centre and radius (µm) of the sphere around a mesh's bounding box."""
    low, high = xyz.min(axis=0).astype(np.float64), xyz.max(axis=0).astype(np.float64)
    return {"centre": ((low + high) / 2).tolist(), "radius": float(np.linalg.norm(high - low) / 2)}


def store_levels(rows: list[dict], spheres: list[dict], folder: Path, levels: list[Level], suffix: str = "", ids: list[int] | None = None,
                count: int | None = None) -> None:
    """Write the tileset of ``rows`` under ``folder`` and set each row's ``multires``.

    ``rows`` are the instances of one structure, in the order the levels were cut. ``multires`` has the tileset path, the row's
    feature id, the id count, the row's sphere (``centre``, ``radius``) and the tileset's (``tileset_centre``, ``tileset_radius``)."""
    name = f"{DIRNAME}/{_tile_name(rows[0])}{suffix}{archive.EXTENSION}"
    whole = write_tileset(folder / name, levels)
    for position, (row, sphere) in zip(ids if ids is not None else range(len(rows)), zip(rows, spheres, strict=True), strict=True):
        row["multires"] = json.dumps({"tileset": name, "id": position, "count": count or len(rows), **sphere,
                                      "tileset_centre": whole["centre"], "tileset_radius": whole["radius"]}, separators=(",", ":")).encode()


def give_levels(rows: list[dict], folder: Path, min_vertices: int = MIN_VERTICES, fragment_vertices: int = FRAGMENT_VERTICES,
                coarsest_vertices: int = COARSEST_VERTICES) -> int:
    """Give every big mesh row levels of detail; return how many rows got them.

    The big instances of a structure share one tileset; its mask has its own. Rows are changed in place:
    ``multires`` gets the tileset path and ``surface`` the coarsest level. ``min_vertices`` of 0 turns it off.
    """
    done = 0
    if min_vertices > 0:
        groups: dict[tuple[str, bool], list[dict]] = {}
        for row in rows:
            if _is_big(row, min_vertices):
                groups.setdefault((row["entity_name"], is_mask(row)), []).append(row)
        # Several meshes at a time; each decimation runs in a worker process.
        # A window of meshes at a time, to bound memory.
        width = max(1, workers.pool_size())
        with ThreadPoolExecutor(width) as threads:
            for members in groups.values():
                made: list[tuple[dict, tuple]] = []
                for start in range(0, len(members), 2 * width):
                    window = members[start:start + 2 * width]
                    stored_limit = MASK_STORED_VERTICES if is_mask(window[0]) else 0
                    made += zip(window, threads.map(lambda row: level_meshes(*decode_quantised(row["surface"]), coarsest_vertices,
                                                                             row.pop(COARSER, None), stored_limit), window), strict=True)
                # A mesh with no coarser level stays one payload in the geometry file.
                kept = [(row, ladder, stored) for row, (ladder, stored) in made if len(ladder) >= 2]
                if not kept:
                    continue
                levels = cut_levels([ladder for _, ladder, _ in kept], fragment_vertices)
                if len(kept) == 1:         # a mask, or one instance alone: its levels end where the volume's grids do, which can be big
                    below = kept[0][1][min(len(levels), len(kept[0][1])) - 1][0]
                    levels += simplified_levels(*kept[0][2], np.array(levels[0].origin), levels[0].cell_edge[0], len(levels), levels[-1].error_phys,
                                                below, len(below))  # type: ignore[call-arg]
                store_levels([row for row, _, _ in kept], [sphere(ladder[0][0]) for _, ladder, _ in kept], folder, levels)
                for row, _, (coarse_xyz, coarse_faces) in kept:
                    row["surface"] = coarsest_payload(coarse_xyz, coarse_faces)
                    done += 1
    for row in rows:
        row.pop(COARSER, None)     # dropped for rows that are not big, or when levels are off
        row.pop(CHUNKED, None)
    return done


_TILE = re.compile(r"^(\d+)_(-?\d+)_(-?\d+)_(-?\d+)\.glb$")


def _read_tree(files: dict[str, bytes], described: dict) -> tuple[dict, dict, dict]:
    """The tiles of a tileset by level: their cells, each level's error, and each tile's box."""
    cells: dict[int, list[tuple[int, ...]]] = {}
    for file in files:
        found = _TILE.match(file)
        if found:
            cells.setdefault(int(found[1]), []).append(tuple(int(v) for v in found.groups()[1:]))
    errors, boxes = {}, {}
    stack = list(described["root"].get("children", []))
    while stack:
        node = stack.pop()
        found = _TILE.match(node["content"]["uri"])
        if found is None:
            raise ValueError(f"the tileset names a tile {node['content']['uri']!r}, which is not level_x_y_z.glb")
        errors[int(found[1])] = node["geometricError"]
        boxes[(int(found[1]), tuple(int(v) for v in found.groups()[1:]))] = node["boundingVolume"]["box"]
        stack += node.get("children", [])
    return cells, errors, boxes


def _old_levels(cells: dict, errors: dict, boxes: dict, top: int) -> tuple[list[Level], np.ndarray, float]:
    """The levels a tileset has, as empty ``Level`` objects, and the grid they are on: its origin and the cell width at level 0.

    A tile's box is its cell widened by 1%, so the origin and the width follow from one tile of the top level."""
    cell = cells[top][0]
    box = boxes[(top, cell)]
    width = 2 * box[3] / TILE_MARGIN
    origin = np.array([box[0], box[1], box[2]]) - box[3] / TILE_MARGIN - np.array(cell) * width
    side = width / 2 ** top
    old = [Level(error_phys=errors[l], origin=tuple(origin), cell_edge=(side * 2 ** l,) * 3,
                 fragments=[Fragment(c, b"", 0, 0) for c in sorted(cells[l])]) for l in sorted(cells)]
    return old, origin, side


def ladder_of(files: dict[str, bytes], described: dict) -> tuple[list[int], list[float]]:
    """The vertices and the error of each level of a tileset, finest first (see ``levels.ladder_problems``)."""
    cells, errors, _ = _read_tree(files, described)
    levels = sorted(cells)
    return ([sum(len(read_glb(files[f"{level}_{'_'.join(map(str, cell))}.glb"])[0]) for cell in cells[level]) for level in levels],
            [errors[level] for level in levels])


def stand_in_problems(files: dict[str, bytes], described: dict) -> list[str]:
    """The merged levels of a tileset that draw an instance as an ellipsoid (an icosphere or icosahedron, see below) longer than
    ``STAND_IN_MAX_EXTENT`` times the level's error: a long piece drawn as an egg."""
    cells, errors, _ = _read_tree(files, described)
    merged = described["asset"].get("extras", {}).get("merged_levels") or 0
    found = []
    for level in sorted(cells)[len(cells) - merged:]:
        read = [read_glb(files[f"{level}_{'_'.join(map(str, cell))}.glb"]) for cell in cells[level]]
        xyz = np.concatenate([x for x, _ in read])
        key: dict[tuple, int] = {}
        into = np.array([key.setdefault(tuple(v), len(key)) for v in np.round(xyz * 2000).astype(np.int64)])
        position = np.zeros((len(key), 3))
        position[into] = xyz
        starts = np.cumsum([0] + [len(x) for x, _ in read])[:-1]
        faces = np.concatenate([f + start for (_, f), start in zip(read, starts, strict=True)])
        welded = into[faces]
        welded = welded[(welded[:, 0] != welded[:, 1]) & (welded[:, 1] != welded[:, 2]) & (welded[:, 0] != welded[:, 2])]
        graph = coo_matrix((np.ones(len(welded) * 3), (np.r_[welded[:, 0], welded[:, 1], welded[:, 2]], np.r_[welded[:, 1], welded[:, 2], welded[:, 0]])),
                           shape=(len(key), len(key)))
        count, label = connected_components(graph, directed=False)
        size = np.bincount(label, minlength=count)
        low, high = np.full((count, 3), np.inf), np.full((count, 3), -np.inf)
        np.minimum.at(low, label, position)
        np.maximum.at(high, label, position)
        extent = np.linalg.norm(high - low, axis=1)
        # An icosahedron has every vertex on five triangles; an icosphere twelve on five and thirty on six: what ``proxy`` makes, and a real piece
        # of the same size does not have.
        incident = np.bincount(welded.ravel(), minlength=len(key))
        long = np.zeros(count, dtype=bool)
        for piece in np.flatnonzero(np.isin(size, (12, 42)) & (extent > STAND_IN_MAX_EXTENT * errors[level])):
            around = incident[label == piece]
            long[piece] = bool(np.all(around == 5) if size[piece] == 12 else (np.sum(around == 5) == 12 and np.sum(around == 6) == 30))
        if long.any():
            found.append(f"level {level} draws {int(long.sum())} instance(s) as ellipsoids longer than {STAND_IN_MAX_EXTENT:g} times its error "
                         f"of {errors[level]:.3g} (the longest {extent[long].max():.3g})")
    return found


def tileset_problems(path: Path) -> list[str]:
    """What is wrong with the levels of the tileset at ``path``: an empty list when the ladder is as ``levels.ladder_problems`` wants it and no
    merged level draws a long piece as an ellipsoid (see ``stand_in_problems``)."""
    files = archive.read_3tz(path)
    described = json.loads(files["tileset.json"])
    return ladder_problems(*ladder_of(files, described)) + stand_in_problems(files, described)


def thin_level(files: dict[str, bytes]) -> int | None:
    """The first level of a mask's tileset that keeps under ``MIN_COARSE_AREA`` of the finest level's surface, which the writer no longer stores
    for a mask of up to ``MASK_THINNED_VERTICES`` vertices (a field sampled too coarsely); None if there is none."""
    by_level: dict[int, list[bytes]] = {}
    for name, data in files.items():
        found = _TILE.match(name)
        if found:
            by_level.setdefault(int(found[1]), []).append(data)
    if len(by_level) < 2:
        return None
    surface = {}
    for level in sorted(by_level):
        meshes = [read_glb(data) for data in by_level[level]]
        surface[level] = (sum(len(x) for x, _ in meshes), sum(area(x, f) for x, f in meshes))
    finest = min(surface)
    if surface[finest][0] > MASK_THINNED_VERTICES:
        return None
    return next((level for level in sorted(surface) if level > finest and surface[level][1] < MIN_COARSE_AREA * surface[finest][1]), None)


def add_merged_levels(folder: Path, remake: bool = False) -> int:
    """Give the tilesets of one object's folder the merged levels above their last (see ``levels.merged_levels``); return how many were changed.

    Built from what the folder already holds: each instance's coarsest mesh, which is the ``surface`` its geometry file keeps, and the
    grid of the tileset's own tiles. The tiles that are there stay as they are; levels are added above them and the tileset is written
    again. A tileset whose merged levels are as they should be (see ``levels.ladder_problems``) is left alone; where they are not, they are
    dropped and made again, and the levels below them, the meshes themselves and the geometry file are not touched.
    A tileset of one mesh (a mask) gets levels made by simplifying its stored surface; a level of it that keeps too little of the surface (see
    ``thin_level``) is dropped with every level above it, and the mask ends at the levels below it. With ``remake`` every tileset has its merged levels made
    again, as they are now made, whether they were right or not."""
    table = pq.read_table(folder / "geometry.parquet", columns=["multires", "surface"]).to_pylist()
    groups: dict[str, dict[int, bytes]] = {}
    for row in table:
        if row["multires"] and row["surface"]:
            info = json.loads(row["multires"])
            groups.setdefault(info["tileset"], {})[info["id"]] = row["surface"]
    done = 0
    for name, surfaces in groups.items():
        path = (folder / name).resolve()
        if not path.is_relative_to(folder.resolve()):
            raise ValueError(f"{folder / 'geometry.parquet'} names a tileset outside its folder: {name!r}")
        files = archive.read_3tz(path)
        described = json.loads(files["tileset.json"])
        extras = described["asset"].get("extras", {})
        dropped = 0
        thin = thin_level(files) if len(surfaces) == 1 else None
        if extras.get("merged_levels") is not None or thin is not None:
            dropped = extras.get("merged_levels") or 0
            if thin is None and not remake and (not dropped or not ladder_problems(*ladder_of(files, described))):
                continue
            level_of = {name: int(found[1]) for name in files if (found := _TILE.match(name))}
            first_dropped = thin if thin is not None else max(level_of.values()) - dropped + 1
            for name in [name for name, level in level_of.items() if level >= first_dropped]:
                del files[name]
            dropped = max(level_of.values()) - first_dropped + 1
        cells, errors, boxes = _read_tree(files, described)
        top = max(cells)
        old, origin, side = _old_levels(cells, errors, boxes, top)
        meshes = [decode_quantised(surfaces[i]) for i in sorted(surfaces)]
        if len(meshes) > 1:
            new = merged_levels(meshes, origin, side, top + 1, errors[top])
        elif thin is not None:
            new = []       # the surface the file keeps is the thin level itself: the mask ends at the finest level it has, drawn in full
        else:
            tiles = [read_glb(files[f"{top}_{'_'.join(map(str, cell))}.glb"])[0] for cell in cells[top]]
            below = np.concatenate(tiles)
            new = simplified_levels(*meshes[0], origin, side, top + 1, errors[top], below, len(below))
        if not new and not dropped:
            continue
        names = {(l, f.cell): f"{l}_{'_'.join(map(str, f.cell))}.glb" for l, level in enumerate(old + new) for f in level.fragments}
        for l, level in enumerate(new, start=len(old)):
            for fragment in level.fragments:
                files[names[(l, fragment.cell)]] = fragment.tile
        described = tileset(old + new, names, {**extras, "merged_levels": len(new), "level_vertices": level_vertices(files)})
        files["tileset.json"] = json.dumps(described, separators=(",", ":")).encode()
        archive.write_3tz(path, files)
        done += 1
    return done


# Tiles of a level whose vertices stand for it when its distance from the next level is measured, and the cells round them that are read
# from that next level.
TILES_SAMPLED = 120


def remeasure_errors(folder: Path) -> int:
    """Give the levels of every tileset in one object's folder their measured error (see ``levels.deviation``); return how many changed.

    The first level keeps its error, about a voxel. Each coarser level has that of the one before plus the distance from the finer level's
    vertices (those of ``TILES_SAMPLED`` tiles, at random) to the coarser surface (the tiles round the same cells). The tiles stay as they are
    and the tileset is written again. A tileset that has measured errors already is left alone."""
    done = 0
    rng = np.random.default_rng(0)
    for path in sorted((folder / DIRNAME).glob(f"*{archive.EXTENSION}")):
        files = archive.read_3tz(path)
        described = json.loads(files["tileset.json"])
        if described["asset"].get("extras", {}).get("errors") == "deviation":
            continue
        cells, errors, boxes = _read_tree(files, described)
        top = max(cells)
        if top == 0:
            continue
        old, origin, side = _old_levels(cells, errors, boxes, top)
        measured = {0: errors[0]}
        for level in range(1, top + 1):
            fine = cells[level - 1]
            picked = [fine[i] for i in rng.choice(len(fine), min(TILES_SAMPLED, len(fine)), replace=False)]
            wanted = {tuple(c >> 1 for c in cell) for cell in picked}
            wanted = {tuple(c + d for c, d in zip(cell, shift, strict=True)) for cell in wanted for shift in itertools.product((-1, 0, 1), repeat=3)}
            fine_xyz = np.concatenate([read_glb(files[f"{level - 1}_{'_'.join(map(str, cell))}.glb"])[0] for cell in picked])
            parts = [read_glb(files[f"{level}_{'_'.join(map(str, cell))}.glb"]) for cell in sorted(wanted & set(cells[level]))]
            starts = np.cumsum([0] + [len(x) for x, _ in parts])[:-1]
            xyz = np.concatenate([x for x, _ in parts])
            faces = np.concatenate([f + start for (_, f), start in zip(parts, starts, strict=True)])
            measured[level] = measured[level - 1] + deviation(fine_xyz, xyz, faces)
        for level, error in measured.items():
            old[level].error_phys = error
        names = {(l, f.cell): f"{l}_{'_'.join(map(str, f.cell))}.glb" for l, lv in enumerate(old) for f in lv.fragments}
        extras = {**described["asset"].get("extras", {}), "errors": "deviation", "level_vertices": level_vertices(files)}
        files["tileset.json"] = json.dumps(tileset(old, names, extras), separators=(",", ":")).encode()
        archive.write_3tz(path, files)
        done += 1
    return done


def add_level_counts(folder: Path) -> int:
    """Give every tileset of one object's folder that does not say how many vertices each of its levels has (``level_vertices`` in the asset's
    extras, which a page reads to choose a level without reading the tiles) those counts; return how many were changed. Only tileset.json
    is written again, and the tiles stay as they are."""
    done = 0
    for path in sorted((folder / DIRNAME).glob(f"*{archive.EXTENSION}")):
        files = archive.read_3tz(path)
        described = json.loads(files["tileset.json"])
        extras = described["asset"].setdefault("extras", {})
        counts = level_vertices(files)
        if extras.get("level_vertices") == counts:
            continue
        extras["level_vertices"] = counts
        files["tileset.json"] = json.dumps(described, separators=(",", ":")).encode()
        archive.write_3tz(path, files)
        done += 1
    return done


def improve_pyramids(folder: Path, remake: bool = False) -> tuple[int, int]:
    """``add_merged_levels`` and then ``remeasure_errors`` on one object's folder: how many tilesets got each. A tileset left without the
    vertex count of each level (see ``add_level_counts``) gets those too."""
    changed = add_merged_levels(folder, remake), remeasure_errors(folder)
    add_level_counts(folder)
    return changed
