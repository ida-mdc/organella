import hashlib
import json
import os
import shutil
import struct
import subprocess
import zipfile
from pathlib import Path

import dask.array as da
import DracoPy
import numpy as np
import polars as pl
import pytest
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from skimage.measure import marching_cubes
from test_geometry import OneSample

from organella.core import Kind, Sample, Structure, VoxelSize
from organella.core.settings import Settings, parse_geometry_as
from organella.geometry import levels as mesh_levels
from organella.geometry import multires
from organella.geometry.archive import EXTENSION as ARCHIVE_EXTENSION
from organella.geometry.archive import INDEX_NAME, read_3tz, write_3tz
from organella.geometry.payloads import decode_quantised, payload_counts, quantised_payload
from organella.geometry.surfaces import generate_mesh_levels
from organella.geometry.tileset import FEATURE_ID_ATTRIBUTE, write_tileset
from organella.geometry.tileset import glb as tileset_glb
from organella.geometry.writer import FILENAME, GeometryWriter
from organella.plugins.registry import metrics
from organella.report.sink import ParquetSink
from organella.run.process import process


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


def build_levels(xyz, faces, fragment_vertices=mesh_levels.FRAGMENT_VERTICES, error_share=None, **options):
    """One mesh's levels as fragments, every one of them unless ``error_share`` says where to stop, and the surface the geometry
    file keeps for it."""
    ladder, stored = mesh_levels.level_meshes(xyz, faces, **options)
    return mesh_levels.cut_levels([ladder], fragment_vertices, error_share), stored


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


def test_big_mesh_gets_coarser_levels(mesh):
    xyz, faces = mesh
    levels, (coarse_xyz, _) = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    counts = [sum(f.vertices for f in level.fragments) for level in levels]
    assert len(levels) >= 3 and counts == sorted(counts, reverse=True)
    errors = [level.error_phys for level in levels]
    assert errors == sorted(errors) and errors[-1] > errors[0]      # coarser means a longer edge
    assert len(coarse_xyz) < len(xyz) / 4
    assert len(levels[-1].fragments) < len(levels[0].fragments)     # a coarser level is cut into fewer, wider cells


def test_grids_are_nested(mesh):
    xyz, faces = mesh
    levels, _ = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    assert len({level.origin for level in levels}) == 1
    for finer, coarser in zip(levels, levels[1:]):
        assert coarser.cell_edge[0] == pytest.approx(2 * finer.cell_edge[0])
    # A level's triangles are its own after decimation, so what nests is the grid: the cell of a coarse fragment is
    # the cell of its eight children, whichever of them hold anything.
    for level in levels[1:]:
        for fragment in level.fragments:
            assert all(c >= 0 for c in fragment.cell)
    finest, next_level = levels[0], levels[1]
    parents = {tuple(c // 2 for c in f.cell) for f in finest.fragments}
    assert len(parents) <= len(finest.fragments) and parents & {f.cell for f in next_level.fragments}


def test_fragments_make_the_whole_surface(mesh):
    xyz, faces = mesh
    levels, _ = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    finest = levels[0]
    assert len(finest.fragments) > 4
    assert sum(f.triangles for f in finest.fragments) == len(faces)          # every triangle in exactly one fragment
    area = 0.0
    for fragment in finest.fragments:
        vertices, tri = read_glb(fragment.tile)
        assert abs(len(vertices) - fragment.vertices) <= 3 and len(tri) == fragment.triangles and tri.max() < len(vertices)
        corners = vertices[tri]
        area += 0.5 * np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1).sum()
    whole = 0.5 * np.linalg.norm(np.cross(xyz[faces][:, 1] - xyz[faces][:, 0], xyz[faces][:, 2] - xyz[faces][:, 0]), axis=1).sum()
    assert area == pytest.approx(whole, rel=1e-3)


def test_tileset_holds_each_fragment_once(mesh, tmp_path):
    xyz, faces = mesh
    levels, _ = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    write_tileset(tmp_path, levels)
    top = json.loads((tmp_path / "tileset.json").read_text())["root"]
    seen, stack = [], [top]
    while stack:
        tile = stack.pop()
        stack += tile.get("children", [])
        seen += [tile["content"]["uri"]] if "content" in tile else []
        for child in tile.get("children", []):
            assert child["geometricError"] <= tile["geometricError"]        # a tile always splits into finer ones
    assert sorted(seen) == sorted(p.name for p in tmp_path.glob("*.glb")) and len(seen) == sum(len(l.fragments) for l in levels)
    first = levels[0].fragments[3]
    vertices, tri = read_glb((tmp_path / f"0_{'_'.join(map(str, first.cell))}.glb").read_bytes())
    origin, side = np.array(levels[0].origin), levels[0].cell_edge[0]
    centroids = vertices[tri].mean(axis=1)
    cell = np.array(first.cell)
    assert np.all(centroids >= origin + cell * side - 2e-3) and np.all(centroids <= origin + (cell + 1) * side + 2e-3)


def test_a_tileset_says_how_many_vertices_each_level_has_and_an_old_one_is_given_them(mesh, tmp_path):
    xyz, faces = mesh
    levels, _ = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    folder = tmp_path / multires.DIRNAME
    write_tileset(folder / f"a{ARCHIVE_EXTENSION}", levels)
    files = read_3tz(folder / f"a{ARCHIVE_EXTENSION}")
    said = json.loads(files["tileset.json"])["asset"]["extras"]["level_vertices"]
    read = [sum(len(read_glb(files[f"{l}_{'_'.join(map(str, f.cell))}.glb"])[0]) for f in level.fragments) for l, level in enumerate(levels)]
    assert said == read and len(said) == len(levels)
    # A tileset written before the counts were kept has none until they are added, which changes nothing else and only once.
    described = json.loads(files["tileset.json"])
    del described["asset"]["extras"]["level_vertices"]
    write_3tz(folder / f"a{ARCHIVE_EXTENSION}", {**files, "tileset.json": json.dumps(described).encode()})
    assert multires.add_level_counts(tmp_path) == 1 and multires.add_level_counts(tmp_path) == 0
    after = read_3tz(folder / f"a{ARCHIVE_EXTENSION}")
    assert json.loads(after["tileset.json"])["asset"]["extras"]["level_vertices"] == said
    assert {k: v for k, v in after.items() if k != "tileset.json"} == {k: v for k, v in files.items() if k != "tileset.json"}


VALIDATOR = Path(__file__).resolve().parents[2] / "viewer" / "checks" / "node_modules" / ".bin" / "3d-tiles-validator"
if not (shutil.which("node") and VALIDATOR.exists()) and os.environ.get("CI"):
    raise RuntimeError("the tileset test needs node and `npm ci` in viewer/checks")


@pytest.mark.skipif(not (shutil.which("node") and VALIDATOR.exists()), reason="needs node and `npm ci` in viewer/checks")
def test_tileset_passes_validator(mesh, tmp_path):
    xyz, faces = mesh
    ladders = [mesh_levels.level_meshes(xyz + shift, faces, coarsest_vertices=300)[0] for shift in (0.0, 3.0)]
    write_tileset(tmp_path, mesh_levels.cut_levels(ladders, 400))
    run = subprocess.run([str(VALIDATOR), "--tilesetFile", str(tmp_path / "tileset.json")], capture_output=True, text=True, timeout=300)
    report = json.loads(run.stdout[run.stdout.index("{"):run.stdout.rindex("}") + 1])
    problems = [i["message"] for i in report["issues"] if i["severity"] in ("ERROR", "WARNING")]
    assert run.returncode == 0 and report["numErrors"] == 0 and report["numWarnings"] == 0, problems


def test_too_coarse_levels_are_not_cut(mesh):
    xyz, faces = mesh
    ladder, _ = mesh_levels.level_meshes(xyz, faces, coarsest_vertices=300)
    everything = mesh_levels.cut_levels([ladder], 400, error_share=None)
    extent = float((xyz.max(axis=0) - xyz.min(axis=0)).max())
    assert len(everything) >= 4 and everything[-1].error_phys > 0.01 * extent
    limited = mesh_levels.cut_levels([ladder], 400)
    assert 2 <= len(limited) < len(everything)
    assert all(level.error_phys <= 0.01 * extent for level in limited[2:])
    assert [l.error_phys for l in limited] == [l.error_phys for l in everything[:len(limited)]]      # the same levels, only fewer
    assert len(mesh_levels.cut_levels([ladder], 400, error_share=1e-9)) == 2


def test_instances_share_one_tileset(mesh, tmp_path):
    xyz, faces = mesh
    rows = [{"object_id": "a", "entity_name": "er", "row_type": "instance", "label_id": label, "surface_kind": "mesh",
             "surface": quantised_payload(xyz + shift, faces.astype(np.uint32))} for label, shift in ((7, 0.0), (9, 3.0))]
    rows.append({"object_id": "a", "entity_name": "er", "entity_kind": "mask", "row_type": "mask", "label_id": 0, "surface_kind": "mesh",
                 "surface": rows[0]["surface"]})
    assert multires.give_levels(rows, tmp_path, min_vertices=5000, fragment_vertices=400, coarsest_vertices=300) == 3
    first, second, mask = (json.loads(row["multires"]) for row in rows)
    assert first["tileset"] == second["tileset"] != mask["tileset"]
    assert (first["id"], second["id"], first["count"]) == (0, 1, 2) and (mask["id"], mask["count"]) == (0, 1)
    assert np.allclose(np.array(second["centre"]) - np.array(first["centre"]), 3.0, atol=1e-2)      # each row has its own sphere
    assert first["tileset_radius"] > first["radius"]                                                   # the tileset's holds both
    seen = set()
    assert first["tileset"].endswith(".3tz")
    for name, tile in read_3tz(tmp_path / first["tileset"]).items():
        if not name.endswith(".glb"):
            continue
        ids = read_glb_ids(tile)
        assert len(ids) == len(read_glb(tile)[0])
        seen |= set(ids.tolist())
    assert seen == {0, 1}
    assert {p.name for p in (tmp_path / multires.DIRNAME).iterdir()} == {"er.3tz", "er_mask.3tz"}


def test_run_writes_levels_unless_off(tmp_path):

    z, y, x = np.indices((70, 70, 70))
    ball = ((z - 35) ** 2 + (y - 35) ** 2 + (x - 35) ** 2 <= 30 ** 2) * (1 + 0.15 * np.sin(z / 2.0) * np.cos(y / 2.5) > 0)
    labels = ball.astype(np.uint16)
    sample = Sample("blob", None, VoxelSize((0.1, 0.1, 0.1)), {"m": Structure("m", Kind.LABEL, da.from_array(labels, chunks=35))}, None)
    for name, minimum in (("on", 3000), ("off", 0)):
        settings = Settings(reach=0.5, chunk_edge=35, contacts=False, geometry_as=parse_geometry_as("m=mesh"),
                            mesh_target_reduction=0.0, multires_min_vertices=minimum, multires_fragment_vertices=1500)
        assert process(OneSample(sample), metrics(), ParquetSink(tmp_path / f"{name}.parquet"), settings, GeometryWriter(tmp_path / name)) == {}
        rows = pl.read_parquet(tmp_path / name / "blob" / FILENAME).filter(pl.col("row_type") == "instance").to_dicts()
        assert len(rows) == 1
        if minimum:
            assert (tmp_path / name / "blob" / json.loads(rows[0]["multires"])["tileset"]).is_file()
            assert payload_counts(rows[0]["surface"])[0] < 3000
        else:
            assert rows[0]["multires"] is None and not (tmp_path / name / "blob" / multires.DIRNAME).exists()


def test_stalled_simplifier_ends_levels(monkeypatch, mesh):
    xyz, faces = mesh
    monkeypatch.setattr(mesh_levels, "decimated", lambda x, f, r, **o: (x, f))     # what it does on a network of thin pieces
    levels, (coarse_xyz, coarse_faces) = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    assert len(levels) == 1 and len(coarse_xyz) == len(xyz)       # no coarser level


def test_no_level_has_folded_over_triangles():
    xyz, faces = blob_mesh()
    assert mesh_levels._folded(xyz, faces) < 0.001
    levels, (coarse_xyz, coarse_faces) = build_levels(xyz, faces, fragment_vertices=1500, coarsest_vertices=300)
    assert len(levels) >= 2 and mesh_levels._folded(coarse_xyz, coarse_faces) <= mesh_levels.MAX_FOLDED
    scrambled = np.random.default_rng(0).permutation(len(xyz))      # a mesh whose triangles point every way is folded all over
    assert mesh_levels._folded(xyz, scrambled[faces]) > 0.3


def sheet_mesh():
    """A wavy sheet two voxels thick with holes in it, like ER: closed, but its two sides are a voxel or two apart."""
    grid = np.mgrid[0:100, 0:100, 0:36].astype(np.float32)
    middle = 16 + 6 * np.sin(grid[0] / 7) * np.cos(grid[1] / 9)
    holes = ndimage.gaussian_filter(np.random.default_rng(2).normal(size=(100, 100, 36)).astype(np.float32), 4) > -0.012
    band = (np.abs(grid[2] - middle) < 1.4) & holes
    vertices, faces, _, _ = marching_cubes(ndimage.gaussian_filter(band.astype(np.float32), 0.7), level=0.5)
    return (vertices * 0.02).astype(np.float32), faces.astype(np.int64)


def surface_area(xyz, faces):
    corners = xyz[faces]
    return 0.5 * np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1).sum()


def pieces(xyz, faces):
    n = len(xyz)
    graph = coo_matrix((np.ones(len(faces) * 3), (np.r_[faces[:, 0], faces[:, 1], faces[:, 2]], np.r_[faces[:, 1], faces[:, 2], faces[:, 0]])), shape=(n, n))
    labels = connected_components(graph, directed=False)[1]
    return len(np.unique(labels[np.unique(faces)]))


def test_thin_sheet_levels_are_not_wrecked():
    xyz, faces = sheet_mesh()
    assert len(xyz) > 20_000
    levels, (coarse_xyz, coarse_faces) = build_levels(xyz, faces, fragment_vertices=1500, coarsest_vertices=300)
    assert len(levels) >= 2                                              # it still gets coarser, where it can
    assert surface_area(coarse_xyz, coarse_faces) > 0.7 * surface_area(xyz, faces)   # a sheet merged with its other side loses its area
    assert pieces(coarse_xyz, coarse_faces) <= 1.1 * pieces(xyz, faces) + 5          # and a level never has more pieces than the finest


def sheet_mask():
    """The mask ``sheet_mesh`` is the surface of: a wavy sheet about three voxels thick with holes in it."""
    grid = np.mgrid[0:100, 0:100, 0:36].astype(np.float32)
    middle = 16 + 6 * np.sin(grid[0] / 7) * np.cos(grid[1] / 9)
    holes = ndimage.gaussian_filter(np.random.default_rng(2).normal(size=(100, 100, 36)).astype(np.float32), 4) > -0.012
    return ((np.abs(grid[2] - middle) < 1.4) & holes).transpose(2, 1, 0)


def test_thin_sheet_levels_come_from_field():
    payload, coarser = generate_mesh_levels(sheet_mask(), (0, 0, 0), (0.02,) * 3, coarser=4, coarsest_vertices=500, min_vertices=1000)
    xyz, faces = decode_quantised(payload)
    assert len(coarser) >= 2
    sizes = [len(xyz)] + [len(c[0]) for c in coarser]
    assert all(b < a for a, b in zip(sizes, sizes[1:])) and sizes[-1] < sizes[0] / 8   # each far smaller: decimation could not
    first = surface_area(xyz, faces.astype(np.int64))
    for cx, cf in coarser:                      # none of them lost the sheet or fell apart into more pieces
        assert surface_area(cx, cf.astype(np.int64)) > 0.5 * first
        assert pieces(cx, cf.astype(np.int64)) <= 1.1 * pieces(xyz, faces.astype(np.int64)) + 5
    levels, _ = build_levels(xyz, faces, fragment_vertices=1500, coarsest_vertices=500, coarser=coarser)
    assert len(levels) >= 1 + len(coarser)      # the volume's meshes are the levels after the first


def open_edges(faces):
    """How many edges belong to one triangle only: zero for a closed surface."""
    faces = faces.astype(np.int64)
    edges = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    return int((np.unique(edges, axis=0, return_counts=True)[1] == 1).sum())


def test_full_box_mask_levels_are_closed():
    mask = sheet_mask()
    mask[:, :, 0] = True            # touching the box on every side, as a structure cut off by the volume does
    mask[0], mask[-1], mask[:, 0], mask[:, -1] = True, True, True, True
    payload, coarser = generate_mesh_levels(mask, (0, 0, 0), (0.02,) * 3, coarser=4, coarsest_vertices=500, min_vertices=1000)
    assert len(coarser) >= 2 and open_edges(decode_quantised(payload)[1]) == 0
    assert [open_edges(cf) for _, cf in coarser] == [0] * len(coarser)


def test_a_small_mask_gets_no_coarser_meshes():
    ball = np.zeros((20, 20, 20), bool)
    ball[5:15, 5:15, 5:15] = True
    assert generate_mesh_levels(ball, (0, 0, 0), (0.1,) * 3, coarser=4)[1] == []


def test_stored_surface_is_finest_within_limit(mesh):
    levels, coarsest = build_levels(*mesh, fragment_vertices=1500, coarsest_vertices=300)
    assert len(levels) >= 3
    _, kept = build_levels(*mesh, fragment_vertices=1500, coarsest_vertices=300, stored_vertices=len(mesh[0]) // 3)
    assert len(coarsest[0]) < len(kept[0]) <= len(mesh[0]) // 3      # not the coarsest, and the finest that fits
    assert build_levels(*mesh, fragment_vertices=1500, coarsest_vertices=300, stored_vertices=1)[1][0].shape == coarsest[0].shape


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



def _small_instances(count, tmp_path, monkeypatch, merged_up_to):
    """``count`` separate small closed meshes of one structure, given levels with a union of at most ``merged_up_to`` vertices left unmerged."""
    xyz, faces = blob_mesh(26)
    rows = [{"object_id": "a", "entity_name": "mito", "row_type": "instance", "label_id": k + 1, "surface_kind": "mesh",
             "surface": quantised_payload(xyz + np.array([4.0 * (k % 8), 4.0 * (k // 8), 0.0], dtype=np.float32), faces.astype(np.uint32))}
            for k in range(count)]
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", merged_up_to)
    assert multires.give_levels(rows, tmp_path, min_vertices=1000, fragment_vertices=800, coarsest_vertices=300) == count
    return rows


def _levels_of(archive_path):
    """The vertices of every level of a tileset, finest first, and the instance ids the tiles hold."""
    counts, seen = {}, set()
    for name, tile in read_3tz(archive_path).items():
        if name.endswith(".glb"):
            level = int(name.split("_")[0])
            xyz, _ = read_glb(tile)
            counts[level] = counts.get(level, 0) + len(xyz)
            seen |= set(read_glb_ids(tile).tolist())
    return [counts[k] for k in sorted(counts)], seen


def test_many_small_instances_end_in_a_small_level(tmp_path, monkeypatch):
    rows = _small_instances(48, tmp_path, monkeypatch, merged_up_to=2000)
    counts, seen = _levels_of(tmp_path / json.loads(rows[0]["multires"])["tileset"])
    plain = tmp_path / "plain"
    _small_instances(48, plain, monkeypatch, merged_up_to=10 ** 9)
    plain_counts, _ = _levels_of(plain / json.loads(rows[0]["multires"])["tileset"])
    assert len(counts) > len(plain_counts) and counts[:len(plain_counts)] == plain_counts        # levels are added above the others
    assert all(a > b for a, b in zip(counts[len(plain_counts) - 1:], counts[len(plain_counts):]))
    assert counts[-1] < counts[len(plain_counts) - 1] / 3                                       # and the last is a fraction of the structure
    assert seen <= set(range(48))                                                               # the ids are still the instances'


def test_merged_levels_are_added_to_written_tilesets(tmp_path, monkeypatch):
    rows = _small_instances(48, tmp_path, monkeypatch, merged_up_to=10 ** 9)
    path = tmp_path / json.loads(rows[0]["multires"])["tileset"]
    before = read_3tz(path)
    old = json.loads(before["tileset.json"])
    old["asset"].pop("extras")                                  # a tileset from before the merged levels has no note of them
    before["tileset.json"] = json.dumps(old).encode()
    write_3tz(path, before)
    pl.DataFrame(rows).write_parquet(tmp_path / "geometry.parquet")
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 2000)
    assert multires.add_merged_levels(tmp_path) == 1
    after = read_3tz(path)
    assert all(after[name] == data for name, data in before.items() if name != "tileset.json")          # nothing already there changed
    assert len(after) > len(before)
    described = json.loads(after["tileset.json"])
    assert described["asset"]["extras"]["merged_levels"] >= 1
    uris = []
    stack = [(described["root"], float("inf"))]
    while stack:
        node, parent_error = stack.pop()
        if "content" in node:
            uris.append(node["content"]["uri"])
            assert node["geometricError"] <= parent_error          # a tile has no more error than the one it refines
        stack += [(child, node["geometricError"]) for child in node.get("children", [])]
    assert sorted(uris) == sorted(name for name in after if name.endswith(".glb"))                   # every tile is in the tree once
    assert multires.add_merged_levels(tmp_path) == 0                                                  # a second time changes nothing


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


def test_errors_of_written_tilesets_are_measured(tmp_path, monkeypatch):
    xyz, faces = blob_mesh(30)
    rows = [{"object_id": "a", "entity_name": "er", "row_type": "instance", "label_id": 1, "surface_kind": "mesh",
             "surface": quantised_payload(xyz, faces.astype(np.uint32))}]
    assert multires.give_levels(rows, tmp_path, min_vertices=1000, fragment_vertices=400, coarsest_vertices=300) == 1
    path = tmp_path / json.loads(rows[0]["multires"])["tileset"]
    files = read_3tz(path)
    described = json.loads(files["tileset.json"])
    assert {k: v for k, v in described["asset"]["extras"].items() if k != "level_vertices"} == {"errors": "deviation", "merged_levels": 0}      # a new run measures them as it cuts
    # An older tileset has the lengths of the edges: put those back, and measure them.
    def uris(node):
        yield from ([node["content"]["uri"]] if "content" in node else [])
        for child in node.get("children", []):
            yield from uris(child)
    edge = json.loads(json.dumps(described))
    edge["asset"].pop("extras")
    stack = [edge["root"]]
    while stack:
        node = stack.pop()
        if "content" in node:
            node["geometricError"] = 1.0 + 100.0 * (3 - int(node["content"]["uri"].split("_")[0]))
        stack += node.get("children", [])
    files["tileset.json"] = json.dumps(edge).encode()
    write_3tz(path, files)
    assert multires.remeasure_errors(tmp_path) == 1
    after = read_3tz(path)
    assert all(after[name] == data for name, data in files.items() if name != "tileset.json")
    measured = json.loads(after["tileset.json"])
    assert measured["asset"]["extras"]["errors"] == "deviation"
    per_level = {}
    stack = [measured["root"]]
    while stack:
        node = stack.pop()
        if "content" in node:
            per_level[int(node["content"]["uri"].split("_")[0])] = node["geometricError"]
        stack += node.get("children", [])
    levels = [per_level[k] for k in sorted(per_level)]
    assert levels[0] == 1.0 + 100.0 * 3 and all(a <= b for a, b in zip(levels, levels[1:]))       # the first is kept, no coarser level has less
    assert multires.remeasure_errors(tmp_path) == 0                                                  # and once is enough


def test_a_mask_whose_levels_end_big_gets_simplified_levels(tmp_path, monkeypatch):
    xyz, faces = blob_mesh(70)
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 800)
    row = {"object_id": "a", "entity_name": "er", "entity_kind": "mask", "row_type": "mask", "label_id": 0, "surface_kind": "mesh",
           "surface": quantised_payload(xyz, faces.astype(np.uint32))}
    # The ladder stops at about 5,000 vertices: more levels come above it, by simplifying the stored surface.
    assert multires.give_levels([row], tmp_path, min_vertices=1000, fragment_vertices=800, coarsest_vertices=5000) == 1
    path = tmp_path / json.loads(row["multires"])["tileset"]
    counts, seen = _levels_of(path)
    assert len(counts) >= 3 and counts[-1] < counts[0] / 4 and counts[-1] <= counts[-2] and seen == {0}
    described = json.loads(read_3tz(path)["tileset.json"])
    assert described["asset"]["extras"]["merged_levels"] >= 1
    # The same for a tileset written before: the stored surface is simplified, the tiles that are there stay.
    plain = tmp_path / "plain"
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 10 ** 9)
    old = dict(row)
    assert multires.give_levels([old], plain, min_vertices=1000, fragment_vertices=800, coarsest_vertices=5000) == 1
    old_path = plain / json.loads(old["multires"])["tileset"]
    files = read_3tz(old_path)
    stripped = json.loads(files["tileset.json"])
    stripped["asset"].pop("extras")
    files["tileset.json"] = json.dumps(stripped).encode()
    write_3tz(old_path, files)
    pl.DataFrame([old]).write_parquet(plain / "geometry.parquet")
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 800)
    assert multires.add_merged_levels(plain) == 1
    assert len(_levels_of(old_path)[0]) == len(counts)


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
    monkeypatch.setattr(mesh_levels, "_reduced", lambda xyz, faces, vertices, cull=0.0, error=0.0: mesh_levels.proxy(xyz, 12))
    assert mesh_levels.merged_levels(meshes, np.zeros(3), 10.0, 0, 0.1) == []      # ten icosahedra are a hundredth of ten blobs


def test_a_long_piece_is_not_drawn_as_an_ellipsoid_but_a_short_one_may_be():
    xyz, faces = blob_mesh(14)
    extent = float(np.linalg.norm(xyz.max(axis=0) - xyz.min(axis=0)))
    short = mesh_levels._reduced(xyz, faces, 42, error=extent)            # no longer than the level's error: an egg will do
    long = mesh_levels._reduced(xyz, faces, 42, error=extent / 8)         # many times longer than that: it keeps its surface
    assert short is not None and len(short[0]) == 42
    assert long is not None and len(long[0]) == len(xyz)


def test_a_merged_level_that_draws_long_instances_as_ellipsoids_is_flagged(tmp_path, monkeypatch):
    with monkeypatch.context() as broken:
        broken.setattr(mesh_levels, "MIN_LEVEL_SIZE", 0.0)
        broken.setattr(mesh_levels, "_reduced", lambda xyz, faces, vertices, cull=0.0, error=0.0: mesh_levels.proxy(xyz, 12))
        rows = _small_instances(48, tmp_path, monkeypatch, merged_up_to=2000)
    files = read_3tz(tmp_path / json.loads(rows[0]["multires"])["tileset"])
    described = json.loads(files["tileset.json"])
    monkeypatch.setattr(multires, "STAND_IN_MAX_EXTENT", 1e6)
    assert multires.stand_in_problems(files, described) == []
    monkeypatch.setattr(multires, "STAND_IN_MAX_EXTENT", 0.01)
    assert "ellipsoids longer than" in multires.stand_in_problems(files, described)[0]


def test_ladder_problems_name_each_way_a_ladder_goes_wrong():
    assert mesh_levels.ladder_problems([1000, 250, 70], [0.1, 0.2, 0.5]) == []
    assert mesh_levels.ladder_problems([1000, 1100, 700], [0.1, 0.1, 0.5]) == []                       # a level repeated, its seams counted twice
    assert len(mesh_levels.ladder_problems([425000, 733], [0.16, 2.6])) == 1                           # 1/580 of the level below
    assert len(mesh_levels.ladder_problems([1000, 2000], [0.1, 0.2])) == 1                             # a coarser level that is bigger
    assert len(mesh_levels.ladder_problems([1000, 250], [0.2, 0.1])) == 1                              # a coarser level that is more exact


def test_a_broken_coarse_level_is_made_again_and_nothing_else_changes(tmp_path, monkeypatch):
    with monkeypatch.context() as broken:
        broken.setattr(mesh_levels, "MIN_LEVEL_SIZE", 0.0)
        broken.setattr(mesh_levels, "_reduced", lambda xyz, faces, vertices, cull=0.0, error=0.0: mesh_levels.proxy(xyz, 12))
        rows = _small_instances(48, tmp_path, monkeypatch, merged_up_to=2000)
    path = tmp_path / json.loads(rows[0]["multires"])["tileset"]
    pl.DataFrame(rows).write_parquet(tmp_path / "geometry.parquet")
    assert multires.tileset_problems(path)
    before = read_3tz(path)
    geometry = (tmp_path / "geometry.parquet").read_bytes()
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 2000)
    assert multires.add_merged_levels(tmp_path) == 1
    assert multires.tileset_problems(path) == []
    after = read_3tz(path)
    top = json.loads(before["tileset.json"])["asset"]["extras"]["merged_levels"]
    unmerged = {name for name in before if name.endswith(".glb") and int(name.split("_")[0]) <= max(int(n.split("_")[0]) for n in before if n.endswith(".glb")) - top}
    assert unmerged and all(after[name] == before[name] for name in unmerged)                         # the levels below were not touched
    assert (tmp_path / "geometry.parquet").read_bytes() == geometry
    assert multires.add_merged_levels(tmp_path) == 0                                                   # and a good ladder is left alone


def test_remake_makes_the_merged_levels_again_where_they_were_right(tmp_path, monkeypatch):
    pq_path = tmp_path / "geometry.parquet"
    rows = _small_instances(48, tmp_path, monkeypatch, merged_up_to=2000)
    pl.DataFrame(rows).write_parquet(pq_path)
    monkeypatch.setattr(mesh_levels, "MERGED_COARSEST_VERTICES", 2000)
    assert multires.add_merged_levels(tmp_path) == 0                                    # as they are made now, nothing to do
    assert multires.add_merged_levels(tmp_path, remake=True) == 1                      # unless asked
    assert multires.tileset_problems(tmp_path / json.loads(rows[0]["multires"])["tileset"]) == []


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
