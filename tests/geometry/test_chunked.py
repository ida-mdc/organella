import dask.array as da
import numpy as np
from scipy.spatial import cKDTree

from organella.geometry import chunked
from organella.geometry.levels import area
from organella.geometry.surfaces import _SurfaceField
from organella.geometry.tileset import read_glb


def _mask():
    """A ball, a plate across several chunks, a ring, and a blob on the volume's border."""
    z, y, x = np.mgrid[:50, :60, :70]
    mask = ((z - 24) ** 2 + (y - 28) ** 2 + (x - 20) ** 2) < 12 ** 2
    mask |= (abs(z - 40) < 3) & (y > 5) & (y < 55) & (x > 30) & (x < 68)
    mask |= (abs(np.hypot(y - 30, x - 48) - 8) < 2.5) & (abs(z - 12) < 3)
    mask |= ((z - 2) ** 2 + (y - 55) ** 2 + (x - 3) ** 2) < 6 ** 2
    return mask


def _whole(mask, spacing, sigma):
    field = _SurfaceField(mask, np.zeros(3), spacing, sigma, 1, 0.0)
    xyz, faces = field.mesh(1)
    return xyz, faces


def test_chunks_make_the_whole_boxs_surface():
    """The same smoothed field meshed in chunks of 16 voxels gives the whole-box mesh's vertices and area, whatever the chunk edge."""
    mask, spacing, sigma = _mask(), (0.1, 0.05, 0.05), 0.7
    whole_xyz, whole_faces = _whole(mask, spacing, sigma)
    halo = chunked.halo_for(sigma)
    for edge in (16, 24):
        levels = chunked.compute_levels(da.from_array(mask, chunks=edge), (0, 0, 0), spacing, sigma, edge)
        finest = levels[0]
        parts = [read_glb(f.tile) for f in finest.fragments]
        xyz = np.concatenate([p[0] for p in parts])
        # Every vertex of the whole-box surface is in a fragment (to the precision of the tile's quantisation), and the area agrees.
        near = cKDTree(xyz).query(whole_xyz, distance_upper_bound=0.01)[0]
        assert np.isfinite(near).all(), (edge, np.isfinite(near).mean())
        total = sum(area(x, f) for x, f in parts)
        assert abs(total / area(whole_xyz, whole_faces) - 1) < 5e-3, (edge, total, area(whole_xyz, whole_faces))
    assert halo >= 2


def test_levels_are_nested_and_get_smaller():
    mask, spacing = _mask(), (0.1, 0.05, 0.05)
    levels = chunked.compute_levels(da.from_array(mask, chunks=16), (0, 0, 0), spacing, 0.7, 16)
    assert len(levels) >= 3
    counts = [sum(f.vertices for f in level.fragments) for level in levels]
    assert counts == sorted(counts, reverse=True) and counts[0] > 3 * counts[-1]
    for fine, coarse in zip(levels, levels[1:]):
        assert np.allclose(np.array(coarse.cell_edge), 2 * np.array(fine.cell_edge))
        parents = {f.cell for f in coarse.fragments}
        assert {tuple(v >> 1 for v in f.cell) for f in fine.fragments} <= parents     # a fragment's parent is a tile of the next level


def test_a_mask_past_the_box_limit_is_written_as_a_tileset_drawn_by_chunks(tmp_path, monkeypatch):
    """The whole run: a mask over ``mesh_max_voxels`` is drawn chunk by chunk (here of 16 voxels), keeps a coarse surface in the geometry file
    and has a tileset of several levels, and the strided drawing is not used."""
    import json

    import polars as pl
    from test_geometry import OneSample

    from organella.core import Kind, Sample, Structure, VoxelSize
    from organella.core.settings import Settings
    from organella.geometry import multires, rows
    from organella.geometry.archive import read_3tz
    from organella.geometry.payloads import payload_counts
    from organella.geometry.writer import FILENAME, GeometryWriter
    from organella.plugins.registry import metrics
    from organella.report.sink import ParquetSink
    from organella.run.process import process

    monkeypatch.setattr(chunked, "FRAGMENT_EDGE", 16)
    monkeypatch.setattr(rows, "windowed", lambda *a, **k: (_ for _ in ()).throw(AssertionError("drawn from one window")))
    sample = Sample("blob", None, VoxelSize((0.1, 0.05, 0.05)), {"m": Structure("m", Kind.MASK, da.from_array(_mask().astype(np.uint8), chunks=25))}, None)
    settings = Settings(reach=0.5, chunk_edge=25, contacts=False, mesh_max_voxels=1000, multires_min_vertices=500)
    assert process(OneSample(sample), metrics(), ParquetSink(tmp_path / "r.parquet"), settings, GeometryWriter(tmp_path / "g")) == {}
    row = pl.read_parquet(tmp_path / "g" / "blob" / FILENAME).filter(pl.col("entity_name") == "m").to_dicts()[0]
    assert row["surface_kind"] == "mesh" and payload_counts(row["surface"])[0] > 0
    where = json.loads(row["multires"])
    files = read_3tz(tmp_path / "g" / "blob" / where["tileset"])
    assert len({name.split("_")[0] for name in files if name.endswith(".glb")}) >= 3


def _labels():
    """Three instances that run across chunks and touch one another, a small one, and one on the volume's border."""
    z, y, x = np.mgrid[:50, :60, :70]
    labels = np.zeros((50, 60, 70), np.uint16)
    labels[((z - 24) ** 2 + (y - 28) ** 2 + (x - 20) ** 2) < 12 ** 2] = 1
    labels[(abs(z - 40) < 3) & (y > 5) & (y < 55) & (x > 14) & (x < 68)] = 2
    labels[(abs(np.hypot(y - 30, x - 48) - 8) < 2.5) & (abs(z - 12) < 3)] = 3
    labels[((z - 2) ** 2 + (y - 55) ** 2 + (x - 3) ** 2) < 6 ** 2] = 4
    labels[((z - 25) ** 2 + (y - 30) ** 2 + (x - 55) ** 2) < 3 ** 2] = 5
    return labels


def test_every_label_in_a_chunk_is_meshed_as_when_it_is_alone():
    """Labels meshed all at once chunk by chunk give each label's own whole-box surface, with its own smoothing, and each vertex has its label's position."""
    labels, spacing = _labels(), (0.1, 0.05, 0.05)
    sigmas = {1: 0.7, 2: 0.5, 3: 0.7, 4: 0.7, 5: 0.7}
    order = [1, 2, 3, 4, 5]
    for edge in (16, 24):
        levels = chunked.lazy_label_levels(da.from_array(labels, chunks=edge), order, [sigmas[i] for i in order], (0, 0, 0), spacing, edge)
        import dask
        done = dask.compute(*[fragments for _, fragments in levels])
        finest = [f for f in done[0] if f is not None]
        from organella.geometry.tileset import read_glb_with_ids
        parts = [read_glb_with_ids(f.tile) for f in finest]
        xyz, faces, ids = np.concatenate([p[0] for p in parts]), None, np.concatenate([p[2] for p in parts])
        assert set(ids.tolist()) == {0, 1, 2, 3, 4}, (edge, set(ids.tolist()))
        for position, label in enumerate(order):
            whole_xyz, whole_faces = _whole(labels == label, spacing, sigmas[label])
            mine = xyz[ids == position]
            near = cKDTree(mine).query(whole_xyz, distance_upper_bound=0.01)[0]
            assert np.isfinite(near).all(), (edge, label, np.isfinite(near).mean())
            total = 0.0
            for p in parts:
                keep = p[2][p[1][:, 0]] == position
                total += area(p[0], p[1][keep]) if keep.any() else 0.0
            assert abs(total / area(whole_xyz, whole_faces) - 1) < 5e-3, (edge, label)


def test_the_big_instances_of_a_structure_are_drawn_by_chunks_and_the_small_ones_alone(tmp_path, monkeypatch):
    """Instances whose box is over ``mesh_max_voxels`` share a tileset drawn by chunks (the id of a vertex is the instance's), the rest are drawn one by one."""
    import json

    import polars as pl
    from test_geometry import OneSample

    from organella.core import Kind, Sample, Structure, VoxelSize
    from organella.core.settings import Settings, parse_geometry_as
    from organella.geometry.archive import read_3tz
    from organella.geometry.tileset import read_glb_with_ids
    from organella.geometry.writer import FILENAME, GeometryWriter
    from organella.plugins.registry import metrics
    from organella.report.sink import ParquetSink
    from organella.run.process import process

    monkeypatch.setattr(chunked, "FRAGMENT_EDGE", 16)
    sample = Sample("cell", None, VoxelSize((0.1, 0.05, 0.05)), {"m": Structure("m", Kind.LABEL, da.from_array(_labels(), chunks=25))}, None)
    settings = Settings(reach=0.5, chunk_edge=25, contacts=False, mesh_max_voxels=2000, multires_min_vertices=500, geometry_as=parse_geometry_as("m=mesh"))
    assert process(OneSample(sample), metrics(), ParquetSink(tmp_path / "r.parquet"), settings, GeometryWriter(tmp_path / "g")) == {}
    rows = {r["label_id"]: r for r in pl.read_parquet(tmp_path / "g" / "cell" / FILENAME).filter(pl.col("row_type") == "instance").to_dicts()}
    big = {label for label, r in rows.items() if r["multires"] and json.loads(r["multires"])["tileset"].endswith("_large.3tz")}
    assert {1, 2, 3} <= big and 5 not in big
    where = json.loads(rows[2]["multires"])
    files = read_3tz(tmp_path / "g" / "cell" / where["tileset"])
    seen = set()
    for name, data in files.items():
        if name.endswith(".glb"):
            seen |= set(read_glb_with_ids(data)[2].tolist())
    assert where["id"] in seen and max(seen) < where["count"]
    assert rows[2]["surface_kind"] == "mesh" and len(rows[2]["surface"]) > 0
