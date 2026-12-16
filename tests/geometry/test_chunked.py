import dask.array as da
import numpy as np
from scipy.spatial import cKDTree

from organella.arrays.aggregation import whole
from organella.geometry import chunked
from organella.geometry.levels import area
from organella.geometry.tileset import read_glb


def _mask():
    """A ball, a plate across several chunks, a ring, and a blob on the volume's border."""
    z, y, x = np.mgrid[:50, :60, :70]
    mask = ((z - 24) ** 2 + (y - 28) ** 2 + (x - 20) ** 2) < 12 ** 2
    mask |= (abs(z - 40) < 3) & (y > 5) & (y < 55) & (x > 30) & (x < 68)
    mask |= (abs(np.hypot(y - 30, x - 48) - 8) < 2.5) & (abs(z - 12) < 3)
    mask |= ((z - 2) ** 2 + (y - 55) ** 2 + (x - 3) ** 2) < 6 ** 2
    return mask


def _levels(labels, order, sigmas, spacing, edge):
    """The levels of the labels ``order`` of ``labels``, finest first, with every fragment computed."""
    import dask
    levels, tiles = chunked.lazy_levels(da.from_array(labels, chunks=edge), order, sigmas, (0, 0, 0), spacing, edge)
    return chunked.assemble(levels, dask.compute(*tiles))


def _whole(mask, spacing, sigma):
    """The surface of the whole box's smoothed field, as one chunk of a cube, at the level the chunks find for it."""
    from skimage.measure import marching_cubes
    side = max(mask.shape) + 2 * chunked.BORDER
    cube = np.zeros((side,) * 3, np.uint8)
    cube[chunked.BORDER:chunked.BORDER + mask.shape[0], chunked.BORDER:chunked.BORDER + mask.shape[1], chunked.BORDER:chunked.BORDER + mask.shape[2]] = mask
    halo = chunked.halo_for(sigma)
    level = whole(chunked.LEVELS, cube, tuple(spacing), {1: sigma}, halo, side, halo=halo)[1][0]
    values = chunked._field(cube.astype(bool), spacing, sigma)
    xyz, faces, _, _ = marching_cubes(values, level=level)
    xyz = xyz - chunked.BORDER
    return (xyz[:, ::-1] * np.array(spacing[::-1])).astype(np.float32), faces


def test_chunks_make_the_whole_boxs_surface():
    """The same smoothed field meshed in chunks of 16 voxels gives the whole-box mesh's vertices and area, whatever the chunk edge."""
    mask, spacing, sigma = _mask(), (0.1, 0.05, 0.05), 0.7
    whole_xyz, whole_faces = _whole(mask, spacing, sigma)
    halo = chunked.halo_for(sigma)
    for edge in (16, 24):
        levels = _levels(mask.astype(np.uint8), [1], [sigma], spacing, edge)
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
    levels = _levels(mask.astype(np.uint8), [1], [0.7], spacing, 16)
    assert len(levels) >= 3
    counts = [sum(f.vertices for f in level.fragments) for level in levels]
    assert counts == sorted(counts, reverse=True) and counts[0] > 3 * counts[-1]
    for fine, coarse in zip(levels, levels[1:]):
        assert np.allclose(np.array(coarse.cell_edge), 2 * np.array(fine.cell_edge))
        parents = {f.cell for f in coarse.fragments}
        assert {tuple(v >> 1 for v in f.cell) for f in fine.fragments} <= parents     # a fragment's parent is a tile of the next level


def test_a_mask_is_written_as_a_tileset_drawn_by_chunks(tmp_path, monkeypatch):
    """The whole run: a mask is drawn chunk by chunk (here of 16 voxels), keeps a surface in the geometry file and has a tileset of several levels."""
    import json

    import polars as pl
    from test_geometry import OneSample

    from organella.core import Kind, Sample, Structure, VoxelSize
    from organella.core.settings import Settings
    from organella.geometry.archive import read_3tz
    from organella.geometry.payloads import payload_counts
    from organella.geometry.writer import FILENAME, GeometryWriter
    from organella.plugins.registry import metrics
    from organella.report.sink import ParquetSink
    from organella.run.process import process

    monkeypatch.setattr(chunked, "FRAGMENT_EDGE", 16)
    sample = Sample("blob", None, VoxelSize((0.1, 0.05, 0.05)), {"m": Structure("m", Kind.MASK, da.from_array(_mask().astype(np.uint8), chunks=25))}, None)
    settings = Settings(reach=0.5, chunk_edge=25, contacts=False)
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
        levels = _levels(labels, order, [sigmas[i] for i in order], spacing, edge)
        finest = levels[0].fragments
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


def test_the_instances_of_a_structure_are_drawn_by_chunks_into_one_tileset(tmp_path, monkeypatch):
    """Instances share a tileset drawn by chunks (the id of a vertex is the instance's position)."""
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
    settings = Settings(reach=0.5, chunk_edge=25, contacts=False, geometry_as=parse_geometry_as("m=mesh"))
    assert process(OneSample(sample), metrics(), ParquetSink(tmp_path / "r.parquet"), settings, GeometryWriter(tmp_path / "g")) == {}
    rows = {r["label_id"]: r for r in pl.read_parquet(tmp_path / "g" / "cell" / FILENAME).filter(pl.col("row_type") == "instance").to_dicts()}
    drawn = {label for label, r in rows.items() if r["multires"] and json.loads(r["multires"])["tileset"] == "tiles/m.3tz"}
    assert {1, 2, 3, 5} <= drawn
    where = json.loads(rows[2]["multires"])
    files = read_3tz(tmp_path / "g" / "cell" / where["tileset"])
    seen = set()
    for name, data in files.items():
        if name.endswith(".glb"):
            seen |= set(read_glb_with_ids(data)[2].tolist())
    assert where["id"] in seen and max(seen) < where["count"]
    assert rows[2]["surface_kind"] == "mesh" and len(rows[2]["surface"]) > 0


def test_coarse_levels_keep_the_area_of_a_thick_object_and_a_thin_one_is_never_inflated():
    """A ball keeps its area at every level. A tube a voxel and a half thick is in the finest levels and may be absent from a level whose samples
    are further apart than it is thick; where it is there, it has no more area than at the finest. Its stored surface still exists."""
    z, y, x = np.mgrid[:64, :64, :96]
    labels = np.zeros(z.shape, np.uint16)
    labels[(z - 32) ** 2 + (y - 32) ** 2 + (x - 24) ** 2 < 20 ** 2] = 1
    labels[(abs(z - 32) ** 2 + abs(y - 32) ** 2 < 1.5 ** 2) & (x > 50)] = 2
    levels = _levels(labels, [1, 2], [0.7, 0.7], (0.1, 0.1, 0.1), 16)
    from organella.geometry.tileset import read_glb_with_ids
    areas = []
    for level in levels:
        found = {1: 0.0, 2: 0.0}
        for f in level.fragments:
            xyz, faces, ids = read_glb_with_ids(f.tile)
            for label in (1, 2):
                keep = ids[faces[:, 0]] == label - 1
                if keep.any():
                    found[label] += area(xyz, faces[keep])
        areas.append(found)
    assert len(levels) >= 3
    assert all(abs(a[1] / areas[0][1] - 1) < 0.15 for a in areas), areas
    assert areas[0][2] > 0 and all(a[2] <= 1.1 * areas[0][2] for a in areas), areas
    from organella.geometry.writer import chunked as _c      # the stored surface of a label that has gone from the coarsest level is its finest
    assert all(len(xyz) for xyz, _ in _c.stored_surfaces(levels, 2))
    # With the measured areas, the stored surface of each keeps a share of its area: the ball's coarsest level, the tube's finest.
    kept = [area(xyz, faces) for xyz, faces in _c.stored_surfaces(levels, 2, areas=[areas[0][1], areas[0][2]])]
    assert kept[0] >= 0.3 * areas[0][1] and kept[1] >= 0.3 * areas[0][2], kept


def test_a_thin_tube_stays_in_one_piece_at_every_level():
    """A tube two voxels thick runs across many chunks: each level is a surface in one piece, which sampling every 2^l-th voxel would cut up."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    z, y, x = np.mgrid[:20, :40, :150]
    tube = ((z - 10) ** 2 + (y - 8 - 0.18 * x) ** 2 <= 1.3 ** 2).astype(np.uint8)
    levels = _levels(tube, [1], [0.4], (0.1, 0.1, 0.1), 32)
    assert len(levels) >= 3
    for level in levels[:3]:
        parts = [read_glb(f.tile) for f in level.fragments]
        xyz, faces, start = np.concatenate([p[0] for p in parts]), [], 0
        for p in parts:
            faces.append(p[1] + start)
            start += len(p[0])
        faces = np.concatenate(faces)
        # Vertices on a border come from two chunks and agree to the tile's quantisation: they are one vertex.
        close = np.array(sorted(cKDTree(xyz).query_pairs(1e-3)))
        edges = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], close.reshape(-1, 2)])
        graph = coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(len(xyz),) * 2)
        assert connected_components(graph, directed=False)[0] == 1, level.cell_edge


def test_the_pieces_of_a_label_are_one_closed_mesh_once_joined():
    grid = np.indices((40, 40, 40)).astype(float)
    labels = (((grid - 19.5) ** 2).sum(axis=0) < 14 ** 2).astype(np.uint8)
    spacing = (0.1, 0.05, 0.05)
    levels = _levels(labels, [1], [0.0], spacing, 20)
    assert len(levels[0].fragments) > 1
    xyz, faces = chunked.stored_surfaces(levels, 1, limit=10**9)[0]
    edges = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    assert (counts == 2).all(), np.bincount(counts)         # every edge has a face on either side: no border left where the chunks met
    whole_xyz, whole_faces = _whole(labels == 1, spacing, 0.0)
    assert abs(area(xyz, faces) / area(whole_xyz, whole_faces) - 1) < 5e-3
