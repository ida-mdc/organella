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
