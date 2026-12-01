import dask
import dask.array as da
import numpy as np
import pytest

from organella.plugins.measurements.metrics.skeletons import SkeletonParams, lazy_skeleton
from organella.plugins.measurements.metrics.skeletons import prune_spurs

VOXEL = (0.1, 0.1, 0.1)


def tube(shape, points, radius):
    """A union of balls of ``radius`` voxels centred along a polyline of voxel coordinates."""
    z, y, x = np.indices(shape)
    mask = np.zeros(shape, bool)
    for (a, b) in zip(points[:-1], points[1:]):
        for t in np.linspace(0, 1, int(np.linalg.norm(np.subtract(b, a)) * 2) + 2):
            c = np.add(a, np.subtract(b, a) * t)
            mask |= (z - c[0]) ** 2 + (y - c[1]) ** 2 + (x - c[2]) ** 2 <= radius ** 2
    return mask


def traced(mask, params=SkeletonParams(), voxel=VOXEL, max_voxels=None, dtype=np.uint16):
    labels = mask.astype(dtype)
    where = np.argwhere(labels == 1)
    return dask.compute(lazy_skeleton(da.from_array(labels, chunks=16), where.min(axis=0), where.max(axis=0), 1,
                                      voxel, params, max_voxels))[0]


def test_straight_tube_is_one_branch():
    result = traced(tube((16, 16, 60), [(8, 8, 6), (8, 8, 53)], 3.5))
    assert result.branches == 1
    assert result.length_phys == pytest.approx((47 + 2 * 3.5) * 0.1, rel=0.06)   # a skeleton runs into the rounded ends
    assert 1.0 <= result.tortuosity < 1.05
    assert len(result.tips) == 2


def test_labels_stored_as_floats_are_traced_like_integers():
    mask = tube((16, 16, 60), [(8, 8, 6), (8, 8, 53)], 3.5)
    assert traced(mask, dtype=np.float32).branches == traced(mask).branches == 1


def test_y_has_three_branches_and_tips():
    result = traced(tube((40, 40, 60), [(20, 20, 5), (20, 20, 30)], 3.5) | tube((40, 40, 60), [(20, 20, 30), (6, 6, 52)], 3.5)
                    | tube((40, 40, 60), [(20, 20, 30), (34, 34, 52)], 3.5))
    assert result.branches == 3 and len(result.tips) == 3


def test_bent_tube_is_less_straight():
    straight = traced(tube((30, 30, 60), [(15, 15, 5), (15, 15, 55)], 3.5))
    bent = traced(tube((50, 30, 60), [(5, 15, 5), (5, 15, 30), (40, 15, 30), (40, 15, 55)], 3.5))
    assert bent.tortuosity > straight.tortuosity


class Hand:
    """A skeleton written down by hand: a 5-vertex path with a stub off its middle."""

    def __init__(self, stub_at):
        self.vertices = np.array([[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3], [0, 0, 4], [stub_at, 0, 2]], dtype=np.float32)
        self.edges = np.array([[0, 1], [1, 2], [2, 3], [3, 4], [2, 5]])
        self.radii = np.full(6, 1.0)


def test_short_stub_is_pruned():
    short, long = prune_spurs(Hand(0.5), 2.0), prune_spurs(Hand(3.0), 2.0)
    assert len(short.vertices) == 5 and len(long.vertices) == 6
    assert len(prune_spurs(Hand(0.5), 0.0).vertices) == 6      # 0 keeps everything


def test_size_cap_and_speck():
    big = traced(tube((16, 16, 60), [(8, 8, 6), (8, 8, 53)], 3.5), max_voxels=100)
    assert np.isnan(big.branches) and np.isnan(big.length_phys)
    speck = np.zeros((16, 16, 16), bool)
    speck[8, 8, 8] = True
    result = traced(speck)
    assert result.branches == 0 and result.length_phys == 0.0 and np.isnan(result.tortuosity)


def test_plane_instance_has_one_branch():
    labels = np.zeros((30, 60), np.uint16)
    labels[12:17, 5:55] = 1
    where = np.argwhere(labels == 1)
    result = dask.compute(lazy_skeleton(da.from_array(labels, chunks=16), where.min(axis=0), where.max(axis=0), 1,
                                        (0.1, 0.1), SkeletonParams(), None))[0]
    assert result.branches == 1 and result.length_phys == pytest.approx(4.9, rel=0.1)
