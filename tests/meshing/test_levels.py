import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from organella.geometry.levels import Level
from organella.geometry.tileset import read_glb_with_ids
from organella.meshing.levels import mesh_levels
from organella.meshing.pyramid import pooled

import dask.array as da


def _sphere(radius, size=48, centre=None, label=1):
    grid = np.indices((size,) * 3).astype(float)
    centre = np.full(3, (size - 1) / 2) if centre is None else np.asarray(centre, float)
    return ((((grid - centre.reshape(3, 1, 1, 1)) ** 2).sum(axis=0)) <= radius ** 2).astype(np.uint16) * label


def _mesh(level: Level, tolerance=5e-4):
    """The tiles of a level as one mesh per id, their borders welded (the tiles are separate files, so this is what a test must do)."""
    parts = [read_glb_with_ids(f.tile) for f in level.fragments]
    xyz = np.concatenate([p[0] for p in parts])
    offset = np.cumsum([0] + [len(p[0]) for p in parts])[:-1]
    faces = np.concatenate([p[1] + o for p, o in zip(parts, offset, strict=True)])
    ids = np.concatenate([p[2] for p in parts])
    pairs = cKDTree(np.column_stack([xyz, ids * 1e6])).query_pairs(tolerance, output_type="ndarray")
    _, root = connected_components(coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(xyz),) * 2), directed=False)
    first = np.unique(root, return_index=True)[1]
    return xyz[first], root[faces], ids[first]


def _edges(faces):
    both = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    return np.unique(both, axis=0, return_counts=True)[1]


def _area(xyz, faces):
    c = np.cross(xyz[faces[:, 1]] - xyz[faces[:, 0]], xyz[faces[:, 2]] - xyz[faces[:, 0]])
    return float(np.linalg.norm(c, axis=1).sum() / 2)


def test_chunks_of_a_sphere_make_one_closed_surface_without_overlap():
    volume, spacing = _sphere(15), (0.1, 0.05, 0.05)
    whole = mesh_levels(da.from_array(volume, chunks=64), [1], (0, 0, 0), spacing, memory_edge=64, viewer_edge=64)[0]
    cut = mesh_levels(da.from_array(volume, chunks=16), [1], (0, 0, 0), spacing, memory_edge=32, viewer_edge=16)[0]
    assert len(whole.fragments) == 1 and len(cut.fragments) > 8
    xyz, faces, _ = _mesh(cut)
    assert (_edges(faces) == 2).all()                       # closed: every edge has a face on either side, so no wall and no gap at a border
    whole_xyz, whole_faces, _ = _mesh(whole)
    assert abs(_area(xyz, faces) / _area(whole_xyz, whole_faces) - 1) < 1e-4
    assert abs(len(faces) / len(whole_faces) - 1) < 1e-6    # and no triangle twice


def test_a_memory_chunk_must_hold_whole_viewer_chunks():
    import pytest
    with pytest.raises(ValueError):
        mesh_levels(da.from_array(_sphere(5), chunks=16), [1], (0, 0, 0), (1, 1, 1), memory_edge=24, viewer_edge=16)


def test_every_level_is_a_closed_surface_that_keeps_the_labels_apart():
    volume = _sphere(10, centre=(20, 20, 16), label=1) + _sphere(10, centre=(20, 20, 32), label=2)
    levels = mesh_levels(da.from_array(volume, chunks=16), [1, 2], (0, 0, 0), (0.1, 0.1, 0.1), memory_edge=32, viewer_edge=16)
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
    out = pooled(da.from_array(volume, chunks=4)).compute()
    assert out.shape == (4, 4, 4)
    assert (out[1, 1, :] == 7).all()
    assert out[2, 2, 2] == 2 and out[0, 0, 0] == 0
