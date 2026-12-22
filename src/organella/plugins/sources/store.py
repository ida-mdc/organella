"""Samples read from a Zarr or N5 store, local or on S3, as described by JSON manifests.

    {"store": "s3://bucket/cell.n5", "scale": "s3", "crop": "3712:4224,256:768,5760:6272",
     "entities": {"mito": "labels/mito_seg", "er": {"array": "labels/er_seg", "kind": "label"}},
     "masks": {"cell": "cell_mask.tif"}, "object_mask": "cell"}

``scale`` names the resolution level under every array. ``masks`` are files beside the manifest, already cut to the crop.
A list of names instead marks entities of the store as masks. ``voxel_size`` (with ``unit``, default um) is read from the arrays' ``transform`` if omitted; ``--voxel-size`` and ``--unit`` replace either.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import ClassVar, Iterator

from organella.core.source import SampleRef, SourceOptions
from organella.core.settings import DEFAULT_CHUNK_EDGE
from organella.core import Kind, Sample, Structure, VoxelSize
from organella.core.sample import Within
from organella.plugins.sources.label_map import selected
from organella.plugins.sources.readers import DEFAULT_CACHE_BYTES, cache_context, open_store_array, open_tiff
from organella.plugins.sources.cell_mask import open_cell_mask
from organella.plugins.sources.store_metadata import voxel_size_from_store

MANIFEST = "source.json"


def _crop(spec: str | None) -> tuple[slice, ...]:
    """``"z0:z1,y0:y1,x0:x1"``; an end may be left open and a start may count from the end."""
    window = tuple(slice(*(int(v) if v else None for v in axis.split(":"))) for axis in (spec or ":").split(","))
    if any(s.step not in (None, 1) for s in window):
        raise ValueError(f"crop '{spec}' has a step: the voxel size would no longer match")
    return window


def _within(volume: dict | None, window: tuple[slice, ...], ndim: int) -> Within | None:
    """The volume the crop was cut out of, from the manifest's ``"volume": {"name": ..., "shape": [...]}``: where the crop starts in it
    and which of the crop's faces are faces of the volume. None without one."""
    if not volume:
        return None
    shape = volume.get("shape")
    window = (*window, *[slice(None)] * (ndim - len(window)))     # axes the crop does not name are whole
    corner = tuple(int(s.start or 0) for s in window)
    if corner and any(c < 0 for c in corner):
        raise ValueError("a crop counted from the end cannot be placed in its volume")
    faces = tuple(shared for i, s in enumerate(window) for shared in
                  (corner[i] == 0, shape is None or s.stop is None or int(s.stop) >= int(shape[i])))
    return Within(str(volume["name"]), corner, faces)


def _manifests(root: Path) -> list[Path]:
    return [root] if root.is_file() else sorted(root.glob(f"*/{MANIFEST}"))


def _open_mask(path: Path, chunks: int):
    return open_cell_mask(path, chunks) if path.suffix == ".npz" else open_tiff(path, chunks)


@dataclass(frozen=True)
class StoreSource:
    """One manifest file, or a folder of object folders that each hold a ``source.json``."""

    root: Path
    object_mask: str | None = None
    cache_bytes: int = DEFAULT_CACHE_BYTES  # decoded chunks kept in memory, shared by the sample's arrays
    entities: frozenset[str] = frozenset()
    chunk_edge: int | None = None           # edge in voxels of the blocks the arrays are read in; the store's own if None
    voxel_size: tuple[float, ...] | None = None   # --voxel-size: used instead of the manifest's and the store's own
    unit: str = "um"                        # what ``voxel_size`` is in

    NAME: ClassVar[str] = "store"

    @classmethod
    def accepts(cls, path: Path) -> bool:
        """A manifest file, or a folder of object folders holding one."""
        return path.suffix == ".json" or any(path.glob(f"*/{MANIFEST}"))

    @classmethod
    def open(cls, path: Path, options: SourceOptions) -> StoreSource:
        cache = DEFAULT_CACHE_BYTES if options.cache_bytes is None else options.cache_bytes
        return cls(path, options.object_mask, cache, options.entities, options.chunk_edge, options.voxel_size, options.unit)

    def samples(self) -> Iterator[SampleRef]:
        for manifest in _manifests(self.root):
            sample_id = manifest.parent.name if manifest.name == MANIFEST else manifest.stem
            yield SampleRef(sample_id, partial(self._open, manifest, sample_id), self._signature(manifest), workers_read=True)

    def _signature(self, manifest: Path) -> str:
        """What the sample's rows depend on besides the settings: the manifest, any mask files beside it, and the options."""
        try:
            spec = json.loads(manifest.read_text(encoding="utf-8"))
        except ValueError:
            return ""    # opening it fails the same way, and that is reported as this sample's failure
        masks = spec.get("masks", {})
        files = [manifest.parent / f for f in (masks.values() if isinstance(masks, dict) else ())]
        stamped = [(f.name, f.stat().st_size, f.stat().st_mtime_ns) for f in files if f.is_file()]
        return json.dumps([spec, stamped, self.object_mask, sorted(self.entities), self.chunk_edge, self.voxel_size, self.unit], sort_keys=True, default=str)

    def _open(self, manifest: Path, sample_id: str) -> Sample:
        spec = json.loads(manifest.read_text(encoding="utf-8"))
        window = _crop(spec.get("crop"))
        level = f"/{spec['scale']}" if spec.get("scale") else ""
        masks = spec.get("masks", [])
        cache = cache_context(self.cache_bytes)
        arrays = {}
        structures = {}
        for name, entry in spec["entities"].items():
            path, kind = (entry, Kind.LABEL) if isinstance(entry, str) else (entry["array"], Kind(entry.get("kind", "label")))
            arrays[name] = path + level
            structures[name] = Structure(name, Kind.MASK if name in masks and isinstance(masks, list) else kind,
                                         open_store_array(spec["store"], arrays[name], cache, window, self.chunk_edge))
        if isinstance(masks, dict):
            structures.update({name: Structure(name, Kind.MASK, _open_mask(manifest.parent / file, self.chunk_edge or DEFAULT_CHUNK_EDGE))
                               for name, file in masks.items()})
        mask_name = self.object_mask or spec.get("object_mask")
        return Sample(
            within=_within(spec.get("volume"), window, next(iter(structures.values())).data.ndim),
            id=sample_id,
            group=spec.get("group"),
            voxel_size=VoxelSize(self.voxel_size, self.unit) if self.voxel_size is not None else self._voxel_size(spec, arrays),
            structures=selected(structures, self.entities, mask_name),
            object_mask=mask_name,
        )

    @staticmethod
    def _voxel_size(spec: dict, arrays: dict[str, str]) -> VoxelSize:
        if "voxel_size" in spec:
            return VoxelSize(tuple(spec["voxel_size"]), spec.get("unit", "um"))
        found = voxel_size_from_store(spec["store"], next(iter(arrays.values())))
        if found is None:
            raise ValueError("no voxel_size in the manifest and no transform on the arrays")
        return found
