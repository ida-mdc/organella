"""Finding the cells of a store and writing them as one object folder: which arrays, which scales, and a cell mask that labels each cell."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Mapping

import numpy as np

from organella.cells.derive import Cell, cells_at_scale, derive_cell_labels, label_map_at_scale
from organella.cells.folders import box_string, write_cell_folder
from organella.plugins.sources.readers import open_store_array
from organella.plugins.sources.store_metadata import voxel_size_from_store


def _array_path(path: str) -> str:
    return path.strip("/")


def declared_entities(named: Mapping[str, str], instances: str | None, mask_names: str | None) -> dict:
    """Entities as a manifest declares them: a bare array, or ``{array, kind}``.

    ``kind`` is ``label`` (instances) or ``mask`` (one region), declared once so it is the same in every cell."""
    kinds: dict[str, str] = {}
    for given, kind, flag in ((instances, "label", "--instances"), (mask_names, "mask", "--masks")):
        for name in (n.strip() for n in (given or "").split(",") if n.strip()):
            if name not in named:
                raise ValueError(f"{flag} names '{name}', which is not one of the --entity names")
            if kinds.setdefault(name, kind) != kind:
                raise ValueError(f"'{name}' is named as both instances and a mask")
    return {name: ({"array": array, "kind": kinds[name]} if name in kinds else array) for name, array in named.items()}


@dataclass(frozen=True)
class CutSpec:
    """Which arrays of a store the cells are cut from, at which scales, and how they are told apart."""

    entities: Mapping[str, str]            # structure name -> array, measured in every cell
    membrane: str = ""                    # not read when ``whole_volume``
    seed: str = ""                        # not read when ``whole_volume``
    scale: str = ""                            # the cells are measured at this level
    instances: str | None = None           # NAME,NAME of the entities that are label images
    mask_names: str | None = None          # NAME,NAME of the entities that are one region each
    outside: str | None = None
    source: str | None = None              # recorded in each manifest, never read
    mask_scale: str | None = None          # the cells are found at this level; default ``scale``
    object_name: str = "cell"
    prefix: str = "cell"
    min_seed_um3: float = 40.0
    wall_voxels: int = 3
    max_membrane_um: float | None = None   # None for no limit
    drop_edge: bool = False
    whole_volume: bool = False             # one object, the whole volume: no membrane or seed, so the cells are not cut apart


def cut_cells(store: str, out_dir: Path, spec: CutSpec, say: Callable[[str], None] = lambda _: None) -> list[Cell]:
    """Find the cells of a chunked volume and write one object folder: a manifest, and a mask with one label per cell.

    The three label arrays are downloaded at ``spec.mask_scale``, which has to fit in memory. ``say`` gets one progress line at a time.
    """
    if "://" not in store and not Path(store).exists():
        raise FileNotFoundError(f"No N5 or Zarr store at {store}.")
    # Array paths without surrounding slashes, as a store lists them.
    membrane, seed = _array_path(spec.membrane), _array_path(spec.seed)
    outside = _array_path(spec.outside) if spec.outside else None
    declared = declared_entities({name: _array_path(array) for name, array in spec.entities.items()}, spec.instances, spec.mask_names)
    coarse = spec.mask_scale or spec.scale
    if not spec.whole_volume and not (membrane and seed):
        raise ValueError("Cutting cells apart needs a membrane array and a seed array (or ask for the whole volume as one object).")
    first = next(iter(declared.values()))
    reference = _array_path(first["array"] if isinstance(first, dict) else first)
    coarse_voxel = voxel_size_from_store(store, f"{reference if spec.whole_volume else seed}/{coarse}")
    work_voxel, work_shape = _working_grid(store, declared, spec.scale)
    if coarse_voxel is None or work_voxel is None:
        raise ValueError("the arrays carry no voxel size (a 'transform' attribute) to cut cells at")
    if spec.whole_volume:
        say(f"the whole volume as one object, at {coarse} ({coarse_voxel.size[1] * 1000:.0f} nm)")
        labels = np.ones(open_store_array(store, f"{reference}/{coarse}").shape, np.uint16)
    else:
        say(f"reading {membrane}, {seed}" + (f", {outside}" if outside else "") + f" at {coarse} ({coarse_voxel.size[1] * 1000:.0f} nm)")
        read = lambda array: open_store_array(store, f"{array}/{coarse}").compute()
        labels = derive_cell_labels(read(membrane), read(outside) if outside else None, read(seed), coarse_voxel.size,
                                    min_seed_um3=spec.min_seed_um3, wall_voxels=spec.wall_voxels, max_membrane_um=spec.max_membrane_um)
    found = cells_at_scale(labels, coarse_voxel.size, work_voxel.size, work_shape, drop_edge=spec.drop_edge)
    if spec.whole_volume:
        for cell in found:
            cell.touches_edge = ""        # it is the volume, not a cell the volume cut off
    if not found:
        raise ValueError(f"No cell found: no {seed} blob of at least {spec.min_seed_um3:g} µm³. "
                         "Lower --min-seed-um3 or check the three arrays have the same crop.")
    derived = {"membrane": membrane, "outside": outside, "seed": seed, "mask_scale": coarse, "min_seed_um3": spec.min_seed_um3,
               "wall_voxels": spec.wall_voxels, "max_membrane_um": spec.max_membrane_um,
               "method": "whole volume" if spec.whole_volume else "organella.cells.derive_cell_labels"}
    source = _array_path(spec.source) if spec.source else None
    for cell in found:
        say(f"cell {cell.number}: {cell.volume_um3:8.0f} µm³  window {box_string(cell.window)}"
            + (f"  cut off at {cell.touches_edge}" if cell.touches_edge else "  whole"))
    whole = label_map_at_scale(labels, found, coarse_voxel.size, work_voxel.size, work_shape)
    folder = write_cell_folder(out_dir / spec.prefix, whole, store=store, scale=spec.scale, source=source, entities=declared,
                               object_name=spec.object_name, derived_from={**derived, "cells": len(found)})
    say(f"{len(found)} cell(s), one label each in {folder / spec.object_name}_mask.npz")
    return found


def _working_grid(store: str, declared: Mapping[str, str | dict], scale: str):
    """The voxel size and shape the cells are measured on: those of the first structure, since the raw image is not needed."""
    first = next(iter(declared.values()))
    reference = first["array"] if isinstance(first, dict) else first
    return voxel_size_from_store(store, f"{reference}/{scale}"), open_store_array(store, f"{reference}/{scale}").shape
