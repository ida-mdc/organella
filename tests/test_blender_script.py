"""geometry_to_blender.py decodes the geometry file's meshes on its own, inside Blender: it must read what the package writes."""
import importlib.util
import sys
import types
from pathlib import Path

import numpy as np
import pytest

from organella.geometry.payloads import decode_quantised, ellipsoid_payload, quantised_payload


@pytest.fixture(scope="module")
def script():
    sys.modules.setdefault("bpy", types.ModuleType("bpy"))      # the script imports Blender's module; only its decoder is used here
    spec = importlib.util.spec_from_file_location("geometry_to_blender", Path(__file__).resolve().parent.parent / "geometry_to_blender.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("count", [40, 70_000])      # the indices are 2 bytes up to 65,535 vertices, 4 above
def test_the_script_reads_the_meshes_the_package_writes(script, count):
    rng = np.random.default_rng(0)
    vertices = rng.uniform(0, 3, (count, 3)).astype(np.float32)
    faces = rng.integers(0, count, (count, 3)).astype(np.uint32)
    payload = quantised_payload(vertices, faces)
    got_vertices, got_faces = script.decode_mesh(payload)
    want_vertices, want_faces = decode_quantised(payload)
    np.testing.assert_allclose(got_vertices, want_vertices, atol=1e-6)
    np.testing.assert_array_equal(got_faces, want_faces)


def test_the_script_leaves_an_ellipsoid_alone(script):
    assert script.decode_mesh(ellipsoid_payload((1, 2, 3), (1, 1, 1), (1, 0, 0, 0, 1, 0, 0, 0, 1))) == (None, None)


# --- the whole script, in Blender -----------------------------------------------------------------------------------------------
# Needs a Python with Blender's ``bpy`` module (pip install bpy, Python 3.11 for Blender 4.5 to 5.0) and pandas, pyarrow: set ORGANELLA_BPY_PYTHON to it.
import json
import os
import subprocess

from organella.geometry.file import write_parquet
from organella.geometry.payloads import tube_payload

needs_blender = pytest.mark.skipif(not os.environ.get("ORGANELLA_BPY_PYTHON"), reason="set ORGANELLA_BPY_PYTHON to a Python with bpy, pandas and pyarrow")

CUBE = np.array([[x, y, z] for z in (0, 1) for y in (0, 1) for x in (0, 1)], np.float32)
CUBE_FACES = np.array([[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]], np.uint32)


def _mesh(scale, at):
    return quantised_payload((CUBE * scale + at).astype(np.float32), CUBE_FACES)


def _turned(degrees):
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    return (c, s, 0, -s, c, 0, 0, 0, 1)


def _row(cell, entity, row_type, kind, payload):
    return {"object_id": cell, "group_id": "g", "entity_name": entity, "entity_kind": "mask" if row_type == "file" else "label", "row_type": row_type,
            "label_id": None if row_type == "file" else 1, "spatial_dims": 3, "surface_kind": kind, "surface": payload}


def _tube(points_xyz, edges, radii):
    return tube_payload(np.asarray(points_xyz, np.float32)[:, ::-1], np.asarray(edges), np.asarray(radii, np.float32))


STRAIGHT = _tube([[0, 0, 0], [3, 0, 0], [6, 0, 0], [9, 0, 0]], [[0, 1], [1, 2], [2, 3]], [0.4, 0.4, 0.4, 0.4])
BRANCHED = _tube([[0, 0, 0], [2, 0, 0], [4, 1, 0], [4, -1, 1], [2, 2, 2]], [[0, 1], [1, 2], [1, 3], [2, 4]], [0.3, 0.3, 0.25, 0.2, 0.2])
ELLIPSOIDS = [((1, 2, 3), (4, 2, 1), (1, 0, 0, 0, 1, 0, 0, 0, 1)), ((6, 6, 6), (3, 2, 2), _turned(30))]


def _obj_arrays(path):
    vertices, faces = [], []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if line.startswith("v "):
            vertices.append([float(v) for v in line.split()[1:4]])
        elif line.startswith("f "):
            faces.append([int(v.split("/")[0]) - 1 for v in line.split()[1:]])
    return np.array(vertices), np.array(faces)


def _signed_volume(vertices, faces):
    a, b, c = (vertices[faces[:, i]] for i in range(3))
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6.0)


@pytest.fixture(scope="module")
def mixed_geometry(tmp_path_factory):
    """Two cells whose structures hold meshes, ellipsoids and tubes, alone and together, and a whole-structure mask."""
    folder = tmp_path_factory.mktemp("mixed")
    first = ([_row("c1", "organelle", "instance", "mesh", _mesh(1.0, (0, 0, 0))), _row("c1", "organelle", "instance", "mesh", _mesh(2.0, (5, 5, 5))),
              _row("c1", "organelle", "instance", "mesh", _mesh(0.5, (9, 1, 2)))]
             + [_row("c1", "organelle", "instance", "ellipsoid", ellipsoid_payload(*e)) for e in ELLIPSOIDS]
             + [_row("c1", "organelle", "instance", "tube", STRAIGHT), _row("c1", "organelle", "instance", "tube", BRANCHED)]
             + [_row("c1", "granule", "instance", "ellipsoid", ellipsoid_payload(*e)) for e in ELLIPSOIDS]
             + [_row("c1", "wall", "file", "mesh", _mesh(10.0, (-1, -1, -1)))]
             + [{**_row("c1", None, "contact", None, None), "entity_a": "organelle", "entity_b": "organelle"}])
    second = [_row("c2", "organelle", "instance", "mesh", _mesh(1.0, (0, 0, 0))), _row("c2", "organelle", "instance", "tube", STRAIGHT)]
    paths = {"c1": write_parquet(folder / "c1" / "geometry.parquet", first), "c2": write_parquet(folder / "c2" / "geometry.parquet", second)}
    return paths


def _run_blender(geometry, work):
    run = subprocess.run([os.environ["ORGANELLA_BPY_PYTHON"], str(Path(__file__).resolve().parent / "blender_roundtrip.py"), str(geometry), str(work)],
                         capture_output=True, text=True, timeout=300)
    assert run.returncode == 0, run.stdout[-1500:] + run.stderr[-1500:]
    return run.stdout, json.loads((work / "summary.json").read_text())


@needs_blender
def test_the_scene_has_the_objects_and_shapes_the_geometry_file_holds(script, mixed_geometry, tmp_path):
    out, scene = _run_blender(mixed_geometry["c1"], tmp_path)
    assert [o["name"] for o in scene] == ["c1_granule_labels", "c1_organelle_labels", "c1_wall_mask"], out
    by_name = {o["name"]: o for o in scene}
    assert {k: by_name["c1_organelle_labels"][k] for k in ("organella_n_mesh", "organella_n_ellipsoid", "organella_n_tube")} == {"organella_n_mesh": 3, "organella_n_ellipsoid": 2, "organella_n_tube": 2}
    assert by_name["c1_granule_labels"]["organella_n_ellipsoid"] == 2 and by_name["c1_granule_labels"]["organella_n_mesh"] == 0
    assert by_name["c1_wall_mask"]["organella_n_mesh"] == 1
    assert all(o["collection"] == ["c1"] and o["material"] for o in scene)
    assert "Imported 3 objects" in out
    # What came out of Blender holds every surface that went in: the triangles of each, laid end to end.
    import polars as pl
    wanted = {"organelle": [], "granule": [], "wall": []}
    for r in pl.read_parquet(mixed_geometry["c1"]).filter(pl.col("surface").is_not_null()).iter_rows(named=True):
        wanted[r["entity_name"]].append(script.shape_of(r["surface_kind"], r["surface"]))
    for name, key in (("c1_organelle_labels", "organelle"), ("c1_granule_labels", "granule"), ("c1_wall_mask", "wall")):
        vertices, faces = _obj_arrays(tmp_path / f"{name}.obj")
        assert len(vertices) == sum(len(v) for v, _ in wanted[key]) and len(faces) == sum(len(f) for _, f in wanted[key]), name


@needs_blender
def test_the_meshes_come_out_where_they_went_in(script, mixed_geometry, tmp_path):
    """A structure of meshes only: the same vertices (Blender's Z is the file's Y), the same triangles, wound to face outwards."""
    _, scene = _run_blender(mixed_geometry["c1"], tmp_path)
    vertices, faces = _obj_arrays(tmp_path / "c1_wall_mask.obj")
    want_vertices, want_faces = decode_quantised(_mesh(10.0, (-1, -1, -1)))
    np.testing.assert_allclose(vertices[:, [0, 2, 1]], want_vertices, atol=1e-5)          # undo the swap of Y and Z
    assert sorted(map(tuple, np.sort(faces, axis=1))) == sorted(map(tuple, np.sort(want_faces, axis=1)))
    assert _signed_volume(vertices, faces) == pytest.approx(10.0 ** 3, rel=1e-4)             # positive: the shape is not inside out


@needs_blender
def test_ellipsoids_have_their_volume_and_extent_and_tubes_their_radius(script, mixed_geometry, tmp_path):
    _run_blender(mixed_geometry["c1"], tmp_path)
    vertices, faces = _obj_arrays(tmp_path / "c1_granule_labels.obj")
    volume = sum(4 / 3 * np.pi * np.prod(np.array(d) / 2) for _, d, _ in ELLIPSOIDS)
    assert _signed_volume(vertices, faces) == pytest.approx(volume, rel=0.01)                  # outward, and the right size
    one = len(vertices) // 2
    for k, (centre, diameters, axes) in enumerate(ELLIPSOIDS):
        part = vertices[k * one:(k + 1) * one][:, [0, 2, 1]]
        radii, rows = np.array(diameters) / 2, np.array(axes).reshape(3, 3)
        np.testing.assert_allclose(part.mean(axis=0), centre, atol=0.05 * radii.max())
        half_extent = np.sqrt(((rows * radii[:, None]) ** 2).sum(axis=0))                      # of an ellipsoid along x, y and z
        np.testing.assert_allclose(part.max(axis=0) - part.min(axis=0), 2 * half_extent, rtol=0.01)
    # The tubes: every vertex of the straight one lies at its radius from the line, and its length is the line's.
    _, scene = _run_blender(mixed_geometry["c2"], tmp_path / "c2")
    vertices, _ = _obj_arrays(tmp_path / "c2" / "c2_organelle_labels.obj")
    mesh_vertices = len(decode_quantised(_mesh(1.0, (0, 0, 0)))[0])
    tube = vertices[mesh_vertices:][:, [0, 2, 1]]
    rings = tube[:4 * script.TUBE_SIDES]
    np.testing.assert_allclose(np.hypot(rings[:, 1], rings[:, 2]), 0.4, atol=1e-3)
    assert rings[:, 0].min() == pytest.approx(0.0, abs=1e-3) and rings[:, 0].max() == pytest.approx(9.0, abs=1e-3)
    assert tube[:, 0].min() == pytest.approx(-0.4, abs=1e-3) and tube[:, 0].max() == pytest.approx(9.4, abs=1e-3)      # the end caps


@needs_blender
def test_a_cell_the_package_measured_becomes_a_scene_with_all_its_surfaces(synthetic_reports, tmp_path):
    """The synthetic cell mixes the kinds on its own: granules as meshes and ellipsoids, mitochondria as meshes and a tube, whole-structure masks."""
    import polars as pl
    report = synthetic_reports["3d"]
    geometry = sorted((report.parent / f"{report.stem}_meshes").glob("*/geometry.parquet"))[0]
    rows = pl.read_parquet(geometry, columns=["object_id", "entity_name", "row_type", "surface_kind", "surface"]).filter(pl.col("surface").is_not_null())
    assert {"mesh", "ellipsoid", "tube"} <= set(rows["surface_kind"])
    out, scene = _run_blender(geometry, tmp_path)
    cell = rows["object_id"][0]
    expected = {}
    for (entity, row_type), group in rows.group_by(["entity_name", "row_type"]):
        counts = group["surface_kind"].value_counts()
        expected[f"{cell}_{entity}_{'mask' if row_type == 'file' else 'labels'}"] = {f"organella_n_{k}": n for k, n in zip(counts["surface_kind"], counts["count"])}
    assert {o["name"] for o in scene} == set(expected), out
    for o in scene:
        for kind in ("mesh", "ellipsoid", "tube"):
            assert o[f"organella_n_{kind}"] == expected[o["name"]].get(f"organella_n_{kind}", 0), (o["name"], kind)
        vertices, faces = _obj_arrays(tmp_path / o["obj"])
        assert len(vertices) and len(faces) and faces.max() < len(vertices)
