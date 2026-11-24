"""The tilesets of a structure's big meshes, built from their levels of detail (see levels.py).

A structure is one tileset. It lives in ``tiles/<structure>.3tz`` under the object's folder, a 3D Tiles archive holding a
``tileset.json`` and a glb per fragment. The fragments of a level cover every big instance of the structure, and each vertex
carries the id of its instance (EXT_mesh_features). So a viewer draws a whole structure from one set of tiles, and colours,
hides or moves instances by id. A whole-structure mask is a tileset of its own.
The geometry file's ``multires`` column holds, per instance, the tileset's path, the instance's id and its bounding sphere.
"""
from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from organella.view.geometry import archive, workers
from organella.view.geometry.levels import COARSEST_VERTICES, FRAGMENT_VERTICES, MASK_STORED_VERTICES, MIN_VERTICES, Level, cut_levels, level_meshes
from organella.view.geometry.payloads import decode_quantised, payload_counts, quantised_payload
from organella.view.geometry.tileset import write_tileset

DIRNAME = "tiles"
# Where a row carries the coarser meshes the writer made from the distance field, until its levels are built.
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
                coarsest_vertices: int = COARSEST_VERTICES) -> int:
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
                    stored_limit = MASK_STORED_VERTICES if is_mask(window[0]) else 0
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
