"""Samples laid out as folders: per object, ``<prefix>_<name>_label.tif`` and ``<prefix>_<name>_mask.tif`` beside a source
image ``<prefix>.tif`` (or NIfTI, NRRD, MetaImage), or one file per structure in a ``segmentations/`` folder."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import ClassVar, Iterator, Mapping, Sequence

import dask.array as da

from organella.core.source import SampleRef, SourceOptions
from organella.core import Kind, Sample, Structure, VoxelSize
from organella.plugins.sources.readers import image_stem, image_suffix, open_image
from organella.plugins.sources.voxel_size import voxel_size_from_file
from organella.plugins.sources.label_map import selected, split_label_map

_ENTITY_FILE = re.compile(r"^(?P<body>.+)_(?P<kind>labels?|mask)$", re.IGNORECASE)
SEGMENTATION_DIRS = ("segmentations", "segmentation", "masks", "labels")


@dataclass(frozen=True)
class EntityFile:
    name: str
    kind: Kind | None   # None: not said by the name, so read off the content
    path: Path


@dataclass(frozen=True)
class ObjectFiles:
    """What one object folder holds: the source image, if any, and the entity files."""

    source_image: Path | None
    entities: list[EntityFile]


def _kind_of(word: str) -> Kind:
    return Kind.MASK if word.lower() == "mask" else Kind.LABEL


def object_files(folder: Path) -> ObjectFiles:
    """The plain image beside the entity files says which prefix to strip from their names; a file in a segmentation
    folder is named by itself alone."""
    images = [p for p in sorted(folder.iterdir()) if p.is_file() and image_suffix(p)]
    parsed = [(p, _ENTITY_FILE.match(image_stem(p))) for p in images]
    plain = [p for p, match in parsed if match is None]
    prefixes = [image_stem(p) + "_" for p in plain]
    found = []
    for path, match in parsed:
        if match is None:
            continue
        body = match["body"]
        prefix = max((pre for pre in prefixes if body.startswith(pre)), key=len, default="")
        found.append(EntityFile(body.removeprefix(prefix).lower(), _kind_of(match["kind"]), path))
    for name in SEGMENTATION_DIRS:
        for path in sorted(p for p in (folder / name).glob("*") if p.is_file() and image_suffix(p)) if (folder / name).is_dir() else ():
            match = _ENTITY_FILE.match(image_stem(path))
            found.append(EntityFile(match["body"].lower(), _kind_of(match["kind"]), path) if match else EntityFile(image_stem(path).lower(), None, path))
    names = [f.name for f in found]
    if len(set(names)) != len(names):
        clash = sorted({n for n in names if names.count(n) > 1})
        raise ValueError(f"{folder}: more than one file for {', '.join(repr(n) for n in clash)}")
    return ObjectFiles(plain[0] if plain else None, found)


def _group_label(group: str) -> str:
    """A group path as one name: ``a/b`` is ``a-b``."""
    return re.sub(r"[/\\]+", "-", group.strip("/\\"))


def object_folders(root: Path, groups: Sequence[str]) -> Iterator[tuple[Path, str | None]]:
    """Object folders under ``root``, with the group each was found in."""
    if groups:
        for group in groups:
            yield from ((f, group) for f in _children_with_entities(root / group))
    elif _holds_entities(root):
        yield root, None
    else:
        yield from ((f, None) for f in _children_with_entities(root))


def _children_with_entities(folder: Path) -> list[Path]:
    return [c for c in sorted(folder.iterdir()) if c.is_dir() and _holds_entities(c)]


def _holds_entities(folder: Path) -> bool:
    """Whether the folder has structure files. One with two files for one structure has them too: it is an object, and the survey says what is wrong with it."""
    try:
        return bool(object_files(folder).entities)
    except ValueError:
        return True


def _kind_from_content(data: da.Array) -> Kind:
    """More than one distinct non-zero value is a label volume, one is a mask."""
    values = da.unique(data).compute()
    return Kind.LABEL if (values != 0).sum() > 1 else Kind.MASK


@dataclass(frozen=True)
class FolderSource:
    root: Path
    groups: Sequence[str] = ()
    object_mask: str | None = None
    voxel_size: tuple[float, ...] | None = None
    entities: frozenset[str] = frozenset()
    label_map: Mapping[int, str] | None = None
    label_map_entity: str | None = None
    unit: str = "um"          # what ``voxel_size`` is in

    NAME: ClassVar[str] = "folder"

    @classmethod
    def accepts(cls, path: Path) -> bool:
        return True   # the kind of last resort: any folder is objects of TIFFs

    @classmethod
    def open(cls, path: Path, options: SourceOptions) -> FolderSource:
        return cls(path, options.groups, options.object_mask, options.voxel_size, options.entities, options.label_map, options.label_map_entity, options.unit)

    def __post_init__(self) -> None:
        # Structure names are lower case, so `ER_label.tif` in one object and `er_label.tif` in another are one structure.
        if self.object_mask:
            object.__setattr__(self, "object_mask", self.object_mask.lower())

    def samples(self) -> Iterator[SampleRef]:
        for folder, group in object_folders(self.root, self.groups):
            # The folder name is the id, so two groups that both hold a `cell1` would write one report row, one parts file
            # and one geometry folder. With groups (-p) every id therefore starts with its group: `control-cell1`.
            # A group that is a nested path (a/b) gives one id, not a folder inside the geometry and parts folders.
            sample_id = f"{_group_label(group)}-{folder.name}" if group else folder.name
            yield SampleRef(sample_id, partial(self._open, folder, group, sample_id), self._signature(folder, group))

    def _signature(self, folder: Path, group: str | None) -> str:
        """What the sample's rows depend on besides the settings: its files as they are now, and how this source reads them."""
        try:
            files = object_files(folder)
        except ValueError:
            return ""    # opening it fails the same way, and that is reported as this sample's failure
        paths = sorted([*(f.path for f in files.entities), *([files.source_image] if files.source_image else [])])
        stamped = [(p.name, p.stat().st_size, p.stat().st_mtime_ns) for p in paths]
        read_as = {"group": group, "voxel_size": self.voxel_size, "unit": self.unit, "object_mask": self.object_mask,
                   "entities": sorted(self.entities), "label_map_entity": self.label_map_entity,
                   "label_map": sorted((self.label_map or {}).items())}
        return json.dumps([stamped, read_as], default=str)

    def _open(self, folder: Path, group: str | None, sample_id: str) -> Sample:
        files = object_files(folder)
        structures = {f.name: self._structure(f) for f in files.entities}
        if self.label_map:
            structures = split_label_map(structures, self.label_map, self.label_map_entity)
        return Sample(
            id=sample_id,
            group=group,
            voxel_size=self._voxel_size(files),
            structures=selected(structures, self.entities, self.object_mask),
            object_mask=self.object_mask,
        )

    def _structure(self, file: EntityFile) -> Structure:
        data = open_image(file.path)
        # The object mask is the region of its object: where it is a label map, its labels are the objects, not instances of a structure.
        if file.name == self.object_mask:
            return Structure(file.name, Kind.MASK, data)
        return Structure(file.name, file.kind or _kind_from_content(data), data)

    def _voxel_size(self, files: ObjectFiles) -> VoxelSize:
        if self.voxel_size is not None:
            return VoxelSize(self.voxel_size, self.unit)
        # The label and mask files say it first, or --voxel-size does. The raw image beside them is only asked when they do not;
        # it is never measured.
        candidates = [*(f.path for f in files.entities), *([files.source_image] if files.source_image else [])]
        for path in candidates:
            if (found := voxel_size_from_file(path)) is not None:
                return found
        raise ValueError(f"{candidates[-1].parent}: no voxel size in the files; pass --voxel-size")
