import dask.array as da
import numpy as np
import SimpleITK as sitk

import dask

from organella.plugins.metrics.surface import chunk_boundaries


def itk_on_the_whole_volume(labels, spacing):
    image = sitk.GetImageFromArray(labels.astype(np.uint32))
    image.SetSpacing(tuple(reversed(spacing)))
    statistics = sitk.LabelShapeStatisticsImageFilter()
    statistics.SetComputePerimeter(True)
    statistics.Execute(image)
    return {int(i): (statistics.GetPerimeter(i), statistics.GetRoundness(i)) for i in statistics.GetLabels()}


def test_chunks_match_itk_on_whole_volume():
    rng = np.random.default_rng(2)
    labels = np.zeros((24, 40, 40), np.uint16)
    labels[0:10, 5:20, 5:20] = 1                    # touches the volume's z edge
    labels[12:20, 22:38, 3:15] = 2
    labels[12:20, 22:38, 15:25] = 3                 # a neighbour sharing a face with 2
    labels *= rng.random(labels.shape) > 0.03
    spacing = (0.1, 0.04, 0.05)
    expected = itk_on_the_whole_volume(labels, spacing)
    (found,) = dask.compute(chunk_boundaries(da.from_array(labels, chunks=9), spacing))
    for label, boundary, roundness in found.iter_rows():
        np.testing.assert_allclose([boundary, roundness], expected[label], rtol=1e-9)
    assert set(found["label"]) == set(expected)
