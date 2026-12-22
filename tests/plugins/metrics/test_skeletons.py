from types import SimpleNamespace
import dask.array as da
import numpy as np
import pytest

from organella.core.settings import Settings
from organella.plugins.metrics.skeletons import SkeletonParams, _untraced, graph_metrics, prune_spurs, traced_labels, piecewise, turning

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


def traced(mask, params=SkeletonParams(), voxel=VOXEL, dtype=np.uint16, label=1):
    """What a run gives for ``label`` of a volume: read in chunks of the run's size (one chunk, for these volumes)."""
    return traced_labels(da.from_array(mask.astype(dtype), chunks=mask.shape), voxel, params, False, 0).get(label, _untraced(mask.ndim))


def traced_by_chunks(mask, edge, halo, params=SkeletonParams()):
    """The same, read in chunks of ``edge`` voxels with a halo of ``halo``."""
    return traced_labels(da.from_array(mask.astype(np.uint16), chunks=edge), VOXEL, params, False, halo)[1]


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


def test_a_fork_at_a_blunt_end_is_pruned_against_the_thickness_of_the_whole():
    """A fat rod's end forks where the radius is down to a voxel; the fork is short next to the rod, though long next to that radius."""
    class Forked:
        vertices = np.array([[0, 0, x] for x in range(8)] + [[1, 0, 9], [-1, 0, 9]], dtype=np.float32)
        edges = np.array([[i, i + 1] for i in range(7)] + [[7, 8], [7, 9]])
        radii = np.array([3.0] * 7 + [0.6, 0.4, 0.4])
    pruned = prune_spurs(Forked(), 2.0)
    assert len(pruned.vertices) == 9 and len(pruned.edges) == 8      # one prong of the fork gone, the other is the rod's end


def test_a_speck_has_no_branches():
    speck = np.zeros((16, 16, 16), bool)
    speck[8, 8, 8] = True
    result = traced(speck)
    assert result.branches == 0 and result.length_phys == 0.0 and np.isnan(result.tortuosity)


def test_plane_instance_has_one_branch():
    labels = np.zeros((30, 60), np.uint16)
    labels[12:17, 5:55] = 1
    result = _plane_trace(labels)
    assert result.branches == 1 and result.length_phys == pytest.approx(4.9, rel=0.1)


def _plane_trace(labels, spacing=(0.1, 0.1)):
    return traced(labels, voxel=spacing)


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


def test_every_label_of_a_chunk_is_traced_on_its_own():
    labels = np.zeros((16, 16, 60), np.uint16)
    labels[tube(labels.shape, [(4, 4, 6), (4, 4, 53)], 3.5)] = 1
    labels[tube(labels.shape, [(12, 12, 6), (12, 12, 53)], 3.5)] = 2
    one, two = traced(labels, label=1), traced(labels, label=2)
    assert one.branches == two.branches == 1 and len(one.tips) == len(two.tips) == 2
    assert one.length_phys == pytest.approx(two.length_phys, rel=0.02)


@pytest.mark.parametrize("name, mask", [
    ("tube", tube((24, 24, 120), [(12, 12, 6), (12, 12, 113)], 4.0)),
    ("bent", tube((40, 40, 120), [(8, 8, 8), (30, 25, 50), (12, 30, 112)], 4.0)),
    ("y", tube((40, 40, 120), [(20, 20, 6), (20, 20, 60), (8, 8, 113)], 4.0) | tube((40, 40, 120), [(20, 20, 60), (32, 32, 113)], 4.0)),
])
def test_a_skeleton_traced_by_chunks_is_the_whole_instances_within_a_tolerance(name, mask):
    """Chunks of 32 voxels, a tube crossing four of them: the same branches, and a length and tortuosity within a few per cent.
    The halo is a little under TEASAR's reach round a path (three radii and six voxels); a smaller one can leave a spur at a face."""
    whole, chunks = traced(mask), traced_by_chunks(mask, 32, 16)
    assert chunks.branches == whole.branches, name
    assert chunks.length_phys == pytest.approx(whole.length_phys, rel=0.05), name
    assert chunks.tortuosity == pytest.approx(whole.tortuosity, rel=0.05), name
    assert len(chunks.tips) == len(whole.tips)


def test_a_run_traces_every_instance_by_chunks():
    from organella.core import Kind, RowType, Sample, Structure, VoxelSize
    from organella.core.sample import Cells
    import polars as pl
    from organella.plugins.metrics.skeletons import Skeletons

    mask = tube((24, 24, 120), [(12, 12, 6), (12, 12, 113)], 4.0)
    stats = pl.DataFrame({"id": [1]})
    data = da.from_array(mask.astype(np.uint16), chunks=40)
    sample = Sample("s", None, VoxelSize(VOXEL), {"m": Structure("m", Kind.LABEL, data)}, None,
                    Cells(da.ones_like(data, dtype=np.uint8), (1,), {1: ""}, {1: (0.0, 0.0, 0.0)}, {1: tuple(slice(0, n) for n in data.shape)}))
    row = Skeletons().measure(sample, Settings(skeletons=frozenset({"m"})), {1: {"stats": {"m": stats}}})[1].rows[RowType.INSTANCE]
    assert row["instance_branches"][0] == 1 and row["instance_length"][0] > 8.0


def test_piecewise_sees_bends_a_wide_arc_hides():
    """A half circle of radius 5 µm: end to end it is π/2 from straight, but every 1 µm of it is nearly straight."""
    angle = np.linspace(0, np.pi, 2000)
    arc = np.stack([5 * np.cos(angle), 5 * np.sin(angle), np.zeros_like(angle)], axis=1)
    pieces = piecewise(arc, 1.0)
    ratios = pieces[:, 0] / pieces[:, 1]
    assert len(ratios) == 15 and ratios.min() >= 1.0        # 5π = 15.7 µm: fifteen pieces, the last 0.7 µm left out
    assert ratios.mean() == pytest.approx(0.2 / (2 * np.sin(0.1)), rel=1e-3)        # a 1 µm arc of radius 5 over its chord
    # A straight line wiggling every 0.5 µm: nearly straight end to end over its 10 µm, but bent within every piece.
    x = np.linspace(0, 10, 4001)
    wiggle = np.stack([x, 0.15 * np.sin(2 * np.pi * x / 0.5), np.zeros_like(x)], axis=1)
    w = piecewise(wiggle, 1.0)
    assert (w[:, 0] / w[:, 1]).mean() > 1.3


def _polyline(points):
    edges = np.stack([np.arange(len(points) - 1), np.arange(1, len(points))], axis=1)
    return SimpleNamespace(vertices=points, edges=edges)


def test_soam_of_a_half_circle_is_one_over_its_radius():
    """A half circle of radius 5 µm turns by π over 5π µm: 1/5 rad/µm. Resampled at 0.3 µm, the chords miss half a step at each end."""
    angle = np.linspace(0, np.pi, 4000)
    points = np.stack([5 * np.cos(angle), 5 * np.sin(angle), np.zeros_like(angle)], axis=1)
    branches, length, _, _, soam = graph_metrics(_polyline(points), 0.3)
    assert branches == 1 and length == pytest.approx(5 * np.pi, rel=1e-5)
    assert soam == pytest.approx(0.2, rel=0.03)


def test_soam_of_a_straight_line_is_zero():
    points = np.stack([np.linspace(0, 10, 500), np.zeros(500), np.zeros(500)], axis=1)
    assert graph_metrics(_polyline(points), 0.3)[4] == pytest.approx(0.0, abs=1e-6)


def test_soam_sees_a_wiggle_that_tortuosity_barely_sees():
    """A line wiggling a little every 2 µm is almost as long as it is wide, but it turns at every wiggle; a U of the same length
    turns once. The U is the more tortuous, the wiggle the one that turns more."""
    x = np.linspace(0, 20, 8001)
    wiggle = np.stack([x, 0.15 * np.sin(2 * np.pi * x / 2), np.zeros_like(x)], axis=1)
    angle = np.linspace(0, np.pi, 8001)
    u = np.stack([20 / np.pi * np.cos(angle), 20 / np.pi * np.sin(angle), np.zeros_like(angle)], axis=1)
    _, _, tw, _, sw = graph_metrics(_polyline(wiggle), 0.1)
    _, _, tu, _, su = graph_metrics(_polyline(u), 0.1)
    assert tu > tw and sw > su


def test_turning_counts_the_angle_between_steps():
    corner = np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0]], dtype=float)
    assert turning(corner, 1.0) == pytest.approx(np.pi / 2)


def test_piecewise_of_a_short_line_is_its_own():
    line = np.array([[0, 0, 0], [0.3, 0.4, 0], [0.6, 0, 0]], dtype=float)
    assert piecewise(line, 1.0).ravel().tolist() == pytest.approx([1.0, 0.6])


def test_piecewise_cuts_at_whole_pieces():
    """Three straight pieces and a 0.5 µm tail: each piece is straight, and the tail is not counted."""
    line = np.array([[0, 0, 0], [3.5, 0, 0]], dtype=float)
    assert piecewise(line, 1.0).ravel().tolist() == pytest.approx([1.0] * 6)


def test_traced_tube_has_a_local_tortuosity():
    straight = traced(tube((30, 30, 60), [(15, 15, 5), (15, 15, 55)], 3.5))
    assert 1.0 <= straight.tortuosity_local < 1.05
    assert 0.0 <= straight.soam < 0.1


def test_the_length_is_that_of_the_stored_skeleton():
    """The skeleton is smoothed once and measured as it is stored: its cable length is the sum of the lengths of its edges."""
    mask = tube((30, 30, 70), [(15, 8, 6), (15, 15, 30), (8, 22, 58), (22, 22, 62)], 3.5)
    result = traced_labels(da.from_array(mask.astype(np.uint16), chunks=mask.shape), VOXEL, SkeletonParams(), True, 0)[1]
    stored = np.linalg.norm(result.vertices[result.edges[:, 0]] - result.vertices[result.edges[:, 1]], axis=1).sum()
    assert result.length_phys == pytest.approx(stored, rel=1e-9)
