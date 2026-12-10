import dask
import dask.array as da
import numpy as np
import pytest
import SimpleITK as sitk

from organella.plugins.metrics.surface import lazy_boundary


def itk_whole(mask, spacing):
    """ITK's estimate for the whole mask in one piece: the number the blocks have to add up to."""
    image = sitk.GetImageFromArray(np.pad(mask, 1).astype(np.uint8))
    image.SetSpacing(tuple(float(s) for s in reversed(spacing)))
    statistics = sitk.LabelShapeStatisticsImageFilter()
    statistics.SetComputePerimeter(True)
    statistics.Execute(image)
    return statistics.GetPerimeter(1), statistics.GetRoundness(1)


def shapes():
    z, y, x = np.indices((40, 40, 40))
    ball = (z - 20) ** 2 + (y - 20) ** 2 + (x - 20) ** 2 <= 15 ** 2
    sheet = np.zeros((30, 30, 30), bool)
    sheet[5:25, 5:25, 15] = True                       # one voxel thick
    rod = np.zeros((30, 30, 30), bool)
    rod[3:27, 14:16, 14:16] = True
    edge = np.zeros((20, 20, 20), bool)
    edge[:, :, 10:] = True                             # reaches the border of the box
    line = np.zeros((12, 40), bool)
    line[6, 3:37] = True
    disc = np.hypot(*np.indices((50, 50))) < 30
    return {"ball": (ball, (0.3, 0.3, 0.3)), "sheet": (sheet, (1.0, 2.0, 3.0)), "rod": (rod, (1.0, 2.0, 3.0)), "edge": (edge, (1, 1, 1)),
            "line": (line, (0.2, 0.5)), "disc": (disc, (0.2, 0.5))}


@pytest.mark.parametrize("name", list(shapes()))
@pytest.mark.parametrize("block_edge", [5, 16, 1000])
def test_boundary_in_blocks_is_the_estimate_of_the_whole(name, block_edge):
    mask, spacing = shapes()[name]
    (found,) = dask.compute(lazy_boundary(da.from_array(mask, chunks=7), np.zeros(mask.ndim, int), np.array(mask.shape) - 1, None, spacing, block_edge))
    area, roundness = itk_whole(mask, spacing)
    assert found["boundary"][0] == pytest.approx(area, rel=1e-9)
    assert found["roundness"][0] == pytest.approx(roundness, rel=1e-9)


def test_boundary_of_a_label_in_a_box_and_of_nothing():
    labels = np.zeros((20, 20, 20), np.uint16)
    labels[4:10, 4:10, 4:10] = 3
    labels[12:18, 12:18, 12:18] = 5
    low, high = np.array([2, 2, 2]), np.array([11, 11, 11])
    (found,) = dask.compute(lazy_boundary(da.from_array(labels, chunks=6), low, high, 3, (1, 1, 1), 4))
    assert found["boundary"][0] == pytest.approx(itk_whole(labels[2:12, 2:12, 2:12] == 3, (1, 1, 1))[0], rel=1e-9)
    (nothing,) = dask.compute(lazy_boundary(da.from_array(labels, chunks=6), low, high, 5, (1, 1, 1), 4))
    assert np.isnan(nothing["boundary"][0])


def test_a_box_of_one_block_is_one_task_and_a_bigger_one_a_graph_of_blocks():
    from organella.plugins.metrics.surface import lazy_boundary
    data = da.from_array(np.ones((40, 40, 40), np.uint8), chunks=40)
    low, high = np.array([0, 0, 0]), np.array([39, 39, 39])
    one = lazy_boundary(data, low, high, None, (1.0, 1.0, 1.0), 64)
    many = lazy_boundary(data, low, high, None, (1.0, 1.0, 1.0), 16)
    assert len(one.__dask_graph__()) <= 4 < len(many.__dask_graph__())
    assert one.compute()["boundary"][0] == pytest.approx(many.compute()["boundary"][0], rel=1e-9)
