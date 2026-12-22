"""A sample: the structures of one measured object, on one voxel grid."""
from __future__ import annotations

from dataclasses import dataclass, replace
from functools import reduce
from typing import Mapping

import dask.array as da

from organella.core.structure import Kind, Structure
from organella.core.voxel import VoxelSize


@dataclass(frozen=True)
class Cells:
    """The objects a sample holds: a map of them on its grid (0 where there is none), their ids, and the axes along which each reaches
    the edge of the volume ('' for none), how much of it lies on the volume's faces across each axis (both faces together, in the
    square of the unit; in 2D a length), and the box of each: from its first voxel to one past its last along each axis. A sample without an object mask is one
    object, the whole volume; with a mask whose voxels are all one value, one object; with a label map as its mask, one object per label."""

    map: da.Array
    ids: tuple[int, ...]
    at_edge: Mapping[int, str]
    edge_area: Mapping[int, tuple[float, ...]]
    boxes: Mapping[int, tuple[slice, ...]]


@dataclass(frozen=True)
class Within:
    """The volume a sample was cut out of: its name, where the sample's first voxel lies in it, and, per axis, whether the sample's
    lower and upper face are faces of that volume too (in that order, axis by axis)."""

    name: str
    corner: tuple[int, ...]
    faces: tuple[bool, ...]


@dataclass(frozen=True)
class Sample:
    """The structures of one measured object, aligned on one voxel grid."""

    id: str
    group: str | None
    voxel_size: VoxelSize
    structures: Mapping[str, Structure]
    object_mask: str | None = None
    cells: Cells | None = None     # set when the sample is prepared for measuring (``run.prepare``)
    origin: tuple[int, ...] | None = None    # where the first voxel is in the volume this sample was cut from (``only``); None for that volume itself
    within: Within | None = None    # the larger volume the input was cut from before it was read; None when the input is a whole volume

    def __post_init__(self) -> None:
        shapes = {s.data.shape for s in self.structures.values()}
        if len(shapes) > 1:
            raise ValueError(f"{self.id}: structures differ in shape: {sorted(shapes)}")
        if self.voxel_size.ndim != len(self.shape):
            raise ValueError(f"{self.id}: voxel size has {self.voxel_size.ndim} values for {len(self.shape)}D data")
        if 0 in self.shape:
            raise ValueError(f"{self.id}: sample is empty, shape {self.shape}")
        if self.object_mask is not None and self.object_mask not in self.structures:
            raise ValueError(f"{self.id}: object mask '{self.object_mask}' is not a structure")

    @property
    def _any(self) -> Structure:
        return next(iter(self.structures.values()))

    @property
    def shape(self) -> tuple[int, ...]:
        return self._any.data.shape

    @property
    def objects(self) -> Cells:
        if self.cells is None:
            raise ValueError(f"{self.id}: not prepared for measuring, so its objects are not known")
        return self.cells

    def object_id(self, cell: int) -> str:
        """The report's name of one of the sample's objects: the sample's own name when it holds one."""
        return self.id if len(self.objects.ids) == 1 else f"{self.id}_{cell}"

    def only(self, cell: int) -> Sample:
        """The sample cut to the box of one of its objects, with every voxel outside the object set to 0; ``origin``
        says where the box starts. A sample of one object is itself."""
        if len(self.objects.ids) == 1:
            return self
        box = self.objects.boxes[cell]
        inside = self.objects.map[box] == cell

        def masked(data: da.Array) -> da.Array:
            return da.where(inside, data[box], 0).astype(data.dtype)

        return replace(self, structures={name: replace(s, data=masked(s.data)) for name, s in self.structures.items()}, cells=None,
                       origin=tuple(b.start for b in box))

    @property
    def first_voxel(self) -> tuple[int, ...]:
        """Where the sample's first voxel is in the volume it was read from: zeros unless it was cut out of it (``only``)."""
        return self.origin if self.origin is not None else (0,) * len(self.shape)

    @property
    def region(self) -> da.Array:
        """The voxels that belong to the object: its mask, or everything without one."""
        if self.object_mask is None:
            return da.ones_like(self._any.data, dtype=bool)
        return self.structures[self.object_mask].foreground

    @property
    def centre_region(self) -> da.Array:
        """What the object's centre is the centroid of: its mask, or without one everything that was segmented."""
        if self.object_mask is not None:
            return self.region
        return reduce(da.logical_or, (s.foreground for s in self.structures.values()))

    def distance_target(self, name: str) -> da.Array:
        """The voxels "distance to ``name``" is measured to. For the object mask that is everything outside it,
        so the distance reads as depth inside the object."""
        structure = self.structures[name]
        return ~structure.foreground if name == self.object_mask else structure.foreground

    def labelled(self) -> list[Structure]:
        return [s for s in self.structures.values() if s.kind is Kind.LABEL]

