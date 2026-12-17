"""A mesh's levels of detail as an OGC 3D Tiles tileset: ``tileset.json`` and one glTF tile per fragment.

A tile is a glb with Draco-compressed triangles (KHR_draco_mesh_compression).
The fragments of the next finer level inside a fragment are its children. ``geometricError`` is the level's error in µm.

Coordinates are µm in the volume's x, y, z. glTF is Y-up and a 3D Tiles reader turns it to Z-up, so (x, y, z) becomes
(x, -z, y). Vertices are written as (x, z, -y) to come out where they are.
"""
from __future__ import annotations

import json
import re
import struct
from pathlib import Path
from typing import Any, Iterator, Mapping

import DracoPy
import numpy as np

from organella.geometry import archive

# Position bits of a tile's Draco stream, on the box of the fragment: at the sizes of a fragment this is well below a voxel.
POSITION_BITS = 14
# A tile's box is this much wider than what it holds, so a vertex lying on its edge is inside.
TILE_MARGIN = 1.01
COMPRESSION_LEVEL = 7
# The id the Draco stream gives the instance attribute (the positions are 0).
FEATURE_ID_ATTRIBUTE = 1
# A glb is a 12-byte header, then chunks of "length, type, data" padded to four bytes.
_JSON_CHUNK, _BIN_CHUNK = 0x4E4F534A, 0x004E4942


def glb(xyz: np.ndarray, faces: np.ndarray, ids: np.ndarray | None = None) -> bytes:
    """One fragment as a glb: its triangles as a Draco buffer, without normals.

    ``ids`` is the instance of each vertex (EXT_mesh_features, attribute _FEATURE_ID_0).
    Draco keeps them as integers; the accessor says FLOAT, as glTF requires, which is exact up to 2^24.
    """
    points = np.ascontiguousarray(np.column_stack([xyz[:, 0], xyz[:, 2], -xyz[:, 1]]), dtype=np.float32)
    draco = DracoPy.encode(points, np.ascontiguousarray(faces, dtype=np.uint32), quantization_bits=POSITION_BITS,
                           compression_level=COMPRESSION_LEVEL,
                           generic_attributes=None if ids is None else {FEATURE_ID_ATTRIBUTE: np.asarray(ids, dtype=np.uint32).reshape(-1, 1)})
    # The accessors describe the decoded stream, which welds vertices the quantisation made one.
    made = DracoPy.decode(draco)
    points, faces = np.asarray(made.points, dtype=np.float32), np.asarray(made.faces)
    # Draco puts positions after any other attribute; the extension needs the position id.
    position_id = next(a["unique_id"] for a in made.attributes if a["attribute_type"] == 0)
    attributes, draco_attributes, extensions = {"POSITION": 0}, {"POSITION": position_id}, ["KHR_draco_mesh_compression"]
    primitive_extensions = {}
    accessors = [{"componentType": 5126, "count": len(points), "type": "VEC3",
                  "min": points.min(axis=0).tolist(), "max": points.max(axis=0).tolist()},
                 {"componentType": 5125, "count": len(faces) * 3, "type": "SCALAR"}]
    if ids is not None:
        attributes["_FEATURE_ID_0"], draco_attributes["_FEATURE_ID_0"] = 2, FEATURE_ID_ATTRIBUTE
        found = np.asarray(made.get_attribute_by_unique_id(FEATURE_ID_ATTRIBUTE)["data"]).ravel()
        accessors.append({"componentType": 5126, "count": len(points), "type": "SCALAR", "min": [float(found.min())], "max": [float(found.max())]})
        primitive_extensions["EXT_mesh_features"] = {"featureIds": [{"featureCount": int(found.max()) + 1, "attribute": 0}]}
        extensions.append("EXT_mesh_features")
    doc = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "extensionsUsed": extensions, "extensionsRequired": ["KHR_draco_mesh_compression"],
        "meshes": [{"primitives": [{"attributes": attributes, "indices": 1, "mode": 4,
                                    "extensions": {"KHR_draco_mesh_compression": {"bufferView": 0, "attributes": draco_attributes},
                                                   **primitive_extensions}}]}],
        "buffers": [{"byteLength": len(draco)}], "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(draco)}],
        "accessors": accessors,
    }
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    body = draco + b"\0" * (-len(draco) % 4)
    total = 12 + 8 + len(text) + 8 + len(body)
    return (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(text), _JSON_CHUNK) + text
            + struct.pack("<II", len(body), _BIN_CHUNK) + body)


def read_glb(data: bytes) -> tuple[np.ndarray, np.ndarray]:
    """The vertices (µm, x, y, z) and triangles of a tile written by ``glb``."""
    json_length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_length])
    start = 20 + json_length + 8
    view = doc["bufferViews"][0]
    mesh = DracoPy.decode(data[start + view["byteOffset"]:start + view["byteOffset"] + view["byteLength"]])
    points = np.asarray(mesh.points, dtype=np.float32)
    return np.column_stack([points[:, 0], -points[:, 2], points[:, 1]]), np.asarray(mesh.faces, dtype=np.int64)


def read_glb_with_ids(data: bytes) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """``read_glb`` and the id of each vertex (zeros for a tile written without ids)."""
    xyz, faces = read_glb(data)
    json_length = struct.unpack_from("<I", data, 12)[0]
    start = 20 + json_length + 8
    view = json.loads(data[20:20 + json_length])["bufferViews"][0]
    mesh = DracoPy.decode(data[start + view["byteOffset"]:start + view["byteOffset"] + view["byteLength"]])
    wanted = [a for a in mesh.attributes if a["unique_id"] == FEATURE_ID_ATTRIBUTE]
    ids = np.asarray(mesh.get_attribute_by_unique_id(FEATURE_ID_ATTRIBUTE)["data"]).ravel().astype(np.int64) if wanted else np.zeros(len(xyz), np.int64)
    return xyz, faces, ids


def tileset(levels: list, names: dict[tuple[int, tuple[int, ...]], str], extras: dict | None = None) -> dict:
    """The tileset of a mesh's levels (finest first). ``names`` maps (level, cell) to a tile's file. ``extras`` go into the asset."""
    nodes: dict[tuple, dict] = {}
    roots: list[dict] = []
    errors = np.maximum.accumulate([max(level.error_phys, 1e-9) for level in levels])    # a coarser level never has less error
    low, high = np.full(3, np.inf), np.full(3, -np.inf)
    for l, level in enumerate(levels):
        for fragment in level.fragments:
            lo = np.array(level.origin) + np.array(fragment.cell) * np.array(level.cell_edge)
            hi = lo + np.array(level.cell_edge)
            low, high = np.minimum(low, lo), np.maximum(high, hi)
            mid, half = (lo + hi) / 2, (hi - lo) / 2 * TILE_MARGIN
            nodes[(l, fragment.cell)] = {
                "boundingVolume": {"box": [*mid, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]]},
                "geometricError": float(errors[l]), "refine": "REPLACE", "content": {"uri": names[(l, fragment.cell)]}, "children": []}
    for (l, cell), node in nodes.items():
        # The tile of the next coarser level that holds this one's middle: a level halves some axes, or all.
        above = levels[l + 1] if l + 1 < len(levels) else None
        middle = np.array(levels[l].origin) + (np.array(cell) + 0.5) * np.array(levels[l].cell_edge)
        up = nodes.get((l + 1, tuple(int(v) for v in np.floor((middle - np.array(above.origin)) / np.array(above.cell_edge))))) if above else None
        (up["children"] if up else roots).append(node)
    for node in nodes.values():
        if not node["children"]:
            del node["children"]        # a leaf has no children, not an empty list (the validator warns about each one)
    mid, half = (low + high) / 2, (high - low) / 2
    # The root has no content and a huge error, so it always splits.
    # Version 1.0 with glTF as an extension: 3d-tiles-renderer 0.5 warns on every 1.1 tileset.
    return {"asset": {"version": "1.0", **({"extras": extras} if extras else {})}, "extensionsUsed": ["3DTILES_content_gltf"], "extensionsRequired": ["3DTILES_content_gltf"],
            "extensions": {"3DTILES_content_gltf": {"extensionsUsed": ["KHR_draco_mesh_compression", "EXT_mesh_features"],
                                                    "extensionsRequired": ["KHR_draco_mesh_compression"]}},
            "geometricError": 1e9,
            "root": {"geometricError": 1e9, "refine": "REPLACE", "children": roots,
                     "boundingVolume": {"box": [*mid, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]]}}}


_TILE_NAME = re.compile(r"^(\d+)_-?\d+_-?\d+_-?\d+\.glb$")


def level_vertices(files: Mapping[str, bytes]) -> list[int]:
    """The vertices of each level of a tileset's tiles (finest first), as the position accessor in each tile's glTF JSON chunk counts them.

    Only the start of a tile is read: the chunk is the first thing after the 12-byte header and the 8 of the chunk's own."""
    counts: dict[int, int] = {}
    for name, data in files.items():
        if found := _TILE_NAME.match(name):
            length = struct.unpack_from("<I", data, 12)[0]
            counts[int(found[1])] = counts.get(int(found[1]), 0) + json.loads(data[20:20 + length])["accessors"][0]["count"]
    return [counts[level] for level in sorted(counts)]


class _TileFiles(Mapping[str, bytes]):
    """A tileset's files by name, each tile's bytes read only when it is asked for, so a tileset bigger than memory is written a tile at a time."""

    def __init__(self) -> None:
        self.sources: dict[str, Any] = {}

    def __getitem__(self, name: str) -> bytes:
        source = self.sources[name]
        return source if isinstance(source, bytes) else source.tile

    def __iter__(self) -> Iterator[str]:
        return iter(self.sources)

    def __len__(self) -> int:
        return len(self.sources)


def write_tileset(destination: Path, levels: list, extras: dict | None = None) -> dict:
    """Write the tileset of ``levels`` at ``destination``: a ``.3tz`` archive, or else a folder of ``tileset.json`` and glbs.

    Return the centre and radius (µm) of the mesh's bounding sphere."""
    names = {}
    files = _TileFiles()
    for l, level in enumerate(levels):
        for fragment in level.fragments:
            names[(l, fragment.cell)] = f"{l}_{'_'.join(map(str, fragment.cell))}.glb"
            files.sources[names[(l, fragment.cell)]] = fragment
    extras = {"errors": "deviation", "merged_levels": sum(level.merged for level in levels)} if extras is None else extras
    described = tileset(levels, names, {**extras, "level_vertices": level_vertices(files)})
    files.sources["tileset.json"] = json.dumps(described, separators=(",", ":")).encode()
    if destination.suffix == archive.EXTENSION:
        archive.write_3tz(destination, files)
    else:
        destination.mkdir(parents=True, exist_ok=True)
        for name, data in files.items():
            (destination / name).write_bytes(data)
    box = described["root"]["boundingVolume"]["box"]
    return {"centre": box[:3], "radius": float(np.hypot.reduce([box[3], box[7], box[11]]))}
