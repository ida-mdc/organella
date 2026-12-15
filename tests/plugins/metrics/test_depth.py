import dask.array as da
import numpy as np
import pytest

from organella.plugins.metrics.depth import SURFACE_VOXELS, boundary_voxels
from organella.arrays.aggregation import whole


@pytest.mark.parametrize("inside", [False, True])
def test_surface_voxels_of_chunks_are_those_of_the_whole_volume(inside):
    mask = np.zeros((14, 17, 12), bool)
    mask[0:9, 3:15, 2:12] = True                    # reaches three faces of the volume: there the edge is neither inside nor outside
    found = boundary_voxels(da.from_array(mask, chunks=(5, 6, 5)), inside=inside).compute()
    expected = whole(SURFACE_VOXELS, mask, inside, halo=1)
    key = lambda points: points[np.lexsort(points.T[::-1])]
    np.testing.assert_array_equal(key(found), key(expected))
    assert len(found) > 0
