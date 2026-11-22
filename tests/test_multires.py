import json
import os
import shutil
import subprocess
import struct
from pathlib import Path

import DracoPy
import numpy as np
import polars as pl
import pytest
from skimage.measure import marching_cubes

from organella.geometry import multires
from organella.geometry.archive import INDEX_NAME, read_3tz, write_3tz
from organella.geometry.convert import convert_file, convert_folder
from organella.geometry.payloads import decode_quantised, payload_counts, quantised_payload
from organella.geometry.tileset import FEATURE_ID_ATTRIBUTE, write_tileset
from organella.geometry.writer import write_parquet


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


def build_levels(xyz, faces, fragment_vertices=multires.FRAGMENT_VERTICES, error_share=None, **options):
    """One mesh's levels as fragments, every one of them unless ``error_share`` says where to stop, and the surface the geometry
    file keeps for it."""
    ladder, stored = multires.level_meshes(xyz, faces, **options)
    return multires.cut_levels([ladder], fragment_vertices, error_share), stored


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
    assert multires.area(xyz, faces) == pytest.approx(2.0 + 0.5)
    assert multires.pieces(xyz, faces) == 2          # a vertex no face uses is not a piece


def test_a_big_mesh_gets_levels_each_coarser_than_the_one_before(mesh):
    xyz, faces = mesh
    levels, (coarse_xyz, _) = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    counts = [sum(f.vertices for f in level.fragments) for level in levels]
    assert len(levels) >= 3 and counts == sorted(counts, reverse=True)
    errors = [level.error_um for level in levels]
    assert errors == sorted(errors) and errors[-1] > errors[0]      # coarser means a longer edge
    assert len(coarse_xyz) < len(xyz) / 4
    assert len(levels[-1].fragments) < len(levels[0].fragments)     # a coarser level is cut into fewer, wider cells


def test_the_grids_are_nested_so_every_coarse_cell_is_the_union_of_finer_ones(mesh):
    xyz, faces = mesh
    levels, _ = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    assert len({level.origin for level in levels}) == 1
    for finer, coarser in zip(levels, levels[1:]):
        assert coarser.cell_um[0] == pytest.approx(2 * finer.cell_um[0])
    # A level's triangles are its own after decimation, so what nests is the grid: the cell of a coarse fragment is
    # the cell of its eight children, whichever of them hold anything.
    for level in levels[1:]:
        for fragment in level.fragments:
            assert all(c >= 0 for c in fragment.cell)
    finest, next_level = levels[0], levels[1]
    parents = {tuple(c // 2 for c in f.cell) for f in finest.fragments}
    assert len(parents) <= len(finest.fragments) and parents & {f.cell for f in next_level.fragments}


def test_the_fragments_of_a_level_together_are_the_whole_surface(mesh):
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


def test_a_tileset_holds_every_fragment_once_with_finer_fragments_as_children(mesh, tmp_path):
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
    origin, side = np.array(levels[0].origin), levels[0].cell_um[0]
    centroids = vertices[tri].mean(axis=1)
    cell = np.array(first.cell)
    assert np.all(centroids >= origin + cell * side - 2e-3) and np.all(centroids <= origin + (cell + 1) * side + 2e-3)


VALIDATOR = Path(__file__).parent.parent / "tools" / "viewer" / "node_modules" / ".bin" / "3d-tiles-validator"
if not (shutil.which("node") and VALIDATOR.exists()) and os.environ.get("CI"):
    raise RuntimeError("the tileset test needs node and `npm ci` in tools/viewer")


@pytest.mark.skipif(not (shutil.which("node") and VALIDATOR.exists()), reason="needs node and `npm ci` in tools/viewer")
def test_a_structure_tileset_passes_the_3d_tiles_validator_with_no_errors_and_no_warnings(mesh, tmp_path):
    xyz, faces = mesh
    ladders = [multires.level_meshes(xyz + shift, faces, coarsest_vertices=300)[0] for shift in (0.0, 3.0)]
    write_tileset(tmp_path, multires.cut_levels(ladders, 400))
    run = subprocess.run([str(VALIDATOR), "--tilesetFile", str(tmp_path / "tileset.json")], capture_output=True, text=True, timeout=300)
    report = json.loads(run.stdout[run.stdout.index("{"):run.stdout.rindex("}") + 1])
    problems = [i["message"] for i in report["issues"] if i["severity"] in ("ERROR", "WARNING")]
    assert run.returncode == 0 and report["numErrors"] == 0 and report["numWarnings"] == 0, problems


def geometry_rows(mesh):
    xyz, faces = mesh
    big = quantised_payload(xyz, faces.astype(np.uint32))
    small = quantised_payload(xyz[:40], np.array([[0, 1, 2], [1, 2, 3]], np.uint32))
    return [{"object_id": "a", "entity_name": "er", "row_type": "instance", "label_id": 1, "surface_kind": "mesh", "surface": big},
            {"object_id": "a", "entity_name": "er", "row_type": "instance", "label_id": 2, "surface_kind": "mesh", "surface": small},
            {"object_id": "a", "entity_name": "vesicle", "row_type": "instance", "label_id": 3, "surface_kind": "ellipsoid",
             "surface": b"\0" * 60}]


def test_converting_geometry_changes_only_the_big_meshes_and_leaves_the_source_alone(mesh, tmp_path):
    rows = geometry_rows(mesh)
    source = write_parquet(tmp_path / "in" / "a" / "geometry.parquet", rows)
    before = source.read_bytes()
    destination = tmp_path / "out" / "a" / "geometry.parquet"
    assert convert_file(source, destination, min_vertices=5000, fragment_vertices=400, coarsest_vertices=300) == 1
    assert source.read_bytes() == before
    converted = pl.read_parquet(destination).sort("label_id")
    big, small, ellipsoid = converted.to_dicts()
    tiles = json.loads(read_3tz(destination.parent / json.loads(big["multires"])["tileset"])["tileset.json"])
    assert payload_counts(big["surface"])[0] < payload_counts(rows[0]["surface"])[0] / 4     # the coarsest level, not the mesh
    assert big["surface_vertices"] == payload_counts(big["surface"])[0]
    assert len(tiles["root"]["children"]) >= 1
    assert small["multires"] is None and small["surface"] == rows[1]["surface"]
    assert ellipsoid["multires"] is None and ellipsoid["surface"] == rows[2]["surface"]
    assert destination.stat().st_size < source.stat().st_size


def test_levels_much_coarser_than_the_structure_is_big_are_not_cut_but_the_two_finest_always_are(mesh):
    xyz, faces = mesh
    ladder, _ = multires.level_meshes(xyz, faces, coarsest_vertices=300)
    everything = multires.cut_levels([ladder], 400, error_share=None)
    extent = float((xyz.max(axis=0) - xyz.min(axis=0)).max())
    assert len(everything) >= 4 and everything[-1].error_um > 0.01 * extent
    limited = multires.cut_levels([ladder], 400)
    assert 2 <= len(limited) < len(everything)
    assert all(level.error_um <= 0.01 * extent for level in limited[2:])
    assert [l.error_um for l in limited] == [l.error_um for l in everything[:len(limited)]]      # the same levels, only fewer
    assert len(multires.cut_levels([ladder], 400, error_share=1e-9)) == 2


def test_the_instances_of_a_structure_share_one_tileset_and_their_vertices_say_whose_they_are(mesh, tmp_path):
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


def test_levels_stored_before_3d_tiles_are_cut_again_into_a_tileset_per_structure(mesh, tmp_path):
    import zlib
    xyz, faces = mesh
    ladder, _ = multires.level_meshes(xyz, faces, coarsest_vertices=300)
    rows, blob = [], b""
    for label in (1, 2):
        levels = []
        for k, (lx, lf) in enumerate(ladder):
            raw = zlib.compressobj(9, zlib.DEFLATED, -zlib.MAX_WBITS)
            packed = raw.compress(quantised_payload(lx, lf.astype(np.uint32))) + raw.flush()
            levels.append({"error": 0.01 * 2 ** k, "origin": [0, 0, 0], "cell": [1.0, 1.0, 1.0],
                           "fragments": [{"off": len(blob), "size": len(packed), "ijk": [0, 0, 0], "nv": len(lx), "nt": len(lf)}]})
            blob += packed
        rows.append({"object_id": "a", "entity_name": "er", "row_type": "instance", "label_id": label, "surface_kind": "mesh",
                     "surface": quantised_payload(*ladder[-1][:1], ladder[-1][1].astype(np.uint32)), "multires": json.dumps({"levels": levels}).encode()})
    source = write_parquet(tmp_path / "in" / "a" / "geometry.parquet", rows)
    (source.parent / "meshes.bin").write_bytes(blob)
    made = convert_folder(tmp_path / "in", tmp_path / "out", fragment_vertices=400)
    assert made == {"a": 2}
    cells = [json.loads(r["multires"]) for r in pl.read_parquet(tmp_path / "out" / "a" / "geometry.parquet").sort("label_id").to_dicts()]
    assert cells[0]["tileset"] == cells[1]["tileset"] and (cells[0]["id"], cells[1]["id"]) == (0, 1)
    assert (tmp_path / "out" / "a" / cells[0]["tileset"]).is_file()


def test_a_folder_is_converted_object_by_object_and_never_onto_itself(mesh, tmp_path):
    write_parquet(tmp_path / "in" / "a" / "geometry.parquet", geometry_rows(mesh))
    write_parquet(tmp_path / "in" / "b" / "geometry.parquet", geometry_rows(mesh)[1:])
    made = convert_folder(tmp_path / "in", tmp_path / "out", min_vertices=5000, fragment_vertices=400, coarsest_vertices=300)
    assert made == {"a": 1, "b": 0}
    assert (tmp_path / "out" / "b" / "geometry.parquet").exists()
    with pytest.raises(ValueError, match="somewhere else"):
        convert_folder(tmp_path / "in", tmp_path / "in")


def test_a_run_writes_levels_for_its_big_meshes_and_none_when_asked_not_to(tmp_path):
    import dask.array as da
    from test_geometry import OneSample
    from organella.run.process import process
    from organella.run.settings import Settings, parse_geometry_as
    from organella.core import Kind, Sample, Structure, VoxelSize
    from organella.geometry.writer import FILENAME, GeometryWriter
    from organella.measure import DEFAULT
    from organella.sinks import ParquetSink

    z, y, x = np.indices((70, 70, 70))
    ball = ((z - 35) ** 2 + (y - 35) ** 2 + (x - 35) ** 2 <= 30 ** 2) * (1 + 0.15 * np.sin(z / 2.0) * np.cos(y / 2.5) > 0)
    labels = ball.astype(np.uint16)
    sample = Sample("blob", None, VoxelSize((0.1, 0.1, 0.1)), {"m": Structure("m", Kind.LABEL, da.from_array(labels, chunks=35))}, None)
    for name, minimum in (("on", 3000), ("off", 0)):
        settings = Settings(reach_um=0.5, chunk_edge=35, contacts=False, geometry_as=parse_geometry_as("m=mesh"),
                            mesh_target_reduction=0.0, multires_min_vertices=minimum, multires_fragment_vertices=1500)
        assert process(OneSample(sample), DEFAULT, ParquetSink(tmp_path / f"{name}.parquet"), settings, GeometryWriter(tmp_path / name)) == {}
        rows = pl.read_parquet(tmp_path / name / "blob" / FILENAME).filter(pl.col("row_type") == "instance").to_dicts()
        assert len(rows) == 1
        if minimum:
            assert (tmp_path / name / "blob" / json.loads(rows[0]["multires"])["tileset"]).is_file()
            assert payload_counts(rows[0]["surface"])[0] < 3000
        else:
            assert rows[0]["multires"] is None and not (tmp_path / name / "blob" / multires.DIRNAME).exists()


def multires_finest(manifest):
    """Vertices of the finest level: its fragments' counts added, so duplicated edge vertices count once per fragment."""
    return sum(f["nv"] for f in manifest["levels"][0]["fragments"])


def test_a_simplifier_that_stalls_ends_the_ladder_and_does_not_pad_it_with_wrecked_levels(monkeypatch, mesh):
    xyz, faces = mesh
    monkeypatch.setattr(multires, "decimated", lambda x, f, r, **o: (x, f))     # what it does on a network of thin pieces
    levels, (coarse_xyz, coarse_faces) = build_levels(xyz, faces, fragment_vertices=400, coarsest_vertices=300)
    assert len(levels) == 1 and len(coarse_xyz) == len(xyz)       # nothing coarser it could honestly offer


def test_no_level_has_folded_over_triangles():
    xyz, faces = blob_mesh()
    assert multires._folded(xyz, faces) < 0.001
    levels, (coarse_xyz, coarse_faces) = build_levels(xyz, faces, fragment_vertices=1500, coarsest_vertices=300)
    assert len(levels) >= 2 and multires._folded(coarse_xyz, coarse_faces) <= multires.MAX_FOLDED
    scrambled = np.random.default_rng(0).permutation(len(xyz))      # a mesh whose triangles point every way is folded all over
    assert multires._folded(xyz, scrambled[faces]) > 0.3


def sheet_mesh():
    """A wavy sheet two voxels thick with holes in it, like ER: closed, but its two sides are a voxel or two apart."""
    from scipy import ndimage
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
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    n = len(xyz)
    graph = coo_matrix((np.ones(len(faces) * 3), (np.r_[faces[:, 0], faces[:, 1], faces[:, 2]], np.r_[faces[:, 1], faces[:, 2], faces[:, 0]])), shape=(n, n))
    labels = connected_components(graph, directed=False)[1]
    return len(np.unique(labels[np.unique(faces)]))


def test_no_level_of_a_thin_sheet_surface_is_a_wreck_of_the_one_before_it():
    xyz, faces = sheet_mesh()
    assert len(xyz) > 20_000
    levels, (coarse_xyz, coarse_faces) = build_levels(xyz, faces, fragment_vertices=1500, coarsest_vertices=300)
    assert len(levels) >= 2                                              # it still gets coarser, where it can
    assert surface_area(coarse_xyz, coarse_faces) > 0.7 * surface_area(xyz, faces)   # a sheet merged with its other side loses its area
    assert pieces(coarse_xyz, coarse_faces) <= 1.1 * pieces(xyz, faces) + 5          # and a level never has more pieces than the finest


def sheet_mask():
    """The mask ``sheet_mesh`` is the surface of: a wavy sheet about three voxels thick with holes in it."""
    from scipy import ndimage
    grid = np.mgrid[0:100, 0:100, 0:36].astype(np.float32)
    middle = 16 + 6 * np.sin(grid[0] / 7) * np.cos(grid[1] / 9)
    holes = ndimage.gaussian_filter(np.random.default_rng(2).normal(size=(100, 100, 36)).astype(np.float32), 4) > -0.012
    return ((np.abs(grid[2] - middle) < 1.4) & holes).transpose(2, 1, 0)


def test_a_thin_sheet_mask_gets_coarse_levels_sampled_from_its_field_that_still_cover_it():
    from organella.geometry.surfaces import generate_mesh_levels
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


def test_every_coarse_level_of_a_mask_that_fills_its_box_is_a_closed_surface():
    from organella.geometry.surfaces import generate_mesh_levels
    mask = sheet_mask()
    mask[:, :, 0] = True            # touching the box on every side, as a structure cut off by the volume does
    mask[0], mask[-1], mask[:, 0], mask[:, -1] = True, True, True, True
    payload, coarser = generate_mesh_levels(mask, (0, 0, 0), (0.02,) * 3, coarser=4, coarsest_vertices=500, min_vertices=1000)
    assert len(coarser) >= 2 and open_edges(decode_quantised(payload)[1]) == 0
    assert [open_edges(cf) for _, cf in coarser] == [0] * len(coarser)


def test_a_small_mask_gets_no_coarser_meshes():
    from organella.geometry.surfaces import generate_mesh_levels
    ball = np.zeros((20, 20, 20), bool)
    ball[5:15, 5:15, 5:15] = True
    assert generate_mesh_levels(ball, (0, 0, 0), (0.1,) * 3, coarser=4)[1] == []


def test_the_stored_surface_is_the_finest_level_within_the_vertex_limit(mesh):
    levels, coarsest = build_levels(*mesh, fragment_vertices=1500, coarsest_vertices=300)
    sizes = [sum(f.vertices for f in level.fragments) for level in levels]
    assert len(levels) >= 3
    _, kept = build_levels(*mesh, fragment_vertices=1500, coarsest_vertices=300, stored_vertices=len(mesh[0]) // 3)
    assert len(coarsest[0]) < len(kept[0]) <= len(mesh[0]) // 3      # not the coarsest, and the finest that fits
    assert build_levels(*mesh, fragment_vertices=1500, coarsest_vertices=300, stored_vertices=1)[1][0].shape == coarsest[0].shape


def test_a_tileset_archive_is_a_zip_with_the_index_cesium_reads_and_comes_out_the_same_every_time(tmp_path):
    import hashlib
    import struct
    import zipfile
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


def test_packing_existing_tilesets_gives_the_same_tiles_in_an_archive_and_leaves_the_source_alone(mesh, tmp_path):
    rows = geometry_rows(mesh)
    source = write_parquet(tmp_path / "in" / "a" / "geometry.parquet", rows)
    folders = tmp_path / "folders"
    convert_file(source, folders / "a" / "geometry.parquet", min_vertices=5000, fragment_vertices=400, coarsest_vertices=300)
    # The tilesets as folders of tiles, not archives.
    old = tmp_path / "old" / "a"
    shutil.copytree(folders / "a", old)
    only = json.loads(next(r for r in pl.read_parquet(old / "geometry.parquet").to_dicts() if r["multires"])["multires"])["tileset"]
    unpacked = old / only[: -len(".3tz")]
    unpacked.mkdir(parents=True)
    for name, data in read_3tz(old / only).items():
        (unpacked / name).write_bytes(data)
    (old / only).unlink()
    manifest_rows = pl.read_parquet(old / "geometry.parquet").to_dicts()
    for row in manifest_rows:
        if row["multires"]:
            row["multires"] = json.dumps({**json.loads(row["multires"]), "tileset": only[: -len(".3tz")] + "/tileset.json"}).encode()
    write_parquet(old / "geometry.parquet", manifest_rows)
    before = sorted((p.relative_to(tmp_path / "old"), p.read_bytes()) for p in (tmp_path / "old").rglob("*") if p.is_file())
    from organella.geometry.convert import pack_folder
    assert pack_folder(tmp_path / "old", tmp_path / "packed") == {"a": 1}
    assert before == sorted((p.relative_to(tmp_path / "old"), p.read_bytes()) for p in (tmp_path / "old").rglob("*") if p.is_file())
    after = [json.loads(r["multires"])["tileset"] for r in pl.read_parquet(tmp_path / "packed" / "a" / "geometry.parquet").to_dicts() if r["multires"]]
    assert after == [only]
    assert read_3tz(tmp_path / "packed" / "a" / only) == {p.name: p.read_bytes() for p in unpacked.iterdir()}
    assert not (tmp_path / "packed" / "a" / "tiles" / only.split("/")[1][: -len(".3tz")]).exists()
