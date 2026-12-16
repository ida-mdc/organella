import dask
import dask.array as da
import numpy as np
from scipy import ndimage

from organella.core import VoxelSize
from organella.plugins.metrics.contacts import _boundaries, _gaps_to_larger, chunk_gaps, merged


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


def _checked_against_a_transform_per_instance(chunks):
    labels = _instances()
    voxel_size, max_gap = VoxelSize((0.1, 0.05, 0.05)), 0.4
    table = merged([dask.compute(chunk_gaps(da.from_array(labels, chunks=chunks), voxel_size, max_gap))[0]], "m")
    got = {(a, b): gap for a, b, gap in zip(table["contact_label_a"], table["contact_label_b"], table["contact_gap"])}
    expected = brute_force(labels, voxel_size.size, max_gap)
    assert got.keys() == expected.keys() and got
    np.testing.assert_allclose([got[k] for k in expected], list(expected.values()), rtol=1e-6)


def test_gaps_equal_transform_across_chunks():
    """Chunks of 9 and of 7 voxels, far smaller than the instances, so every pair is found across a chunk border or two."""
    for chunks in (9, 7, (30, 40, 40), (30, 13, 40), (4, 40, 40)):
        _checked_against_a_transform_per_instance(chunks)


def test_no_pairs_gives_empty_table():
    assert merged([], "m").columns == ["contact_entity", "contact_label_a", "contact_label_b", "contact_gap"]


def test_gap_at_the_limit_is_a_contact():
    for voxel, steps, limit in ((0.1, 3, 0.3), (0.04, 7, 0.28), (0.01, 3, 0.03)):
        window = np.zeros((3, 3, 20), np.uint8)
        window[:, :, 2], window[:, :, 2 + steps] = 1, 2
        found, _ = _gaps_to_larger(window, _boundaries(window), window == 1, 1, (voxel,) * 3, limit)
        assert len(found) == 1, (voxel, steps, limit)
        assert len(_gaps_to_larger(window, _boundaries(window), window == 1, 1, (voxel,) * 3, limit * 0.98)[0]) == 0     # a limit just under the gap is no contact
