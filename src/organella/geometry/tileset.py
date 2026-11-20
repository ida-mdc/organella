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

from organella.geometry import archive

# Position bits of a tile's Draco stream, on the box of the fragment: at the sizes of a fragment this is well below a voxel.
POSITION_BITS = 14
COMPRESSION_LEVEL = 7
# The id the Draco stream gives the instance attribute (the positions are 0).
FEATURE_ID_ATTRIBUTE = 1
# A glb is a 12-byte header, then chunks of "length, type, data" padded to four bytes.
_JSON_CHUNK, _BIN_CHUNK = 0x4E4F534A, 0x004E4942


def glb(xyz: np.ndarray, faces: np.ndarray, ids: np.ndarray | None = None) -> bytes:
    """One fragment as a glb: its triangles as a Draco buffer, no normals (a viewer computes them from the triangles).

    ``ids`` gives each vertex the instance it belongs to (EXT_mesh_features, as the vertex attribute _FEATURE_ID_0), so that one
    tileset can hold every instance of a structure and a viewer can colour or hide them by looking the id up in a table.
    Draco keeps them as integers; the accessor says FLOAT, which glTF vertex attributes require and which is exact to 2^24.
    """
    points = np.ascontiguousarray(np.column_stack([xyz[:, 0], xyz[:, 2], -xyz[:, 1]]), dtype=np.float32)
    draco = DracoPy.encode(points, np.ascontiguousarray(faces, dtype=np.uint32), quantization_bits=POSITION_BITS,
                           compression_level=COMPRESSION_LEVEL,
                           generic_attributes=None if ids is None else {FEATURE_ID_ATTRIBUTE: np.asarray(ids, dtype=np.uint32).reshape(-1, 1)})
    # The accessors say what a reader gets out of the Draco stream, which welds vertices the quantisation made one.
    made = DracoPy.decode(draco)
    points, faces = np.asarray(made.points, dtype=np.float32), np.asarray(made.faces)
    # Draco numbers the attributes in the order it was given them, positions after any other, so the extension is told which is which.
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
    """A tile of ``glb`` back as µm x, y, z vertices and triangles, for tests and checks."""
    json_length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_length])
    start = 20 + json_length + 8
    view = doc["bufferViews"][0]
    mesh = DracoPy.decode(data[start + view["byteOffset"]:start + view["byteOffset"] + view["byteLength"]])
    points = np.asarray(mesh.points, dtype=np.float32)
    return np.column_stack([points[:, 0], -points[:, 2], points[:, 1]]), np.asarray(mesh.faces, dtype=np.uint32)


def read_glb_ids(data: bytes) -> np.ndarray | None:
    """The instance id of each vertex of a tile of ``glb`` (the vertices read_glb gives), or None for a tile written without ids."""
    json_length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_length])
    if "EXT_mesh_features" not in doc["extensionsUsed"]:
        return None
    start = 20 + json_length + 8
    view = doc["bufferViews"][0]
    mesh = DracoPy.decode(data[start + view["byteOffset"]:start + view["byteOffset"] + view["byteLength"]])
    return np.asarray(mesh.get_attribute_by_unique_id(FEATURE_ID_ATTRIBUTE)["data"]).ravel().astype(np.int64)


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
    for node in nodes.values():
        if not node["children"]:
            del node["children"]        # a leaf has no children, not an empty list (the validator warns about each one)
    mid, half = (low + high) / 2, (high - low) / 2
    # The top has no content, so it must always split: with a small error it would count as fine enough and draw nothing.
    # Version 1.0 with glTF content declared as the extension it is there (1.1 has it built in, but 3d-tiles-renderer 0.5 warns at every
    # 1.1 tileset that it supports it only partly, and the validator is as content with this).
    return {"asset": {"version": "1.0"}, "extensionsUsed": ["3DTILES_content_gltf"], "extensionsRequired": ["3DTILES_content_gltf"],
            "extensions": {"3DTILES_content_gltf": {"extensionsUsed": ["KHR_draco_mesh_compression", "EXT_mesh_features"],
                                                    "extensionsRequired": ["KHR_draco_mesh_compression"]}},
            "geometricError": 1e9,
            "root": {"geometricError": 1e9, "refine": "REPLACE", "children": roots,
                     "boundingVolume": {"box": [*mid, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]]}}}


def write_tileset(destination: Path, levels: list) -> dict:
    """The tileset of ``levels`` at ``destination``: a ``.3tz`` archive (see ``archive``) when that is its suffix, otherwise a folder of
    ``tileset.json`` and a glb per fragment beside it. Returns the centre and radius (µm) of the mesh's bounding sphere,
    which a viewer wants before it has any reason to read the tileset: it only reads those of the meshes it can see."""
    names = {}
    files = {}
    for l, level in enumerate(levels):
        for fragment in level.fragments:
            names[(l, fragment.cell)] = f"{l}_{'_'.join(map(str, fragment.cell))}.glb"
            files[names[(l, fragment.cell)]] = fragment.tile
    described = tileset(levels, names)
    files["tileset.json"] = json.dumps(described, separators=(",", ":")).encode()
    if destination.suffix == archive.EXTENSION:
        archive.write_3tz(destination, files)
    else:
        destination.mkdir(parents=True, exist_ok=True)
        for name, data in files.items():
            (destination / name).write_bytes(data)
    box = described["root"]["boundingVolume"]["box"]
    return {"centre": box[:3], "radius": float(np.hypot.reduce([box[3], box[7], box[11]]))}
