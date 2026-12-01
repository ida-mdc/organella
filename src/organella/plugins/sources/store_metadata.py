"""A voxel size from the attributes a Zarr or N5 array records, in whichever format keeps them."""
from __future__ import annotations

import json

import tensorstore as ts

from organella.core import VoxelSize
from organella.plugins.sources.readers import kvstore_spec

_TO_UM = {"nm": 1e-3, "nanometer": 1e-3, "um": 1.0, "µm": 1.0, "micrometer": 1.0, "mm": 1e3, "millimeter": 1e3}
# Where each format keeps an array's attributes, and the key they sit under in that file.
_ATTRIBUTE_FILES = (("attributes.json", None), ("zarr.json", "attributes"), (".zattrs", None))


def _attributes(url: str, array_path: str) -> dict:
    store = ts.KvStore.open(kvstore_spec(url)).result()
    for name, key in _ATTRIBUTE_FILES:
        found = store.read(f"{array_path.strip('/')}/{name}").result()
        if found.state == "value":
            document = json.loads(found.value)
            return document.get(key, {}) if key else document
    return {}


def _multiscale_voxel_size(url: str, array_path: str) -> VoxelSize | None:
    """Voxel size of one level of an OME-Zarr multiscale image.

    The group above the array lists the scale of each level per axis. It is used when the array has no ``transform``."""
    group, _, level = array_path.strip("/").rpartition("/")
    for multiscale in _attributes(url, group).get("multiscales", []):
        units = [axis.get("unit") for axis in multiscale.get("axes", [])]
        for dataset in multiscale.get("datasets", []):
            if dataset.get("path") != level:
                continue
            scale = next((t["scale"] for t in dataset.get("coordinateTransformations", []) if t.get("type") == "scale"), None)
            if scale is None or len(units) != len(scale) or any(u not in _TO_UM for u in units):
                return None
            return VoxelSize(tuple(float(v) * _TO_UM[u] for v, u in zip(scale, units)))
    return None


def voxel_size_from_store(url: str, array_path: str) -> VoxelSize | None:
    """Voxel size from the array's ``transform`` attribute (axes in array order), else from the OME-Zarr multiscale it is a
    level of, or None when it has neither."""
    transform = _attributes(url, array_path).get("transform")
    if not transform:
        return _multiscale_voxel_size(url, array_path)
    units = transform.get("units") or ["um"] * len(transform["scale"])
    try:
        return VoxelSize(tuple(float(s) * _TO_UM[u] for s, u in zip(transform["scale"], units)))
    except KeyError:
        return None
