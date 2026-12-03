"""A voxel size from the attributes a Zarr or N5 array records, in whichever format keeps them."""
from __future__ import annotations

import json

import tensorstore as ts

from organella.core import VoxelSize
from organella.plugins.sources.readers import kvstore_spec
from organella.plugins.sources.voxel_size import micrometres_per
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


def _scaled(scale: list, units: list, where: str) -> VoxelSize:
    """The voxel size a store declares, in µm. A declaration that cannot be read is an error, not a guess: a wrong unit is every number wrong."""
    if not units or len(units) != len(scale):
        raise ValueError(f"{where}: {len(scale)} scale values but {len(units or [])} units; say a unit for every axis")
    factors: list[float] = []
    for unit in units:
        factor = micrometres_per(unit)
        if factor is None:
            raise ValueError(f"{where}: unit {unit!r} is not a length this tool knows (nm, um, mm)")
        factors.append(factor)
    return VoxelSize(tuple(float(v) * f for v, f in zip(scale, factors, strict=True)))


def _multiscale_voxel_size(url: str, array_path: str) -> VoxelSize | None:
    """Voxel size of one level of an OME-Zarr multiscale image, from the scale of that level in the group above the array.

    None when the group lists no such level; a level whose scale or units cannot be read is an error."""
    group, _, level = array_path.strip("/").rpartition("/")
    for multiscale in _attributes(url, group).get("multiscales", []):
        units = [axis.get("unit") for axis in multiscale.get("axes", [])]
        for dataset in multiscale.get("datasets", []):
            if dataset.get("path") != level:
                continue
            scale = next((t["scale"] for t in dataset.get("coordinateTransformations", []) if t.get("type") == "scale"), None)
            if scale is None:
                raise ValueError(f"{url}/{array_path}: the multiscale lists level {level!r} without a scale")
            return _scaled(scale, units, f"{url}/{array_path}")
    return None


def voxel_size_from_store(url: str, array_path: str) -> VoxelSize | None:
    """Voxel size from the array's ``transform`` attribute (axes in array order), else from the OME-Zarr multiscale it is a
    level of, or None when it has neither. Units are required: there is no default."""
    transform = _attributes(url, array_path).get("transform")
    if not transform:
        return _multiscale_voxel_size(url, array_path)
    return _scaled(transform["scale"], transform.get("units"), f"{url}/{array_path}")
