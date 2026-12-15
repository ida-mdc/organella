import dask
import dask.array as da
import numpy as np
import pytest

from organella.plugins.metrics.skeletons import SkeletonParams, lazy_skeleton, prune_spurs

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


def _plane_trace(labels, spacing=(0.1, 0.1)):
    where = np.argwhere(labels == 1)
    return dask.compute(lazy_skeleton(da.from_array(labels, chunks=32), where.min(axis=0), where.max(axis=0), 1, spacing, SkeletonParams(), None))[0]


def test_a_junction_in_a_plane_is_one_node_not_a_triangle_of_them():
    plus = np.zeros((61, 61), np.uint16)
    plus[27:34, 5:56] = 1
    plus[5:56, 27:34] = 1
    tee = np.zeros((61, 61), np.uint16)
    tee[5:12, 5:56] = 1
    tee[5:56, 27:34] = 1
    cross, t = _plane_trace(plus), _plane_trace(tee)
    assert cross.branches == 4 and t.branches == 3
    # The plus is two bars of 50 pixels, the tee a bar of 50 and a stem of 45 pixels (the skeleton stops half a bar-width short of
    # each end): the junction adds no length of its own.
    assert cross.length_phys == pytest.approx(2 * 4.4, rel=0.1) and t.length_phys == pytest.approx(4.4 + 4.6, rel=0.1)


def test_a_ring_next_to_a_cross_in_one_label_keeps_its_own_branch():
    from organella.plugins.metrics.skeletons import _branch_segments
    # A cross (one junction, four tips) and a ring of six vertices, as an adjacency list of a skeleton graph.
    cross = {0: [1, 2, 3, 4], 1: [0], 2: [0], 3: [0], 4: [0]}
    ring = {5 + i: [5 + (i - 1) % 6, 5 + (i + 1) % 6] for i in range(6)}
    adjacent = [sorted(cross.get(v, ring.get(v, []))) for v in range(11)]
    degree = np.array([len(a) for a in adjacent])
    segments = _branch_segments(adjacent, degree)
    assert len(segments) == 4 + 1


def test_tracing_one_instance_leaves_the_instances_beside_it_alone():
    from organella.plugins.metrics.skeletons import _trace_volume
    window = np.zeros((16, 16, 60), np.uint16)
    window[tube(window.shape, [(4, 4, 6), (4, 4, 53)], 3.5)] = 1
    window[tube(window.shape, [(12, 12, 6), (12, 12, 53)], 3.5)] = 2
    window = np.asfortranarray(window)           # a chunk in this order is traced as it is, not copied
    before = window.copy()
    skeleton = _trace_volume(window, 1, np.zeros(3), VOXEL, SkeletonParams())
    assert skeleton is not None and len(skeleton.vertices) > 2
    assert np.array_equal(window, before)         # label 2 is still there for its own trace


def _by_chunks(mask, edge, halo, params=SkeletonParams()):
    from organella.plugins.metrics.skeletons import chunk_skeletons
    return chunk_skeletons(da.from_array(mask.astype(np.uint16), chunks=edge), np.array([1]), VOXEL, params, edge=edge, halo=halo)[1]


@pytest.mark.parametrize("name, mask", [
    ("tube", tube((24, 24, 120), [(12, 12, 6), (12, 12, 113)], 4.0)),
    ("bent", tube((40, 40, 120), [(8, 8, 8), (30, 25, 50), (12, 30, 112)], 4.0)),
    ("y", tube((40, 40, 120), [(20, 20, 6), (20, 20, 60), (8, 8, 113)], 4.0) | tube((40, 40, 120), [(20, 20, 60), (32, 32, 113)], 4.0)),
])
def test_a_skeleton_traced_by_chunks_is_the_whole_instances_within_a_tolerance(name, mask):
    """Chunks of 32 voxels, a tube crossing four of them: the same branches, and a length and tortuosity within a few per cent.
    The halo is a little under TEASAR's reach round a path (three radii and six voxels); a smaller one can leave a spur at a face."""
    whole, chunks = traced(mask), _by_chunks(mask, 32, 16)
    assert chunks.branches == whole.branches, name
    assert chunks.length_phys == pytest.approx(whole.length_phys, rel=0.05), name
    assert chunks.tortuosity == pytest.approx(whole.tortuosity, rel=0.05), name
    assert len(chunks.tips) == len(whole.tips)


def test_the_instances_over_the_size_cap_are_traced_by_chunks_in_a_run():
    from organella.core.settings import Settings
    from organella.plugins.metrics.skeletons import Skeletons
    import polars as pl
    from organella.core import Kind, Sample, Structure, VoxelSize

    mask = tube((24, 24, 120), [(12, 12, 6), (12, 12, 113)], 4.0)
    labels = mask.astype(np.uint16)
    where = np.argwhere(mask)
    stats = pl.DataFrame({"id": [1], "count": [int(mask.sum())], **{f"lo{i}": [int(where.min(axis=0)[i])] for i in range(3)}, **{f"hi{i}": [int(where.max(axis=0)[i])] for i in range(3)}})
    sample = Sample("s", None, VoxelSize(VOXEL), {"m": Structure("m", Kind.LABEL, da.from_array(labels, chunks=40))}, None)
    result = Skeletons().measure(sample, Settings(skeletons=frozenset({"m"}), max_skeleton_voxels=1000), {"stats": {"m": stats}})
    from organella.core import RowType
    row = result.rows[RowType.INSTANCE]
    assert row["instance_branches"][0] == 1 and row["instance_length"][0] > 8.0
