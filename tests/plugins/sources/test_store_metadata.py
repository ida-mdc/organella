"""The voxel size a Zarr store declares, and what is refused instead of guessed."""
import numpy as np
import pytest
import zarr

from organella.plugins.sources.store_metadata import voxel_size_from_store


def _store(tmp_path):
    root = zarr.open_group(tmp_path / "cell.zarr", mode="w")
    group = root.create_group("img")
    level = group.create_array("0", data=np.ones((2, 2, 2), np.uint8), chunks=(2, 2, 2))
    return str(tmp_path / "cell.zarr"), group, level


def test_a_transform_gives_the_voxel_size_in_micrometres(tmp_path):
    url, _, level = _store(tmp_path)
    level.attrs["transform"] = {"scale": [20.0, 10.0, 10.0], "units": ["nm", "nm", "nm"]}
    assert voxel_size_from_store(url, "img/0").size == pytest.approx((0.02, 0.01, 0.01))


@pytest.mark.parametrize("unit,factor", [("Nanometer", 1e-3), ("µm", 1.0), ("micron", 1.0), ("mm", 1e3)])
def test_units_are_read_whatever_their_spelling(tmp_path, unit, factor):
    url, _, level = _store(tmp_path)
    level.attrs["transform"] = {"scale": [2.0, 1.0, 1.0], "units": [unit] * 3}
    assert voxel_size_from_store(url, "img/0").size == pytest.approx((2 * factor, factor, factor))


@pytest.mark.parametrize("transform,message", [
    ({"scale": [1.0, 1.0, 1.0]}, "3 scale values but 0 units"),
    ({"scale": [1.0, 1.0, 1.0], "units": ["nm", "nm"]}, "3 scale values but 2 units"),
    ({"scale": [1.0, 1.0, 1.0], "units": ["nm", "nm", "furlong"]}, "furlong"),
])
def test_a_declaration_that_cannot_be_read_is_an_error_not_micrometres(tmp_path, transform, message):
    url, _, level = _store(tmp_path)
    level.attrs["transform"] = transform
    with pytest.raises(ValueError, match=message):
        voxel_size_from_store(url, "img/0")


def test_no_declaration_is_none(tmp_path):
    url, _, _ = _store(tmp_path)
    assert voxel_size_from_store(url, "img/0") is None


def _multiscale(unit="nanometer", scale=(8.0, 4.0, 4.0)):
    axes = [{"name": n, "type": "space", "unit": unit} for n in "zyx"]
    return [{"axes": axes, "datasets": [{"path": "0", "coordinateTransformations": [{"type": "scale", "scale": list(scale)}]}]}]


def test_an_ome_zarr_level_is_read_from_its_group(tmp_path):
    url, group, _ = _store(tmp_path)
    group.attrs["multiscales"] = _multiscale()
    assert voxel_size_from_store(url, "img/0").size == pytest.approx((0.008, 0.004, 0.004))


def test_an_ome_zarr_axis_without_a_unit_is_an_error(tmp_path):
    url, group, _ = _store(tmp_path)
    group.attrs["multiscales"] = _multiscale(unit=None)
    with pytest.raises(ValueError, match="not a length"):
        voxel_size_from_store(url, "img/0")
