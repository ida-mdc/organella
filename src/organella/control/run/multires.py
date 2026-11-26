"""The tilesets of a structure's big meshes, built from their levels (see levels.py).

A structure is one tileset, in ``tiles/<structure>.3tz`` under the object's folder: a 3D Tiles archive with a
``tileset.json`` and a glb per fragment. Each vertex has the id of its instance (EXT_mesh_features).
A whole-structure mask is a tileset of its own.
The geometry file's ``multires`` column holds, per instance, the tileset's path, the instance's id and its bounding sphere.
"""
from __future__ import annotations

import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from organella.model.geometry import archive
from organella.model.geometry import workers
from organella.model.geometry.levels import (COARSEST_VERTICES, FRAGMENT_VERTICES, MASK_STORED_VERTICES, MIN_VERTICES, Fragment, Level, cut_levels,
                                             level_meshes, merged_levels)
from organella.model.geometry.payloads import decode_quantised, payload_counts, quantised_payload
from organella.model.geometry.tileset import tileset, write_tileset

DIRNAME = "tiles"
# Row key for the coarser meshes made from the distance field, until the levels are built.
COARSER = "_coarser"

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
    """The name of a structure's tileset, with ``_mask`` for the whole-structure mask."""
    return f"{row['entity_name']}{'_mask' if is_mask(row) else ''}".replace("/", "_")


def sphere(xyz: np.ndarray) -> dict:
    """Centre and radius (µm) of the sphere around a mesh's bounding box."""
    low, high = xyz.min(axis=0).astype(np.float64), xyz.max(axis=0).astype(np.float64)
    return {"centre": ((low + high) / 2).tolist(), "radius": float(np.linalg.norm(high - low) / 2)}


def store_levels(rows: list[dict], spheres: list[dict], folder: Path, levels: list[Level]) -> None:
    """Write the tileset of ``rows`` under ``folder`` and set each row's ``multires``.

    ``rows`` are the instances of one structure, in the order the levels were cut. ``multires`` has the tileset path, the row's
    feature id, the id count, the row's sphere (``centre``, ``radius``) and the tileset's (``tileset_centre``, ``tileset_radius``)."""
    name = f"{DIRNAME}/{_tile_name(rows[0])}{archive.EXTENSION}"
    whole = write_tileset(folder / name, levels)
    for position, (row, sphere) in enumerate(zip(rows, spheres)):
        row["multires"] = json.dumps({"tileset": name, "id": position, "count": len(rows), **sphere,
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
                made = []
                for start in range(0, len(members), 2 * width):
                    window = members[start:start + 2 * width]
                    stored_limit = MASK_STORED_VERTICES if is_mask(window[0]) else 0
                    made += zip(window, threads.map(lambda row: level_meshes(*decode_quantised(row["surface"]), coarsest_vertices,
                                                                             row.pop(COARSER, None), stored_limit), window))
                # A mesh with no coarser level stays one payload in the geometry file.
                kept = [(row, ladder, stored) for row, (ladder, stored) in made if len(ladder) >= 2]
                if not kept:
                    continue
                levels = cut_levels([ladder for _, ladder, _ in kept], fragment_vertices)
                store_levels([row for row, _, _ in kept], [sphere(ladder[0][0]) for _, ladder, _ in kept], folder, levels)
                for row, _, (coarse_xyz, coarse_faces) in kept:
                    row["surface"] = coarsest_payload(coarse_xyz, coarse_faces)
                    done += 1
    for row in rows:
        row.pop(COARSER, None)     # dropped for rows that are not big, or when levels are off
    return done


_TILE = re.compile(r"^(\d+)_(-?\d+)_(-?\d+)_(-?\d+)\.glb$")


def add_merged_levels(folder: Path) -> int:
    """Give the tilesets of one object's folder the merged levels above their last (see ``levels.merged_levels``); return how many got them.

    Built from what the folder already holds: each instance's coarsest mesh, which is the ``surface`` its geometry file keeps, and the
    grid of the tileset's own tiles. The tiles that are there stay as they are; levels are added above them and the tileset is written
    again. A tileset that has them already, or has a single instance (its levels come from the volume), is left alone."""
    import pyarrow.parquet as pq

    table = pq.read_table(folder / "geometry.parquet", columns=["multires", "surface"]).to_pylist()
    groups: dict[str, dict[int, bytes]] = {}
    for row in table:
        if row["multires"] and row["surface"]:
            info = json.loads(row["multires"])
            if info["count"] > 1:
                groups.setdefault(info["tileset"], {})[info["id"]] = row["surface"]
    done = 0
    for name, surfaces in groups.items():
        path = folder / name
        files = archive.read_3tz(path)
        described = json.loads(files["tileset.json"])
        if described["asset"].get("extras", {}).get("merged_levels") is not None:
            continue
        cells: dict[int, list[tuple[int, int, int]]] = {}
        for file in files:
            found = _TILE.match(file)
            if found:
                cells.setdefault(int(found[1]), []).append(tuple(int(v) for v in found.groups()[1:]))
        top = max(cells)
        errors, boxes = {}, {}
        stack = list(described["root"].get("children", []))
        while stack:
            node = stack.pop()
            found = _TILE.match(node["content"]["uri"])
            errors[int(found[1])] = node["geometricError"]
            boxes[(int(found[1]), tuple(int(v) for v in found.groups()[1:]))] = node["boundingVolume"]["box"]
            stack += node.get("children", [])
        # The grid: a tile's box is its cell widened by 1%, so the origin and the cell width follow from one tile of the top level.
        cell = cells[top][0]
        box = boxes[(top, cell)]
        width = 2 * box[3] / 1.01
        origin = np.array([box[0], box[1], box[2]]) - box[3] / 1.01 - np.array(cell) * width
        side = width / 2 ** top
        old = [Level(error_um=errors[l], origin=tuple(origin), cell_um=(side * 2 ** l,) * 3,
                     fragments=[Fragment(c, b"", 0, 0) for c in sorted(cells[l])]) for l in sorted(cells)]
        meshes = [decode_quantised(surfaces[i]) for i in sorted(surfaces)]
        new = merged_levels(meshes, origin, side, top + 1, errors[top])
        if not new:
            continue
        names = {(l, f.cell): f"{l}_{'_'.join(map(str, f.cell))}.glb" for l, level in enumerate(old + new) for f in level.fragments}
        for l, level in enumerate(new, start=len(old)):
            for fragment in level.fragments:
                files[names[(l, fragment.cell)]] = fragment.tile
        described = tileset(old + new, names)
        described["asset"]["extras"] = {"merged_levels": len(new)}
        files["tileset.json"] = json.dumps(described, separators=(",", ":")).encode()
        archive.write_3tz(path, files)
        done += 1
    return done
