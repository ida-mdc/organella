import dask
import dask.array as da
import numpy as np
import pytest
import SimpleITK as sitk

from organella.plugins.metrics.surface import chunk_boundaries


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
@pytest.mark.parametrize("chunks", [5, 16, 1000])
def test_boundary_in_chunks_is_the_estimate_of_the_whole(name, chunks):
    mask, spacing = shapes()[name]
    (found,) = dask.compute(chunk_boundaries(da.from_array(mask, chunks=chunks), spacing, mask=True))
    area, roundness = itk_whole(mask, spacing)
    assert found["boundary"][0] == pytest.approx(area, rel=1e-9)
    assert found["roundness"][0] == pytest.approx(roundness, rel=1e-9)


def test_every_label_of_a_chunked_volume_has_the_estimate_of_its_own_box():
    rng = np.random.default_rng(1)
    labels = np.zeros((20, 24, 26), np.uint16)
    labels[4:10, 4:10, 4:10] = 3
    labels[12:18, 12:18, 12:18] = 5
    labels[0:20, 20:24, 0:5] = 9                      # reaches the volume's borders
    labels *= rng.random(labels.shape) > 0.02
    (found,) = dask.compute(chunk_boundaries(da.from_array(labels, chunks=(7, 9, 11)), (1, 2, 3)))
    assert set(found["label"]) == set(np.unique(labels)) - {0}
    for label, boundary, roundness in found.iter_rows():
        area, expected_roundness = itk_whole(labels == label, (1, 2, 3))
        assert boundary == pytest.approx(area, rel=1e-9) and roundness == pytest.approx(expected_roundness, rel=1e-9)


def test_a_volume_of_one_chunk_is_one_report_and_a_cut_one_a_graph_of_them():
    data = da.from_array(np.ones((40, 40, 40), np.uint8), chunks=40)
    cut = da.from_array(np.ones((40, 40, 40), np.uint8), chunks=16)
    assert len(chunk_boundaries(data, (1.0,) * 3, mask=True).__dask_graph__()) < len(chunk_boundaries(cut, (1.0,) * 3, mask=True).__dask_graph__())
