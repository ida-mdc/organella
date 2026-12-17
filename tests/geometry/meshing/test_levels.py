import numpy as np
import pytest
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from organella.geometry.levels import Level
from organella.geometry.meshing.levels import mesh_levels
from organella.geometry.meshing.pyramid import pooled

import dask.array as da


def _sphere(radius, size=48, centre=None, label=1):
    grid = np.indices((size,) * 3).astype(float)
    centre = np.full(3, (size - 1) / 2) if centre is None else np.asarray(centre, float)
    return ((((grid - centre.reshape(3, 1, 1, 1)) ** 2).sum(axis=0)) <= radius ** 2).astype(np.uint16) * label


@pytest.fixture
def raw_tiles(monkeypatch):
    """Tiles kept as the arrays they are made of, not compressed: a vertex on the border of two tiles is then the same point in both, where
    compression rounds each tile's vertices on its own grid, by more than some of a tile's vertices lie apart."""
    import pickle
    from organella.geometry.meshing import chunk
    monkeypatch.setattr(chunk, "glb", lambda xyz, faces, ids: pickle.dumps((xyz, faces, ids)))


def _mesh(level: Level, tolerance=1e-5):
    """The raw tiles (``raw_tiles``) of a level as one mesh per id, the vertices on their borders welded (the tiles are separate files, so this
    is what a test must do)."""
    import pickle
    parts = [pickle.loads(f.tile) for f in level.fragments]
    xyz = np.concatenate([p[0] for p in parts])
    offset = np.cumsum([0] + [len(p[0]) for p in parts])[:-1]
    faces = np.concatenate([p[1] + o for p, o in zip(parts, offset, strict=True)])
    ids = np.concatenate([p[2] for p in parts])
    tile = np.repeat(np.arange(len(parts)), [len(p[0]) for p in parts])
    pairs = cKDTree(np.column_stack([xyz, ids * 1e6])).query_pairs(tolerance, output_type="ndarray")
    pairs = pairs[tile[pairs[:, 0]] != tile[pairs[:, 1]]]          # two vertices of one tile are never one, however close
    _, root = connected_components(coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(xyz),) * 2), directed=False)
    first = np.unique(root, return_index=True)[1]
    return xyz[first], root[faces], ids[first]


def _edges(faces):
    both = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    return np.unique(both, axis=0, return_counts=True)[1]


def _area(xyz, faces):
    c = np.cross(xyz[faces[:, 1]] - xyz[faces[:, 0]], xyz[faces[:, 2]] - xyz[faces[:, 0]])
    return float(np.linalg.norm(c, axis=1).sum() / 2)


def _rod(length=200):
    """An ellipsoid 30 voxels across and ``length`` - 40 long along x, so that memory chunks of 128 cut it."""
    z, y, x = np.indices((40, 40, length)).astype(float)
    return ((((z - 19.5) / 15) ** 2 + ((y - 19.5) / 15) ** 2 + ((x - (length - 1) / 2) / ((length - 40) / 2)) ** 2) <= 1).astype(np.uint16)


def test_chunks_of_an_object_make_one_closed_surface_without_overlap(raw_tiles):
    volume, spacing = _rod(), (0.1, 0.05, 0.05)
    whole = mesh_levels(da.from_array(volume, chunks=64), [1], (0, 0, 0), spacing, sigma=1.0, memory_edge=256, viewer_edge=256)[0]
    cut = mesh_levels(da.from_array(volume, chunks=64), [1], (0, 0, 0), spacing, sigma=1.0, memory_edge=128, viewer_edge=32)[0]
    assert len(whole.fragments) == 1 and len(cut.fragments) > 8
    xyz, faces, _ = _mesh(cut)
    assert (_edges(faces) == 2).all()                       # closed: every edge has a face on either side, so no wall and no gap at a border
    whole_xyz, whole_faces, _ = _mesh(whole)
    assert abs(_area(xyz, faces) / _area(whole_xyz, whole_faces) - 1) < 1e-4
    assert abs(len(faces) / len(whole_faces) - 1) < 1e-6    # and no triangle twice


def test_a_memory_chunk_must_hold_whole_viewer_chunks():
    import pytest
    with pytest.raises(ValueError):
        mesh_levels(da.from_array(_sphere(5), chunks=16), [1], (0, 0, 0), (1, 1, 1), sigma=1.0, memory_edge=192, viewer_edge=128)


def test_every_level_is_a_closed_surface_that_keeps_the_labels_apart(raw_tiles):
    volume = _sphere(10, centre=(20, 20, 16), label=1) + _sphere(10, centre=(20, 20, 32), label=2)
    levels = mesh_levels(da.from_array(volume, chunks=16), [1, 2], (0, 0, 0), (0.1, 0.1, 0.1), sigma=1.0, memory_edge=128, viewer_edge=16)
    assert len(levels) >= 3
    for level in levels[:3]:
        xyz, faces, ids = _mesh(level)
        assert set(ids.tolist()) == {0, 1}
        for i in (0, 1):
            mine = faces[ids[faces[:, 0]] == i]
            assert (_edges(mine) == 2).all(), level.error_phys


def test_pooling_keeps_a_thin_object_and_the_majority_label():
    volume = np.zeros((8, 8, 8), np.uint16)
    volume[3, 3, :] = 7                                    # a line one voxel wide
    volume[4:, 4:, 4:] = 2
    volume[4, 4, 4] = 3
    out = pooled(volume, (2, 2, 2))
    assert out.shape == (4, 4, 4)
    assert (out[1, 1, :] == 7).all()
    assert out[2, 2, 2] == 2 and out[0, 0, 0] == 0


def test_a_last_chunk_narrower_than_the_halo_leaves_every_tile_its_own_cell():
    volume = np.zeros((20, 20, 130), np.uint16)            # with a border of 2 on either side the last chunk of a memory chunk of 128 is 6 samples
    volume[5:15, 5:15, 5:126] = 1
    levels = mesh_levels(da.from_array(volume, chunks=32), [1], (0, 0, 0), (1, 1, 1), sigma=1.0, memory_edge=128, viewer_edge=64)
    for level in levels:
        cells = [f.cell for f in level.fragments]
        assert len(cells) == len(set(cells)), (level.error_phys, cells)


def test_two_labels_that_touch_each_keep_to_their_own_side(raw_tiles):
    volume = np.zeros((24, 24, 24), np.uint16)
    volume[6:18, 6:18, 6:12] = 1
    volume[6:18, 6:18, 12:18] = 2
    levels = mesh_levels(da.from_array(volume, chunks=16), [1, 2], (0, 0, 0), (1, 1, 1), sigma=1.0, memory_edge=128, viewer_edge=16)
    xyz, _, ids = _mesh(levels[0])
    # x is the last array axis: the voxels of label 1 end at 11.5 and label 2's start there; each surface stays within half a voxel of that
    assert xyz[ids == 0][:, 0].max() < 12 and xyz[ids == 1][:, 0].min() > 11


def test_irregular_labels_give_one_tile_per_cell():
    from scipy import ndimage as ndi
    noise = ndi.gaussian_filter(np.random.default_rng(3).random((40, 40, 200)), 2)
    volume = (noise > np.percentile(noise, 55)).astype(np.uint16) * (1 + (np.indices((40, 40, 200))[2] > 99)).astype(np.uint16)
    levels = mesh_levels(da.from_array(volume, chunks=64), [1, 2], (0, 0, 0), (1, 1, 1), sigma=1.0, memory_edge=128, viewer_edge=32)
    assert all(len({f.cell for f in level.fragments}) == len(level.fragments) for level in levels)


def test_a_memory_chunk_must_be_at_least_the_halo():
    with pytest.raises(ValueError):
        mesh_levels(da.from_array(_sphere(5), chunks=16), [1], (0, 0, 0), (1, 1, 1), sigma=30.0, memory_edge=64, viewer_edge=64)


def test_labels_whose_voxels_touch_at_an_edge_or_a_corner_are_still_closed_surfaces(raw_tiles):
    from scipy import ndimage as ndi
    from organella.geometry.fit import topology_defects
    noise = ndi.gaussian_filter(np.random.default_rng(5).random((30, 30, 30)), 0.7)
    volume = np.pad((noise > np.percentile(noise, 60)).astype(np.uint16) * (1 + (np.indices((30, 30, 30))[1] > 14)), 1)
    levels = mesh_levels(da.from_array(volume, chunks=32), [1, 2], (0, 0, 0), (1, 1, 1), sigma=1.0, memory_edge=128, viewer_edge=128)
    xyz, faces, ids = _mesh(levels[0])
    for label in (0, 1):
        own = faces[ids[faces[:, 0]] == label]
        assert (_edges(own) == 2).all(), label
        assert topology_defects(own) == 0, label


def test_a_volume_with_longer_voxels_along_one_axis_halves_the_others_first():
    from organella.geometry.meshing.pyramid import strides
    assert strides((132, 1000, 1000), (0.05, 0.0184, 0.0184), 128)[:4] == [(1, 1, 1), (1, 2, 2), (2, 4, 4), (4, 8, 8)]
    assert strides((300, 300, 300), (1, 1, 1), 128) == [(1, 1, 1), (2, 2, 2), (4, 4, 4)]


def test_every_tile_of_an_anisotropic_volume_hangs_under_one_of_the_next_level():
    from organella.geometry.tileset import tileset
    volume = _sphere(20, size=120, centre=(24, 60, 60))[:48]
    levels = mesh_levels(da.from_array(volume, chunks=32), [1], (0, 0, 0), (0.1, 0.03, 0.03), sigma=1.0, memory_edge=128, viewer_edge=32)
    names = {(l, f.cell): f"{l}" for l, level in enumerate(levels) for f in level.fragments}
    assert len(tileset(levels, names)["root"]["children"]) == len(levels[-1].fragments)


def test_a_mask_too_big_at_every_level_a_stored_mesh_may_come_from_keeps_a_coarser_one_within_the_limit():
    from organella.geometry.meshing.stored import DEEPEST_STORED, stored_surfaces
    levels = mesh_levels(da.from_array(_sphere(20, size=96), chunks=32), [1], (0, 0, 0), (1, 1, 1), sigma=1.0, memory_edge=128, viewer_edge=16)
    counts = [sum(f.vertices for f in level.fragments) for level in levels]
    limit = counts[DEEPEST_STORED + 1]
    assert len(levels) > DEEPEST_STORED + 1 and counts[DEEPEST_STORED] > limit
    (xyz, _), = stored_surfaces(levels, 1, limit)
    assert 0 < len(xyz) <= limit
