"""A mesh's levels of detail as an OGC 3D Tiles tileset: ``tileset.json`` and one glTF tile per fragment.

3D Tiles is the established way to stream a mesh by level of detail (Cesium, three.js through 3d-tiles-renderer, Blender,
QGIS read it), and a tile is a plain glb whose triangles are Draco-compressed (KHR_draco_mesh_compression, the codec of
Neuroglancer's meshes too). The fragments of the next finer level inside a fragment are its children in the tileset;
``geometricError`` is the error of the level in µm, so a viewer refines a tile where that error looks larger than a pixel.

Coordinates are µm in the volume's x, y, z. glTF is Y-up and a 3D Tiles reader turns it to Z-up, (x, y, z) becoming
(x, -z, y), so the vertices are written as (x, z, -y) and come out where they are.
"""
from __future__ import annotations

import json
import struct
from pathlib import Path

import DracoPy
import numpy as np

# Position bits of a tile's Draco stream, on the box of the fragment: at the sizes of a fragment this is well below a voxel.
POSITION_BITS = 14
COMPRESSION_LEVEL = 7
# A glb is a 12-byte header, then chunks of "length, type, data" padded to four bytes.
_JSON_CHUNK, _BIN_CHUNK = 0x4E4F534A, 0x004E4942


def glb(xyz: np.ndarray, faces: np.ndarray) -> bytes:
    """One fragment as a glb: its triangles as a Draco buffer, no normals (a viewer computes them from the triangles)."""
    points = np.ascontiguousarray(np.column_stack([xyz[:, 0], xyz[:, 2], -xyz[:, 1]]), dtype=np.float32)
    draco = DracoPy.encode(points, np.ascontiguousarray(faces, dtype=np.uint32), quantization_bits=POSITION_BITS,
                           compression_level=COMPRESSION_LEVEL)
    # The accessors say what a reader gets out of the Draco stream, which welds vertices the quantisation made one.
    made = DracoPy.decode(draco)
    points, faces = np.asarray(made.points, dtype=np.float32), np.asarray(made.faces)
    doc = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "extensionsUsed": ["KHR_draco_mesh_compression"], "extensionsRequired": ["KHR_draco_mesh_compression"],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "mode": 4,
                                    "extensions": {"KHR_draco_mesh_compression": {"bufferView": 0, "attributes": {"POSITION": 0}}}}]}],
        "buffers": [{"byteLength": len(draco)}], "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(draco)}],
        "accessors": [{"componentType": 5126, "count": len(points), "type": "VEC3",
                       "min": points.min(axis=0).tolist(), "max": points.max(axis=0).tolist()},
                      {"componentType": 5125, "count": len(faces) * 3, "type": "SCALAR"}],
    }
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    body = draco + b"\0" * (-len(draco) % 4)
    total = 12 + 8 + len(text) + 8 + len(body)
    return (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(text), _JSON_CHUNK) + text
            + struct.pack("<II", len(body), _BIN_CHUNK) + body)


def read_glb(data: bytes) -> tuple[np.ndarray, np.ndarray]:
    """A tile of ``glb`` back as µm x, y, z vertices and triangles, for tests and checks."""
    json_length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_length])
    start = 20 + json_length + 8
    view = doc["bufferViews"][0]
    mesh = DracoPy.decode(data[start + view["byteOffset"]:start + view["byteOffset"] + view["byteLength"]])
    points = np.asarray(mesh.points, dtype=np.float32)
    return np.column_stack([points[:, 0], -points[:, 2], points[:, 1]]), np.asarray(mesh.faces, dtype=np.uint32)


def tileset(levels: list, names: dict[tuple[int, tuple[int, int, int]], str]) -> dict:
    """The tileset of a mesh's levels (finest first): the fragments of the coarsest level are the top, and each fragment's
    children are the fragments of the finer level that lie inside its cell. ``names`` maps (level, cell) to a tile's file."""
    nodes, roots = {}, []
    errors = np.maximum.accumulate([max(level.error_um, 1e-9) for level in levels])    # a coarser level never has less error
    low, high = np.full(3, np.inf), np.full(3, -np.inf)
    for l, level in enumerate(levels):
        for fragment in level.fragments:
            lo = np.array(level.origin) + np.array(fragment.cell) * np.array(level.cell_um)
            hi = lo + np.array(level.cell_um)
            low, high = np.minimum(low, lo), np.maximum(high, hi)
            mid, half = (lo + hi) / 2, (hi - lo) / 2 * 1.01
            nodes[(l, fragment.cell)] = {
                "boundingVolume": {"box": [*mid, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]]},
                "geometricError": float(errors[l]), "refine": "REPLACE", "content": {"uri": names[(l, fragment.cell)]}, "children": []}
    for (l, cell), node in nodes.items():
        up = nodes.get((l + 1, tuple(v >> 1 for v in cell)))
        (up["children"] if up else roots).append(node)
    mid, half = (low + high) / 2, (high - low) / 2
    # The top has no content, so it must always split: with a small error it would count as fine enough and draw nothing.
    return {"asset": {"version": "1.0"}, "geometricError": 1e9,
            "root": {"geometricError": 1e9, "refine": "REPLACE", "children": roots,
                     "boundingVolume": {"box": [*mid, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]]}}}


def write_tileset(folder: Path, levels: list) -> dict:
    """``folder/tileset.json`` and a glb per fragment beside it. Returns the centre and radius (µm) of the mesh's bounding sphere,
    which a viewer wants before it has any reason to read the tileset: it only reads those of the meshes it can see."""
    folder.mkdir(parents=True, exist_ok=True)
    names = {}
    for l, level in enumerate(levels):
        for fragment in level.fragments:
            names[(l, fragment.cell)] = f"{l}_{'_'.join(map(str, fragment.cell))}.glb"
            (folder / names[(l, fragment.cell)]).write_bytes(fragment.tile)
    described = tileset(levels, names)
    (folder / "tileset.json").write_text(json.dumps(described, separators=(",", ":")))
    box = described["root"]["boundingVolume"]["box"]
    return {"centre": box[:3], "radius": float(np.hypot.reduce([box[3], box[7], box[11]]))}
