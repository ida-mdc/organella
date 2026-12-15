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
