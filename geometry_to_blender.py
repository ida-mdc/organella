"""
geometry_to_blender.py — Import an organella geometry.parquet into a Blender scene.

Script editor: set GEOMETRY_PATH below, then run with Alt+P.

CLI (headless):
    blender --background --python geometry_to_blender.py -- <cell>/geometry.parquet [out.blend]

Reading parquet needs pandas and pyarrow inside Blender's own Python:
    <blender>/python/bin/python3 -m pip install pandas pyarrow

A geometry file holds three kinds of surface, and every kind is imported:
  mesh       triangles, as stored
  ellipsoid  fifteen numbers (centre, radii, axes): drawn as a sphere stretched onto them
  tube       a centre line with a radius at each node: a ring swept along each path of it,
             and a sphere at every end and branch
Whatever the kind, the instances of one structure in one cell become one Blender object, so
a cell of thousands of granules is a handful of objects. Each object carries its counts as
custom properties (organella_n_mesh, organella_n_ellipsoid, organella_n_tube).

Encodings (from organella, stored as BLOBs — parquet does the compressing):
  mesh       [uint32 nV][uint32 nF][float32×3 min_xyz][float32×3 scale_xyz]
             [uint16 × nV×3 quantised XYZ vertices (µm)][face indices × nF×3]
  ellipsoid  15 × float32: centre xyz, radii (half the diameters), 3×3 axes (rows)
  tube       a mesh-like block holding edges (nE×2 indices) instead of faces, then one
             float32 radius per node
Indices are uint16 up to 65,535 vertices, else uint32. Vertices are in µm, XYZ order
(Three.js convention).
"""

import struct
import sys

import bpy
import numpy as np

# ---------------------------------------------------------------------------
# CONFIG — edit these when running from the script editor
# ---------------------------------------------------------------------------

GEOMETRY_PATH = "/path/to/geometry.parquet"
OUT_BLEND     = ""   # leave empty to skip saving
OUT_RENDER    = ""   # leave empty to skip rendering
CELLS         = []   # e.g. ["high_c1", "high_c2"] — empty = all
ENTITIES      = []   # e.g. ["granules", "mitochondria"] — empty = all
EXCL_ENTITIES = []   # e.g. ["source"] — always exclude these
IMPORT_MASKS  = True   # import file-row (whole-mask) meshes
IMPORT_LABELS = True   # import instance-row meshes
MASK_TRANSPARENCY = 0.97   # share of light a whole-structure mask lets through (1 = invisible)

# ---------------------------------------------------------------------------
# Colour palette (cycles by entity index — no hardcoded names)
# ---------------------------------------------------------------------------

_PALETTE = [
    (0.15, 0.45, 0.90),
    (0.90, 0.25, 0.10),
    (0.20, 0.75, 0.20),
    (0.95, 0.80, 0.10),
    (0.85, 0.15, 0.75),
    (0.20, 0.80, 0.80),
    (0.40, 0.70, 1.00),
    (0.70, 0.30, 0.90),
    (1.00, 0.50, 0.05),
    (0.60, 0.90, 0.60),
    (0.90, 0.40, 0.10),
    (0.10, 0.60, 0.90),
]

# ---------------------------------------------------------------------------
# Mesh decoding
# ---------------------------------------------------------------------------

def _quantised(raw, per_element):
    """(verts float32 (N,3), indices uint32 (M, per_element), bytes used) of a quantised block, or None if its length does not follow from its header."""
    if len(raw) < 32:
        return None
    nV, nE = struct.unpack_from("<II", raw, 0)
    if nV == 0 or nE == 0:
        return None
    index_bytes = 2 if nV < 65536 else 4
    used = 32 + nV * 6 + nE * per_element * index_bytes
    if len(raw) < used:
        return None
    min_xyz   = np.frombuffer(raw, dtype=np.float32, count=3, offset=8)
    scale_xyz = np.frombuffer(raw, dtype=np.float32, count=3, offset=20)
    verts_q   = np.frombuffer(raw, dtype=np.uint16,  count=nV * 3, offset=32).reshape(nV, 3)
    index_dt  = np.uint16 if nV < 65536 else np.uint32
    indices   = np.frombuffer(raw, dtype=index_dt, count=nE * per_element, offset=32 + nV * 6).reshape(nE, per_element)
    verts = min_xyz + verts_q.astype(np.float32) / 65535.0 * scale_xyz
    return verts, indices.astype(np.uint32), used


def decode_mesh(payload):
    """Return (verts float32 (N,3), faces uint32 (M,3)) or (None, None)."""
    if payload is None:
        return None, None
    raw = bytes(payload)
    # The length follows from the header. An ellipsoid is 60 bytes whose first eight read as nV = 1.09
    # billion, which used to raise "buffer is smaller than requested size" from inside the
    # merge - a crash, in the middle of an import, saying nothing about the cause.
    found = _quantised(raw, 3)
    if found is None or found[2] != len(raw):
        return None, None
    return found[0], found[1]


def decode_ellipsoid(payload):
    """(centre (3,), radii (3,), axes (3,3) as rows) or None."""
    if payload is None or len(payload) != 60:
        return None
    values = np.frombuffer(bytes(payload), dtype=np.float32, count=15).astype(np.float64)
    if not np.all(np.isfinite(values)) or values[3:6].min() <= 0:
        return None
    return values[:3], values[3:6], values[6:].reshape(3, 3)


def decode_tube(payload):
    """(verts (N,3), edges (E,2), radii (N,)) or None."""
    if payload is None:
        return None
    raw = bytes(payload)
    found = _quantised(raw, 2)
    if found is None:
        return None
    verts, edges, used = found
    if len(raw) != used + len(verts) * 4:
        return None
    radii = np.frombuffer(raw, dtype=np.float32, count=len(verts), offset=used).astype(np.float64)
    if not np.all(np.isfinite(radii)):
        return None
    return verts.astype(np.float64), edges, radii

# ---------------------------------------------------------------------------
# Ellipsoids and tubes as triangles (the same construction as the report page's 3D view)
# ---------------------------------------------------------------------------

ELLIPSOID_RINGS, ELLIPSOID_SEGMENTS = 24, 48
TUBE_SIDES = 16
JOINT_RINGS, JOINT_SEGMENTS = 12, 24


def _sphere_grid(rings, segments):
    """(unit vectors ((rings+1)*(segments+1), 3), faces) of a sphere from pole to pole, as the report page builds it."""
    phi = np.pi * np.arange(rings + 1) / rings
    theta = 2 * np.pi * np.arange(segments + 1) / segments
    p, t = np.meshgrid(phi, theta, indexing="ij")
    unit = np.stack([np.sin(p) * np.cos(t), np.sin(p) * np.sin(t), np.cos(p)], axis=-1).reshape(-1, 3)
    ring, seg = np.meshgrid(np.arange(rings), np.arange(segments), indexing="ij")
    a = (ring * (segments + 1) + seg).ravel()
    b = a + segments + 1
    faces = np.concatenate([np.stack([a, b, a + 1], axis=1), np.stack([b, b + 1, a + 1], axis=1)])
    return unit, faces.astype(np.uint32)


def ellipsoid_mesh(centre, radii, axes):
    """Vertices and faces of the ellipsoid: a unit sphere scaled by the radii, then turned onto the axes (rows)."""
    unit, faces = _sphere_grid(ELLIPSOID_RINGS, ELLIPSOID_SEGMENTS)
    return (centre + (unit * radii) @ axes).astype(np.float32), faces


def _paths(edges, n):
    """The polylines of a skeleton graph: each runs between nodes that are not simple joins."""
    neighbours = [[] for _ in range(n)]
    for a, b in edges:
        if a != b:
            neighbours[a].append(b)
            neighbours[b].append(a)
    seen, paths = set(), []

    def walk(start, nxt):
        path, prev, node = [start], start, nxt
        while True:
            path.append(node)
            if len(neighbours[node]) != 2:
                break
            onward = neighbours[node][1] if neighbours[node][0] == prev else neighbours[node][0]
            prev, node = node, onward
            if node == start:
                path.append(node)
                break
        return path

    def mark(path):
        for a, b in zip(path[:-1], path[1:]):
            seen.add((min(a, b), max(a, b)))

    for v in range(n):
        if len(neighbours[v]) == 2:
            continue                                  # start only at ends and junctions
        for w in neighbours[v]:
            if (min(v, w), max(v, w)) in seen:
                continue
            path = walk(v, w)
            mark(path)
            paths.append(path)
    for v in range(n):                                # a ring of simple joins has no end to start from
        if len(neighbours[v]) == 2 and (min(v, neighbours[v][0]), max(v, neighbours[v][0])) not in seen:
            path = walk(v, neighbours[v][0])
            mark(path)
            paths.append(path)
    return paths, neighbours


def _frames(points):
    """Unit tangents and rotation-minimising normals along a polyline (double reflection, Wang et al. 2008)."""
    n = len(points)
    lo, hi = np.maximum(np.arange(n) - 1, 0), np.minimum(np.arange(n) + 1, n - 1)
    tangents = points[hi] - points[lo]
    length = np.linalg.norm(tangents, axis=1)
    tangents[length == 0] = (0.0, 0.0, 1.0)
    length[length == 0] = 1.0
    tangents = tangents / length[:, None]
    first = np.array([1.0, 0, 0]) if abs(tangents[0][0]) < 0.9 else np.array([0, 1.0, 0])
    r = np.cross(first, tangents[0])
    r /= np.linalg.norm(r) or 1.0
    normals = [r]
    for i in range(n - 1):
        v = points[i + 1] - points[i]
        c1 = v @ v
        l, m = r, tangents[i]
        if c1 > 0:
            l = r - 2 / c1 * (v @ r) * v
            m = tangents[i] - 2 / c1 * (v @ tangents[i]) * v
        w = tangents[i + 1] - m
        c2 = w @ w
        r = l - 2 / c2 * (w @ l) * w if c2 > 0 else l
        r = r / (np.linalg.norm(r) or 1.0)
        normals.append(r)
    return tangents, np.array(normals)


def tube_mesh(verts, edges, radii):
    """Vertices and faces of the centre line swept by its radii: a ring at each node of each path, and a sphere at every end and branch."""
    paths, neighbours = _paths(edges, len(verts))
    all_v, all_f, offset = [], [], 0
    angle = 2 * np.pi * np.arange(TUBE_SIDES) / TUBE_SIDES
    for path in paths:
        if len(path) < 2:
            continue
        points = verts[path]
        tangents, normals = _frames(points)
        binormals = np.cross(tangents, normals)
        rings = (points[:, None, :] + radii[path][:, None, None] * (np.cos(angle)[None, :, None] * normals[:, None, :]
                                                                    + np.sin(angle)[None, :, None] * binormals[:, None, :]))
        all_v.append(rings.reshape(-1, 3))
        seg, side = np.meshgrid(np.arange(len(path) - 1), np.arange(TUBE_SIDES), indexing="ij")
        i0 = (offset + seg * TUBE_SIDES + side).ravel()
        i1 = (offset + seg * TUBE_SIDES + (side + 1) % TUBE_SIDES).ravel()
        j0, j1 = i0 + TUBE_SIDES, i1 + TUBE_SIDES
        all_f.append(np.concatenate([np.stack([i0, j0, i1], axis=1), np.stack([j0, j1, i1], axis=1)]))
        offset += len(rings.reshape(-1, 3))
    unit, sphere_faces = _sphere_grid(JOINT_RINGS, JOINT_SEGMENTS)
    for v, around in enumerate(neighbours):
        if len(around) in (0, 2):
            continue
        all_v.append(verts[v] + radii[v] * unit)
        all_f.append(sphere_faces + offset)
        offset += len(unit)
    if not all_f:
        return None, None
    return np.concatenate(all_v).astype(np.float32), np.concatenate(all_f).astype(np.uint32)


def shape_of(kind, payload):
    """(verts, faces) of one stored surface of any kind, or (None, None) when it holds nothing drawable."""
    if kind == "ellipsoid":
        found = decode_ellipsoid(payload)
        return ellipsoid_mesh(*found) if found else (None, None)
    if kind == "tube":
        found = decode_tube(payload)
        return tube_mesh(*found) if found else (None, None)
    return decode_mesh(payload)

# ---------------------------------------------------------------------------
# Blender helpers
# ---------------------------------------------------------------------------

def get_or_create_collection(name: str, parent=None):
    if name in bpy.data.collections:
        return bpy.data.collections[name]
    col = bpy.data.collections.new(name)
    target = parent if parent is not None else bpy.context.scene.collection
    target.children.link(col)
    return col


def make_material(name: str, rgb: tuple, roughness: float = 0.15, transparency: float = 0.0):
    """A glass material of the colour; ``transparency`` (0 to 1) is the share of light that passes through unbent, so 1 is invisible."""
    # A material of this name from an earlier run is rebuilt, so a changed colour or transparency takes effect.
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()
    out   = nodes.new("ShaderNodeOutputMaterial")
    glass = nodes.new("ShaderNodeBsdfGlass")
    glass.inputs["Color"].default_value     = (*rgb, 1.0)
    glass.inputs["Roughness"].default_value = roughness
    glass.inputs["IOR"].default_value       = 1.45
    if transparency <= 0:
        links.new(glass.outputs["BSDF"], out.inputs["Surface"])
        return mat
    clear = nodes.new("ShaderNodeBsdfTransparent")
    mix   = nodes.new("ShaderNodeMixShader")
    mix.inputs["Fac"].default_value = transparency
    links.new(glass.outputs["BSDF"], mix.inputs[1])
    links.new(clear.outputs["BSDF"], mix.inputs[2])
    links.new(mix.outputs["Shader"], out.inputs["Surface"])
    return mat


def add_mesh_object(name: str, all_verts: np.ndarray, all_faces: np.ndarray, collection, material, counts=None):
    """Create one Blender mesh object from already-combined vertex/face arrays; ``counts`` (surfaces per kind) become custom properties."""
    mesh = bpy.data.meshes.new(name)
    # XYZ µm → Blender: swap Y↔Z so the XY imaging plane is horizontal. Swapping two axes mirrors the
    # shape, which turns every triangle inside out, so each one is wound the other way round.
    v_list = [(float(v[0]), float(v[2]), float(v[1])) for v in all_verts]
    f_list = [tuple(int(i) for i in f[::-1]) for f in all_faces]
    mesh.from_pydata(v_list, [], f_list)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    for kind in ("mesh", "ellipsoid", "tube"):
        obj[f"organella_n_{kind}"] = int((counts or {}).get(kind, 0))
    obj.active_material = material
    for poly in mesh.polygons:
        poly.use_smooth = True
    collection.objects.link(obj)
    return obj


def merge_shapes(rows_iter):
    """Turn the surfaces of an iterable of geometry rows into triangles, whatever their kind, and concatenate them.

    Returns (verts, faces, counts) with counts the number of rows drawn per kind, or (None, None, {}) if nothing was drawable.
    """
    all_verts = []
    all_faces = []
    counts = {}
    vert_offset = 0
    for _, row in rows_iter:
        kind = row["surface_kind"] if isinstance(row["surface_kind"], str) else "mesh"
        verts, faces = shape_of(kind, row["surface"])
        if verts is None:
            continue
        all_verts.append(verts)
        all_faces.append(faces + vert_offset)
        vert_offset += len(verts)
        counts[kind] = counts.get(kind, 0) + 1
    if not all_verts:
        return None, None, {}
    return np.concatenate(all_verts), np.concatenate(all_faces), counts

# ---------------------------------------------------------------------------
# Scene setup
# ---------------------------------------------------------------------------

SUN_ENERGY = 5  # strength of the sun, for the light the file has and for one made here


def setup_scene():
    if "Cube" in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects["Cube"])

    world = bpy.data.worlds.get("World")
    if world:
        world.use_nodes = True
        bg = world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value[:3] = (0.01, 0.01, 0.01)

    light = bpy.data.objects.get("Light")
    if light:
        light.data.type   = "SUN"
        light.data.energy = SUN_ENERGY

    cam = bpy.context.scene.camera
    if cam:
        cam.data.clip_end = 100_000
        cam.data.lens     = 45

    bpy.context.scene.render.engine              = "CYCLES"
    bpy.context.scene.cycles.samples             = 256
    bpy.context.scene.cycles.preview_samples     = 64
    bpy.context.scene.render.resolution_percentage = 100


def frame_camera():
    """Aim the active camera, and the sun, at the middle of all mesh objects; the camera is far enough back that their bounding sphere fits the frame."""
    from math import atan, sin
    from mathutils import Vector

    cam = bpy.context.scene.camera
    if cam is None:
        return
    # Only what this script imported: the objects with the surface counts add_mesh_object sets, so a ground plane or an old
    # scale bar in the file does not move the middle.
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH" and "organella_n_mesh" in o]
    if not meshes:
        return

    # Bounding box corners of every mesh in world space: the middle and the radius of the sphere around them.
    coords = np.array([tuple(o.matrix_world @ Vector(c)) for o in meshes for c in o.bound_box])
    centre = Vector(coords.mean(axis=0))
    radius = float(np.linalg.norm(coords - coords.mean(axis=0), axis=1).max())

    # The narrower of the two field-of-view angles decides how far back the sphere still fits.
    data = cam.data
    render = bpy.context.scene.render
    rx, ry = render.resolution_x, render.resolution_y
    sensor = data.sensor_width * min(rx, ry) / max(rx, ry)
    half_fov = atan(sensor / 2 / data.lens)
    distance = radius / sin(half_fov) * 1.05

    # In front of and a little above the cell (Blender's -Y and +Z), looking at its middle: the camera's -Z axis along
    # the view direction and its +Y axis up.
    direction = Vector((0.0, -1.0, 0.35)).normalized()
    cam.location = centre + direction * distance
    cam.rotation_euler = (centre - cam.location).to_track_quat("-Z", "Y").to_euler()
    data.clip_start = distance / 1000
    data.clip_end = distance + 2 * radius

    # The sun shines onto the middle of the cell from above, to the camera's left and in front of the cell.
    sun = bpy.data.objects.get("Light")
    if sun is None or sun.type != "LIGHT":
        sun = bpy.data.objects.new("Light", bpy.data.lights.new("Light", "SUN"))
        bpy.context.scene.collection.objects.link(sun)
    sun.data.type = "SUN"
    sun.data.energy = SUN_ENERGY
    sun.location = centre + Vector((-0.6, -0.8, 0.9)).normalized() * distance
    sun.rotation_euler = (centre - sun.location).to_track_quat("-Z", "Y").to_euler()

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def resolve_config():
    """Return (geometry_path, out_blend, out_render) from CLI args or CONFIG vars."""
    args = sys.argv
    if "--" in args:
        args = args[args.index("--") + 1:]
        geometry_path = args[0] if len(args) > 0 else GEOMETRY_PATH
        out_blend = args[1] if len(args) > 1 else OUT_BLEND
        out_render = args[2] if len(args) > 2 else OUT_RENDER
    else:
        geometry_path = GEOMETRY_PATH
        out_blend  = OUT_BLEND
        out_render = OUT_RENDER
    return geometry_path, out_blend or None, out_render or None


def main():
    import pandas as pd

    geometry_path, out_blend, out_render = resolve_config()

    print(f"[geometry_to_blender] Reading {geometry_path}")
    # Only the columns this needs: the metrics beside them are for the report page, and
    # the skeleton overlay has no Blender equivalent.
    import pyarrow.parquet as pq

    written = set(pq.read_schema(geometry_path).names)
    if "surface" not in written:
        print("[geometry_to_blender] This geometry was written before the surface kinds, "
              "so it holds a 'mesh' column where this reads a 'surface'. Mesh the batch "
              "again: organella mesh <report>.")
        return
    df = pd.read_parquet(
        geometry_path,
        columns=["object_id", "entity_name", "row_type", "surface_kind", "surface"],
    )

    if CELLS:
        df = df[df["object_id"].astype(str).isin(set(CELLS))]
    if ENTITIES:
        df = df[df["entity_name"].isin(set(ENTITIES))]
    if EXCL_ENTITIES:
        df = df[~df["entity_name"].isin(set(EXCL_ENTITIES))]

    df = df[df["surface"].notna()]
    print(f"[geometry_to_blender] {len(df)} rows with surfaces after filtering")
    if df.empty:
        print("[geometry_to_blender] Nothing to import. (2D objects carry outlines, not "
              "meshes — look at those in the report's instance gallery instead.)")
        return

    setup_scene()

    all_entities = sorted(df["entity_name"].unique())
    color_map = {e: _PALETTE[i % len(_PALETTE)] for i, e in enumerate(all_entities)}

    material_cache = {}
    def get_mat(entity_name, is_mask):
        key = (entity_name, is_mask)
        if key not in material_cache:
            rgb = color_map[entity_name]
            mat_name = f"{entity_name}_{'mask' if is_mask else 'label'}"
            # A whole-structure mask (the cell's outline) is almost clear, so what is inside it shows.
            material_cache[key] = make_material(mat_name, rgb, roughness=0.3 if is_mask else 0.15,
                                                transparency=MASK_TRANSPARENCY if is_mask else 0.0)
        return material_cache[key]

    root_col = get_or_create_collection("AlphaCells")
    imported = skipped = 0

    for object_id, cell_df in df.groupby("object_id"):
        cell_col = get_or_create_collection(str(object_id), parent=root_col)

        for entity_name, ent_df in cell_df.groupby("entity_name"):
            if IMPORT_MASKS:
                mask_rows = ent_df[ent_df["row_type"] == "file"]
                verts, faces, counts = merge_shapes(mask_rows.iterrows())
                if verts is not None:
                    add_mesh_object(f"{object_id}_{entity_name}_mask", verts, faces,
                                    cell_col, get_mat(entity_name, is_mask=True), counts)
                    imported += 1
                elif not mask_rows.empty:
                    skipped += 1

            if IMPORT_LABELS:
                inst_rows = ent_df[ent_df["row_type"] == "instance"]
                verts, faces, counts = merge_shapes(inst_rows.iterrows())
                if verts is not None:
                    add_mesh_object(f"{object_id}_{entity_name}_labels", verts, faces,
                                    cell_col, get_mat(entity_name, is_mask=False), counts)
                    imported += 1
                elif not inst_rows.empty:
                    skipped += 1

    print(f"[geometry_to_blender] Imported {imported} objects, skipped {skipped} empty")

    frame_camera()

    if out_blend:
        bpy.ops.wm.save_as_mainfile(filepath=out_blend)
        print(f"[geometry_to_blender] Saved -> {out_blend}")
    if out_render:
        bpy.context.scene.render.filepath = out_render
        bpy.ops.render.render(write_still=True)
        print(f"[geometry_to_blender] Rendered -> {out_render}")


# Blender runs a script as __main__, both headless (--python) and from the Script
# Editor, so the guard changes nothing there - it only lets the decoder above be
# imported and tested outside Blender.
if __name__ == "__main__":
    main()
