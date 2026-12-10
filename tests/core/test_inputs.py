"""Input that is wrong in a way the run should name: a sample whose parts disagree, a voxel size that cannot be, a store address."""
import dask.array as da
import numpy as np
import pytest
import SimpleITK as sitk

from organella.core import Kind, Sample, Structure, VoxelSize
from organella.plugins.sources.readers import image_header, kvstore_spec, open_image


def structure(name, shape):
    return Structure(name, Kind.MASK, da.zeros(shape, dtype=np.uint8, chunks=shape))


def test_structures_of_different_shapes_cannot_be_one_sample():
    with pytest.raises(ValueError, match="differ in shape"):
        Sample("a", None, VoxelSize((1.0, 1.0, 1.0)), {"x": structure("x", (4, 4, 4)), "y": structure("y", (4, 4, 5))})


def test_a_voxel_size_of_the_wrong_length_or_an_empty_sample_or_an_unknown_object_mask_is_refused():
    with pytest.raises(ValueError, match="2 values for 3D data"):
        Sample("a", None, VoxelSize((1.0, 1.0)), {"x": structure("x", (4, 4, 4))})
    with pytest.raises(ValueError, match="sample is empty"):
        Sample("a", None, VoxelSize((1.0, 1.0, 1.0)), {"x": structure("x", (0, 4, 4))})
    with pytest.raises(ValueError, match="object mask 'cell' is not a structure"):
        Sample("a", None, VoxelSize((1.0, 1.0, 1.0)), {"x": structure("x", (4, 4, 4))}, object_mask="cell")


@pytest.mark.parametrize("size", [(), (1.0, 0.0, 1.0), (1.0, -2.0)])
def test_a_voxel_edge_that_is_not_positive_is_refused(size):
    with pytest.raises(ValueError, match="must be positive"):
        VoxelSize(size)


def test_voxel_size_knows_its_axes_volume_and_reach():
    size = VoxelSize((2.0, 1.0, 0.5))
    assert (size.ndim, size.axes, size.volume) == (3, "zyx", 1.0) and size.voxels_within(1.0) == (1, 1, 2)
    assert VoxelSize((1.0, 1.0)).axes == "yx"


def test_an_nrrd_image_is_read_through_itk_and_a_single_slice_is_a_plane(tmp_path):
    volume = (np.arange(24).reshape(2, 3, 4)).astype(np.uint8)
    path = tmp_path / "v.nrrd"
    sitk.WriteImage(sitk.GetImageFromArray(volume), str(path))
    assert image_header(path) == ((2, 3, 4), "8-bit unsigned integer")
    assert np.array_equal(open_image(path).compute(), volume)
    plane = tmp_path / "p.nrrd"
    sitk.WriteImage(sitk.GetImageFromArray(volume[:1]), str(plane))
    assert image_header(plane)[0] == (3, 4)


def test_store_addresses_are_read_anonymously_over_https_or_from_disk(tmp_path):
    assert kvstore_spec("s3://bucket/some/key/") == {"driver": "http", "base_url": "https://bucket.s3.amazonaws.com/some/key/"}
    assert kvstore_spec("https://host/data.zarr") == {"driver": "http", "base_url": "https://host/data.zarr/"}
    assert kvstore_spec(str(tmp_path)) == {"driver": "file", "path": str(tmp_path.resolve()) + "/"}
