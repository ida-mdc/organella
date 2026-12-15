import hashlib
import json
import os
import shutil
import struct
import zipfile
from pathlib import Path

import DracoPy
import numpy as np
import polars as pl
import pytest
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from skimage.measure import marching_cubes

from organella.geometry import levels as mesh_levels
from organella.geometry import multires
from organella.geometry.archive import INDEX_NAME, read_3tz, write_3tz
from organella.geometry.payloads import quantised_payload
from organella.geometry.tileset import FEATURE_ID_ATTRIBUTE
from organella.geometry.tileset import glb as tileset_glb


def read_glb(data: bytes):
    """A tile as µm x, y, z vertices and triangles."""
    return _draco_of(data)[0:2]


def read_glb_ids(data: bytes):
    """The instance id of each vertex of a tile, or None for a tile written without ids."""
    return _draco_of(data)[2]


def _draco_of(data: bytes):
    json_length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_length])
    start = 20 + json_length + 8
    view = doc["bufferViews"][0]
    mesh = DracoPy.decode(data[start + view["byteOffset"]:start + view["byteOffset"] + view["byteLength"]])
    points = np.asarray(mesh.points, dtype=np.float32)
    ids = (np.asarray(mesh.get_attribute_by_unique_id(FEATURE_ID_ATTRIBUTE)["data"]).ravel().astype(np.int64)
           if "EXT_mesh_features" in doc["extensionsUsed"] else None)
    return np.column_stack([points[:, 0], -points[:, 2], points[:, 1]]), np.asarray(mesh.faces, dtype=np.uint32), ids


def blob_mesh(size=56):
    """A bumpy closed surface of tens of thousands of vertices, in µm."""
    grid = np.mgrid[-1:1:size * 1j, -1:1:size * 1j, -1:1:size * 1j]
    field = np.sqrt((grid ** 2).sum(axis=0)) - 0.6 - 0.1 * np.sin(6 * grid[0]) * np.cos(5 * grid[1])
    vertices, faces, _, _ = marching_cubes(field, level=0.0)
    return (vertices * 0.2).astype(np.float32), faces.astype(np.int64)


@pytest.fixture(scope="module")
def mesh():
    return blob_mesh()


def test_area_and_pieces_of_a_triangle_mesh():
    xyz = np.array([[0, 0, 0], [2, 0, 0], [0, 2, 0], [5, 5, 5], [6, 5, 5], [5, 6, 5], [9, 9, 9]], np.float32)   # the last vertex is in no face
    faces = np.array([[0, 1, 2], [3, 4, 5]])
    assert mesh_levels.area(xyz, faces) == pytest.approx(2.0 + 0.5)
    assert mesh_levels.pieces(xyz, faces) == 2          # a vertex no face uses is not a piece


VALIDATOR = Path(__file__).resolve().parents[2] / "viewer" / "checks" / "node_modules" / ".bin" / "3d-tiles-validator"
if not (shutil.which("node") and VALIDATOR.exists()) and os.environ.get("CI"):
    raise RuntimeError("the tileset test needs node and `npm ci` in viewer/checks")


def sheet_mesh():
    """A wavy sheet two voxels thick with holes in it, like ER: closed, but its two sides are a voxel or two apart."""
    grid = np.mgrid[0:100, 0:100, 0:36].astype(np.float32)
    middle = 16 + 6 * np.sin(grid[0] / 7) * np.cos(grid[1] / 9)
    holes = ndimage.gaussian_filter(np.random.default_rng(2).normal(size=(100, 100, 36)).astype(np.float32), 4) > -0.012
    band = (np.abs(grid[2] - middle) < 1.4) & holes
    vertices, faces, _, _ = marching_cubes(ndimage.gaussian_filter(band.astype(np.float32), 0.7), level=0.5)
    return (vertices * 0.02).astype(np.float32), faces.astype(np.int64)


def pieces(xyz, faces):
    n = len(xyz)
    graph = coo_matrix((np.ones(len(faces) * 3), (np.r_[faces[:, 0], faces[:, 1], faces[:, 2]], np.r_[faces[:, 1], faces[:, 2], faces[:, 0]])), shape=(n, n))
    labels = connected_components(graph, directed=False)[1]
    return len(np.unique(labels[np.unique(faces)]))


def test_archive_is_indexed_zip_and_repeatable(tmp_path):
    files = {"0_0_0_0.glb": b"a" * 5000, "tileset.json": b"{}", "1_0_0_0.glb": b"b" * 300, "1_0_1_0.glb": b""}
    write_3tz(tmp_path / "one.3tz", files)
    write_3tz(tmp_path / "two.3tz", dict(reversed(list(files.items()))))
    assert (tmp_path / "one.3tz").read_bytes() == (tmp_path / "two.3tz").read_bytes()
    assert read_3tz(tmp_path / "one.3tz") == files
    with zipfile.ZipFile(tmp_path / "one.3tz") as archive:
        assert [i.compress_type for i in archive.infolist()] == [zipfile.ZIP_STORED] * 5
        assert archive.namelist()[0] == "tileset.json" and archive.namelist()[-1] == INDEX_NAME
        index = archive.read(INDEX_NAME)
    records = [(index[i:i + 16], struct.unpack("<Q", index[i + 16:i + 24])[0]) for i in range(0, len(index), 24)]
    keys = [(int.from_bytes(h[:8], "little"), int.from_bytes(h[8:], "little")) for h, _ in records]
    assert keys == sorted(keys) and len(records) == 4
    raw = (tmp_path / "one.3tz").read_bytes()
    for digest, offset in records:
        assert raw[offset:offset + 4] == b"PK\x03\x04"                       # each offset is a local file header
        name_length = struct.unpack("<H", raw[offset + 26:offset + 28])[0]
        assert hashlib.md5(raw[offset + 30:offset + 30 + name_length]).digest() == digest
    with pytest.raises(ValueError):
        write_3tz(tmp_path / "bad.3tz", {"0_0_0_0.glb": b"x"})


def test_a_tileset_named_outside_the_object_folder_is_not_read_or_written(tmp_path):
    folder = tmp_path / "object"
    folder.mkdir()
    xyz, faces = blob_mesh(30)
    rows = [{"object_id": "a", "entity_name": "er", "row_type": "instance", "label_id": 1, "surface_kind": "mesh",
             "multires": json.dumps({"tileset": "../elsewhere.3tz", "id": 0}).encode(), "surface": quantised_payload(xyz, faces.astype(np.uint32))}]
    pl.DataFrame(rows).write_parquet(folder / "geometry.parquet")
    with pytest.raises(ValueError, match="outside its folder"):
        multires.add_merged_levels(folder)
    assert not (tmp_path / "elsewhere.3tz").exists()


def test_merged_levels_keep_the_biggest_instances(monkeypatch):
    """An instance already about as small as its share is not simplified further and must stay in every level: the biggest were dropped."""
    def sphere(radius, centre, rings):
        theta, phi = np.meshgrid(np.linspace(0.1, np.pi - 0.1, rings), np.linspace(0, 2 * np.pi, 2 * rings, endpoint=False), indexing="ij")
        x = np.stack([np.sin(theta) * np.cos(phi), np.sin(theta) * np.sin(phi), np.cos(theta)], axis=-1).reshape(-1, 3) * radius + centre
        idx = np.arange(rings * 2 * rings).reshape(rings, 2 * rings)
        a, b = idx[:-1], idx[1:]
        a2, b2 = np.roll(a, -1, axis=1), np.roll(b, -1, axis=1)
        f = np.concatenate([np.stack([a, b, a2], -1).reshape(-1, 3), np.stack([a2, b, b2], -1).reshape(-1, 3)])
        return x.astype(np.float32), f
    meshes = [sphere(3.0, np.array([20.0 * i, 0, 0]), 9) for i in range(6)] + [sphere(0.3, np.array([0, 20.0 + 2 * i, 0]), 6) for i in range(60)]
    seen = []
    real = mesh_levels._fragments
    monkeypatch.setattr(mesh_levels, "_fragments", lambda xyz, faces, origin, side, ids, error: (seen.append(set(ids.tolist())), real(xyz, faces, origin, side, ids, error))[1])
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 10)
    mesh_levels.merged_levels(meshes, np.zeros(3), 10.0, 0, 2.0)       # the biggest are 6 across: no more than four times this error, so an ellipsoid may stand in
    assert seen
    for ids in seen:
        assert set(range(6)) <= ids


def test_a_network_of_sheets_is_not_replaced_by_an_ellipsoid_but_a_blob_is(monkeypatch):
    xyz, faces = sheet_mesh()
    blob_xyz, blob_faces = blob_mesh()
    assert not mesh_levels._stands_in(xyz, mesh_levels.proxy(xyz, 42))               # sheets that fill an ellipsoid are not a picture of it
    assert mesh_levels._stands_in(blob_xyz, mesh_levels.proxy(blob_xyz, 42))
    monkeypatch.setattr(mesh_levels, "_simplified", lambda xyz, faces, vertices: (xyz, faces))              # a simplifier that makes no progress
    kept = mesh_levels._reduced(xyz, faces, 200)
    assert kept is not None and len(kept[0]) == len(xyz)                              # the sheets stay as they are
    stand_in = mesh_levels._reduced(blob_xyz, blob_faces, 100)
    assert stand_in is not None and len(stand_in[0]) == 42                           # the blob gets its ellipsoid


def test_pieces_too_small_to_be_seen_are_left_out_and_an_instance_of_nothing_else_is_too():
    xyz, faces = blob_mesh(14)
    far = xyz * 0.05 + np.array([9.0, 0, 0], dtype=np.float32)
    both_xyz, both_faces = np.concatenate([xyz, far]), np.concatenate([faces, faces + len(xyz)])
    kept_xyz, kept_faces = mesh_levels.cull_pieces(both_xyz, both_faces, 0.5)
    assert mesh_levels.pieces(kept_xyz, kept_faces) == 1 and len(kept_faces) == len(faces) and kept_faces.max() < len(kept_xyz)
    assert mesh_levels.cull_pieces(both_xyz, both_faces, 0.0)[1] is both_faces                # an error of nothing leaves everything
    assert mesh_levels.cull_pieces(xyz, faces, 1e6) is None                                    # nothing big enough is left
    assert mesh_levels._reduced(xyz, faces, 100, cull=1e6) is None


def test_a_level_leaves_out_small_pieces_smallest_first_but_never_most_of_the_surface():
    xyz, faces = blob_mesh(14)
    small = [(xyz * 0.1 + np.array([3.0 * k, 0, 0], dtype=np.float32), faces) for k in range(1, 40)]   # 39 small blobs
    big = (xyz, faces)
    meshes = [big, *small]
    area_big, area_small = mesh_levels.area(*big), mesh_levels.area(*small[0])
    assert 39 * area_small > 0.1 * (area_big + 39 * area_small)                                       # together they are over a tenth
    limit = mesh_levels.cull_extent(meshes, 1e6)
    assert 0 < limit < 1e6                                                                             # not all of them go
    gone = sum(1 for x, f in small if mesh_levels.cull_pieces(x, f, limit) is None)
    assert 0 < gone < 39
    assert gone * area_small <= 0.1 * (area_big + 39 * area_small)                                    # and the surface that goes is a tenth at most
    assert mesh_levels.cull_pieces(*big, limit)[1] is big[1]                                           # the big one stays whole
    assert mesh_levels.cull_extent(meshes, 0.0) == 0.0                                                # an error of nothing leaves everything
    one = mesh_levels.cull_extent([big, small[0]], 1e6)
    assert one > 0 and mesh_levels.cull_pieces(*small[0], one) is None                                # one small piece under a tenth does go


def test_a_level_that_keeps_a_sliver_of_the_one_below_ends_the_ladder(monkeypatch):
    xyz, faces = blob_mesh(14)
    meshes = [(xyz + np.array([4.0 * k, 0, 0], dtype=np.float32), faces) for k in range(10)]
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 10)
    monkeypatch.setattr(mesh_levels, "_reduced", lambda xyz, faces, vertices, cull=0.0, may_be_ellipsoid=True: mesh_levels.proxy(xyz, 12))
    assert mesh_levels.merged_levels(meshes, np.zeros(3), 10.0, 0, 0.1) == []      # ten icosahedra are a hundredth of ten blobs


def test_a_piece_that_may_not_be_an_ellipsoid_keeps_its_surface():
    xyz, faces = blob_mesh(14)
    assert len(mesh_levels._reduced(xyz, faces, 42)[0]) == 42                           # a blob of 42 vertices' share is an ellipsoid
    assert len(mesh_levels._reduced(xyz, faces, 42, may_be_ellipsoid=False)[0]) == len(xyz)     # unless it may not be one: then it stays as it is


def test_ladder_problems_name_each_way_a_ladder_goes_wrong():
    assert mesh_levels.ladder_problems([1000, 250, 70], [0.1, 0.2, 0.5]) == []
    assert mesh_levels.ladder_problems([1000, 1100, 700], [0.1, 0.1, 0.5]) == []                       # a level repeated, its seams counted twice
    assert len(mesh_levels.ladder_problems([425000, 733], [0.16, 2.6])) == 1                           # 1/580 of the level below
    assert len(mesh_levels.ladder_problems([1000, 2000], [0.1, 0.2])) == 1                             # a coarser level that is bigger
    assert len(mesh_levels.ladder_problems([1000, 250], [0.2, 0.1])) == 1                              # a coarser level that is more exact


def test_a_masks_level_that_keeps_a_fraction_of_its_surface_is_found_and_dropped(tmp_path, monkeypatch):
    xyz, faces = blob_mesh(14)
    thin = (xyz * 0.3, faces)                                                      # a level with a tenth of the surface
    full = (xyz * 0.9, faces)
    glbs = lambda *levels: {f"{k}_0_0_0.glb": tileset_glb(*m) for k, m in enumerate(levels)}  # noqa: E731
    assert multires.thin_level(glbs((xyz, faces), thin)) == 1
    assert multires.thin_level(glbs((xyz, faces), full)) is None                   # most of the surface is kept
    assert multires.thin_level(glbs((xyz, faces), full, thin)) == 2                # the first that is thin, not the last
    monkeypatch.setattr(multires, "MASK_THINNED_VERTICES", 10)                     # a mask too big to start from may keep a thin level
    assert multires.thin_level(glbs((xyz, faces), thin)) is None
