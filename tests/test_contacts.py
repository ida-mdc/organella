import dask.array as da
import numpy as np
from scipy import ndimage

from organella.model.core import VoxelSize
from organella.model.measure.contacts import lazy_gaps, merged
from organella.model.measure.windows import compute_in_batches


def brute_force(labels, spacing, max_gap):
    """The smallest voxel-to-voxel distance of every pair of instances, from one transform per instance."""
    found = {}
    ids = [i for i in np.unique(labels) if i]
    for a in ids:
        distance = ndimage.distance_transform_edt(labels != a, sampling=spacing)
        for b in ids:
            if b > a and (gap := distance[labels == b].min()) <= max_gap:
                found[(int(a), int(b))] = gap
    return found


def _instances():
    labels = np.zeros((30, 40, 40), np.uint16)
    labels[2:8, 3:12, 3:12] = 1
    labels[8:14, 3:12, 3:12] = 2          # shares a face with 1
    labels[10:16, 14:20, 3:12] = 3        # a few voxels from 2
    labels[22:28, 30:38, 30:38] = 4       # far from everything
    labels[22:28, 25:29, 30:38] = 5       # 1-3 voxels from 4
    return labels


def _checked_against_a_transform_per_instance():
    labels = _instances()
    voxel_size, max_gap = VoxelSize((0.1, 0.05, 0.05)), 0.4
    data = da.from_array(labels, chunks=9)
    lazies = []
    for label in np.unique(labels)[1:]:
        where = np.argwhere(labels == label)
        lazies.append(lazy_gaps(data, where.min(axis=0), where.max(axis=0), int(label), voxel_size, max_gap))
    table = merged(compute_in_batches(lazies, batch=3), "m")
    got = {(a, b): gap for a, b, gap in zip(table["contact_label_a"], table["contact_label_b"], table["contact_gap_um"])}
    expected = brute_force(labels, voxel_size.um, max_gap)
    assert got.keys() == expected.keys() and got
    np.testing.assert_allclose([got[k] for k in expected], list(expected.values()), rtol=1e-6)


def test_the_gaps_between_instances_equal_a_transform_per_instance_across_chunk_borders():
    _checked_against_a_transform_per_instance()


def test_an_instance_searched_in_tiles_finds_the_same_gaps(monkeypatch):
    """Tiles of 7 voxels, far smaller than the instances, so every pair is found across a tile border or two."""
    from organella.model.measure import contacts
    monkeypatch.setattr(contacts, "WHOLE_WINDOW_VOXELS", 1)
    monkeypatch.setattr(contacts, "TILE_EDGE", 7)
    _checked_against_a_transform_per_instance()


def test_no_pairs_gives_an_empty_table_with_its_columns():
    assert merged([], "m").columns == ["contact_entity", "contact_label_a", "contact_label_b", "contact_gap_um"]


def test_a_gap_exactly_as_wide_as_the_limit_is_a_contact():
    from organella.model.measure.contacts import _gaps_around
    for voxel, steps, limit in ((0.1, 3, 0.3), (0.04, 7, 0.28), (0.01, 3, 0.03)):
        window = np.zeros((3, 3, 20), np.uint8)
        window[:, :, 2], window[:, :, 2 + steps] = 1, 2
        pairs = _gaps_around(window, 1, (voxel,) * 3, limit)
        assert pairs.height == 1, (voxel, steps, limit)
        assert _gaps_around(window, 1, (voxel,) * 3, limit * 0.98).height == 0     # a limit just under the gap is no contact
