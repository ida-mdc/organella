import struct
import dask.array as da
import numpy as np

from organella.core.settings import SkeletonParams
from organella.geometry import shapes
from organella.plugins.metrics.skeletons import traced_labels

SPACING = (0.1, 0.1, 0.1)


def tube(shape, points, radius):
    z, y, x = np.indices(shape)
    mask = np.zeros(shape, bool)
    for a, b in zip(points[:-1], points[1:]):
        for t in np.linspace(0, 1, int(np.linalg.norm(np.subtract(b, a)) * 2) + 2):
            c = np.add(a, np.subtract(b, a) * t)
            mask |= (z - c[0]) ** 2 + (y - c[1]) ** 2 + (x - c[2]) ** 2 <= radius ** 2
    return mask


def ball(shape, centre, radius):
    z, y, x = np.indices(shape)
    return (z - centre[0]) ** 2 + (y - centre[1]) ** 2 + (x - centre[2]) ** 2 <= radius ** 2


def line_of(labels):
    """The smoothed centre line of label 1, from its skeleton."""
    traced = traced_labels(da.from_array(labels, chunks=labels.shape), SPACING, SkeletonParams(), True, 0)[1]
    return shapes.line_of(traced.vertices, traced.edges, traced.radii)


def test_a_tube_across_chunks_gets_the_radii_a_whole_read_gives_and_fits_every_piece():
    labels = tube((24, 24, 120), [(12, 12, 6), (12, 12, 113)], 4.0).astype(np.uint16)
    line = line_of(labels)
    chunked = shapes.tube_radii(da.from_array(labels, chunks=(24, 24, 32)), {1: line}, SPACING)[1]
    whole = shapes.tube_radii(da.from_array(labels, chunks=labels.shape), {1: line}, SPACING)[1]
    np.testing.assert_allclose(chunked, whole, rtol=1e-9)
    shape = shapes.Shape("tube", line=line, radii=chunked)
    assert shapes.fitting(da.from_array(labels, chunks=(24, 24, 32)), {1: shape}, SPACING) == {1: True}


def test_an_ellipsoid_that_fits_an_instance_fits_each_piece_of_it_and_one_that_does_not_fits_none():
    labels = ball((40, 40, 40), (20, 20, 20), 8.0).astype(np.uint16)
    centre = np.argwhere(labels).mean(axis=0)
    right = shapes.Shape("ellipsoid", payload=shapes.ellipsoid_of(np.cov(np.argwhere(labels).T), centre, np.array(SPACING), int(labels.sum())))
    wrong = shapes.Shape("ellipsoid", payload=shapes.ellipsoid_of(np.cov(np.argwhere(labels).T), centre, np.array(SPACING), int(labels.sum() * 3)))
    for chunks in (40, 20, 13):
        assert shapes.fitting(da.from_array(labels, chunks=chunks), {1: right}, SPACING) == {1: True}, chunks
        assert shapes.fitting(da.from_array(labels, chunks=chunks), {1: wrong}, SPACING) == {1: False}, chunks


def test_a_shape_with_no_voxels_does_not_fit():
    labels = ball((20, 20, 20), (10, 10, 10), 4.0).astype(np.uint16)
    payload = shapes.ellipsoid_of(np.eye(3) * 4, np.array([10.0, 10.0, 10.0]), np.array(SPACING), 100)
    assert shapes.fitting(da.from_array(labels, chunks=10), {2: shapes.Shape("ellipsoid", payload=payload)}, SPACING) == {2: False}


def test_an_instance_one_voxel_thick_gets_an_ellipsoid_as_thick_as_a_voxel_and_as_wide_as_itself():
    labels = np.zeros((5, 12, 12), np.uint16)
    labels[2, 3:9, 3:9] = 1                                    # a 6 x 6 square, one voxel thick
    points = np.argwhere(labels)
    payload = shapes.ellipsoid_of(np.cov(points.T, bias=True), points.mean(axis=0), np.array(SPACING), len(points))
    diameters = np.sort(2 * np.array(struct.unpack("<15f", payload)[3:6]) / np.array(SPACING).min())  # stored as semi-axes
    assert 0.8 < diameters[0] < 2.0 and 5.0 < diameters[2] < 9.0, diameters
