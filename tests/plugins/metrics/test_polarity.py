import dask.array as da
import numpy as np
import polars as pl
from scipy import ndimage

from organella.plugins.metrics.depth import boundary_voxels, depth_phys
from organella.plugins.metrics.elongation import aspect_ratio
from organella.arrays.aggregation import PerCell
from organella.plugins.metrics.polarity import _spread_of_labels, _spreads, polarity


def test_elevation_and_centre_direction():
    got = polarity(np.array([[2.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 3.0, 3.0]]))
    assert got["polar_dist"].tolist() == [2.0, 0.0, np.hypot(3, 3)]
    assert got["polar_el_deg"][0] == 90.0
    assert np.isnan(got["polar_nz"][1]) and np.isnan(got["polar_az_deg"][1])
    assert got["polar_az_deg"][2] == 45.0


def test_a_plane_has_one_angle():
    got = polarity(np.array([[0.0, 1.0], [1.0, 0.0]]))
    assert sorted(got) == ["polar_angle_deg", "polar_dist", "polar_nx", "polar_ny"]
    assert got["polar_angle_deg"].tolist() == [0.0, 90.0]


def test_aspect_ratio_is_sqrt_eigenvalue_ratio():
    assert aspect_ratio(np.array([np.diag([16.0, 4.0, 1.0]), np.diag([1.0, 1.0, 1.0])])).tolist() == [4.0, 1.0]


def test_point_line_plane_have_no_aspect():
    point, line, plane = np.zeros((3, 3)), np.diag([9.0, 1e-17, 1e-17]), np.diag([4.0, 4.0, 1e-15])
    assert np.isnan(aspect_ratio(np.array([point, line, plane]))).all()


def test_depth_is_the_distance_to_the_surface_between_voxels():
    """In a slab the surface lies half a voxel beyond the outermost voxel centre: a voxel i from the face is (i + 0.5) deep."""
    mask = np.zeros((20, 30, 30), bool)
    mask[3:17, :, :] = True                      # a slab through the whole volume along z
    voxel = np.array([0.3, 0.05, 0.05])
    chunked = da.from_array(mask, chunks=7)
    outside, within = boundary_voxels(chunked).compute(), boundary_voxels(chunked, inside=True).compute()
    assert {tuple(v) for v in within[:, :1]} == {(3,), (16,)} and {tuple(v) for v in outside[:, :1]} == {(2,), (17,)}
    at = np.array([[3.0, 9, 9], [4.0, 9, 9], [9.0, 9, 9], [16.0, 9, 9], [3.5, 9, 9]])
    expected = np.minimum(at[:, 0] - 2.5, 16.5 - at[:, 0]) * 0.3
    np.testing.assert_allclose(depth_phys(outside, within, voxel, at), expected, atol=1e-9)


def test_depth_agrees_with_the_distance_transform_between_the_two_sets():
    """Never farther than the nearest outside voxel centre, and not more than half a voxel nearer."""
    mask = np.zeros((20, 30, 30), bool)
    mask[3:17, 4:26, 5:27] = True
    voxel = np.array([0.1, 0.05, 0.05])
    inside = np.argwhere(mask)[::37]
    chunked = da.from_array(mask, chunks=7)
    outside, within = boundary_voxels(chunked).compute(), boundary_voxels(chunked, inside=True).compute()
    to_outside = ndimage.distance_transform_edt(mask, sampling=voxel)[tuple(inside.T)]
    got = depth_phys(outside, within, voxel, inside.astype(float))
    assert (got <= to_outside + 1e-9).all() and (got >= to_outside - voxel.max() / 2 - 1e-9).all()


def test_aspect_ratio_of_voxel_blocks_is_the_ratio_of_their_sides():
    """A block is not its voxel centres: each voxel is a cube with its own spread. Exact for any thickness, even one voxel."""
    import polars as pl
    from organella.plugins.metrics.elongation import covariance
    for shape, truth in (((1, 1, 10), 10.0), ((1, 5, 10), 10.0), ((2, 2, 10), 5.0), ((3, 3, 30), 10.0), ((4, 4, 4), 1.0)):
        centres = np.indices(shape).reshape(3, -1).astype(float)
        spread = np.cov(centres, bias=True)
        stats = pl.DataFrame({f"v{i}{j}": [spread[i, j]] for i in range(3) for j in range(i, 3)})
        got = aspect_ratio(covariance(stats, np.ones(3)))[0]
        np.testing.assert_allclose(got, truth, rtol=1e-9)
    stats = pl.DataFrame({f"v{i}{j}": [0.0] for i in range(3) for j in range(i, 3)})
    np.testing.assert_allclose(aspect_ratio(covariance(stats, np.array([0.1, 0.2, 0.2])))[0], 2.0)      # a single voxel is as long as its edges


def test_nearest_other_instance_stops_at_the_reach():
    from organella.plugins.metrics.position import nearest_other
    points = np.array([[0.0, 0, 0], [1.0, 0, 0], [10.0, 0, 0]])
    assert nearest_other(points, None).tolist() == [1.0, 1.0, 9.0]
    assert nearest_other(points, 3.0).tolist() == [1.0, 1.0, 3.0]


def _spread_of_each(labels, edge, centre):
    """The standard deviation of the angle to the mean direction, label by label, from all of an instance's voxels at once."""
    found = {}
    for label in np.unique(labels)[1:]:
        offsets = np.argwhere(labels == label) * edge - centre
        radius = np.linalg.norm(offsets, axis=1)
        unit = offsets[radius > 0] / radius[radius > 0, None]
        if len(unit) < 3:
            found[int(label)] = np.nan
            continue
        mean = unit.mean(axis=0)
        mean = mean / np.linalg.norm(mean)
        found[int(label)] = np.degrees(np.arccos(np.clip(unit @ mean, -1, 1))).std()
    return found


def test_spread_summed_over_chunks_equals_whole_instance():
    """Instances that run across several chunks, one with two voxels and one on the centre, in chunks of 5 and in one."""
    rng = np.random.default_rng(1)
    labels = np.zeros((20, 24, 24), np.uint16)
    labels[2:18, 3:6, 3:20] = 1
    labels[10:14, 8:22, 5:9] = 2
    labels[0, 0, :2] = 3
    labels[rng.random(labels.shape) < 0.002] = 4
    edge, centre = np.array([0.1, 0.05, 0.05]), np.array([1.0, 0.6, 0.6])
    stats = pl.DataFrame({"id": [int(i) for i in np.unique(labels)[1:]]})
    expected = _spread_of_each(labels, edge, centre)
    for chunks in (5, (20, 24, 24)):
        data = da.from_array(labels, chunks=chunks)
        got = _spread_of_labels(_spreads(data, edge, PerCell({1: centre}), da.ones_like(data, dtype=np.uint8))[1], stats)
        np.testing.assert_allclose(got, [expected[i] for i in stats["id"]], atol=1e-6, equal_nan=True)
