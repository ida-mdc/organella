import dask.array as da
import numpy as np
import SimpleITK as sitk

from organella.arrays.windows import compute_in_batches
from organella.plugins.metrics.surface import lazy_boundary


def itk_on_the_whole_volume(labels, spacing):
    image = sitk.GetImageFromArray(labels.astype(np.uint32))
    image.SetSpacing(tuple(reversed(spacing)))
    statistics = sitk.LabelShapeStatisticsImageFilter()
    statistics.SetComputePerimeter(True)
    statistics.Execute(image)
    return {int(i): (statistics.GetPerimeter(i), statistics.GetRoundness(i)) for i in statistics.GetLabels()}


def test_window_matches_itk_on_whole_volume():
    rng = np.random.default_rng(2)
    labels = np.zeros((24, 40, 40), np.uint16)
    labels[0:10, 5:20, 5:20] = 1                    # touches the volume's z edge
    labels[12:20, 22:38, 3:15] = 2
    labels[12:20, 22:38, 15:25] = 3                 # a neighbour sharing a face with 2
    labels *= rng.random(labels.shape) > 0.03
    spacing = (0.1, 0.04, 0.05)
    expected = itk_on_the_whole_volume(labels, spacing)
    data = da.from_array(labels, chunks=9)
    lazies = []
    for label in (1, 2, 3):
        coords = np.argwhere(labels == label)
        lazies.append(lazy_boundary(data, coords.min(axis=0), coords.max(axis=0), label, spacing, 10**9))
    for label, frame in zip((1, 2, 3), compute_in_batches(lazies, batch=2)):
        np.testing.assert_allclose([frame["boundary"][0], frame["roundness"][0]], expected[label], rtol=1e-9)


def test_big_box_is_read_coarser():
    labels = np.zeros((40, 40, 40), np.uint8)
    labels[5:35, 5:35, 5:35] = 1
    frame, = compute_in_batches([lazy_boundary(da.from_array(labels, chunks=16), np.array([5, 5, 5]), np.array([34, 34, 34]),
                                            None, (0.1, 0.1, 0.1), 4000)], batch=1)
    assert 0.7 < frame["roundness"][0] <= 1.05      # a cube is somewhat round, and the estimate is finite


def test_coarsening_keeps_what_is_thinner_than_the_step():
    """A sheet one voxel thick, read every n-th voxel, was lost half the time; coarsened by 'any' it keeps its area."""
    sheet = np.zeros((64, 64, 64), np.uint8)
    sheet[31:32, 8:56, 8:56] = 1
    data = da.from_array(sheet, chunks=24)
    low, high = np.zeros(3, int), np.array([63, 63, 63])
    whole, coarse = compute_in_batches([lazy_boundary(data, low, high, None, (1.0,) * 3, 10**9),
                                        lazy_boundary(data, low, high, None, (1.0,) * 3, 20_000)], batch=2)
    assert np.isfinite(coarse["boundary"][0])
    assert 0.5 < coarse["boundary"][0] / whole["boundary"][0] < 2.5       # the sheet is thicker by up to a step: both faces are still there
    rod = np.zeros((64, 64, 64), np.uint8)
    rod[8:56, 31:33, 31:33] = 1
    got, = compute_in_batches([lazy_boundary(da.from_array(rod, chunks=24), low, high, None, (1.0,) * 3, 5_000)], batch=1)
    assert np.isfinite(got["boundary"][0])


def test_coarsened_sphere_reads_a_little_large():
    """Coarsening by 'any' thickens a shape by about half a step: a ball's area reads a few percent high, never low."""
    z, y, x = np.indices((64, 64, 64))
    ball = ((z - 32) ** 2 + (y - 32) ** 2 + (x - 32) ** 2 <= 24 ** 2).astype(np.uint8)
    low, high = np.zeros(3, int), np.array([63, 63, 63])
    got, = compute_in_batches([lazy_boundary(da.from_array(ball, chunks=24), low, high, None, (1.0,) * 3, 20_000)], batch=1)
    assert 0.99 < got["boundary"][0] / (4 * np.pi * 24 ** 2) < 1.15
