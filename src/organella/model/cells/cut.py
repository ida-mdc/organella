from __future__ import annotations

from pathlib import Path
from typing import Callable, Mapping

from organella.model.cells.derive import Cell, cells_at_scale, derive_cell_labels
from organella.model.cells.folders import box_string, write_cell_folder
from organella.model.sources.arrays import open_store_array
from organella.model.sources.store_metadata import voxel_size_from_store


def _array_path(path: str) -> str:
    return path.strip("/")


def declared_entities(named: Mapping[str, str], instances: str | None, mask_names: str | None) -> dict:
    """Entities as a manifest declares them: a bare array, or ``{array, kind}``.

    ``kind`` says whether the structure is a set of instances (``label``) or one region (``mask``). It is declared once here,
    so it is the same in every cell. If it were read off each cell's pixels, a structure with a single instance in one cell
    would be a mask there and a label in the next, and a group would split it in two."""
    kinds: dict[str, str] = {}
    for given, kind, flag in ((instances, "label", "--instances"), (mask_names, "mask", "--masks")):
        for name in (n.strip() for n in (given or "").split(",") if n.strip()):
            if name not in named:
                raise ValueError(f"{flag} names '{name}', which is not one of the --entity names")
            if kinds.setdefault(name, kind) != kind:
                raise ValueError(f"'{name}' is named as both instances and a mask")
    return {name: ({"array": array, "kind": kinds[name]} if name in kinds else array) for name, array in named.items()}


def cut_cells(store: str, out_dir: Path, *, source: str, entities: Mapping[str, str], instances: str | None = None,
              mask_names: str | None = None, membrane: str, seed: str, outside: str | None = None, scale: str,
              mask_scale: str | None = None, object_name: str = "cell", min_seed_um3: float = 40.0,
              max_membrane_um: float | None = None, prefix: str = "cell", wall_voxels: int = 3, drop_edge: bool = False,
              say: Callable[[str], None] = lambda _: None) -> list[Cell]:
    """Cut the cells of a chunked volume apart, one object folder each.

    Only the three label arrays are downloaded, at ``mask_scale``. That scale has to fit in memory.
    Each cell's folder holds a manifest and its mask. ``process`` reads the pixels it needs from the store itself.
    ``max_membrane_um`` is None for no limit. ``say`` is told what is being done, one line at a time.
    """
    if "://" not in store and not Path(store).exists():
        raise FileNotFoundError(f"No N5 or Zarr store at {store}.")
    # Array paths are given with or without slashes; from here on they are written the way a store lists them.
    source, membrane, seed = (_array_path(a) for a in (source, membrane, seed))
    outside = _array_path(outside) if outside else None
    declared = declared_entities({name: _array_path(array) for name, array in entities.items()}, instances, mask_names)
    coarse = mask_scale or scale
    read = lambda array, level: open_store_array(store, f"{array}/{level}").compute()
    coarse_um = voxel_size_from_store(store, f"{seed}/{coarse}")
    work_um = voxel_size_from_store(store, f"{source}/{scale}")
    if coarse_um is None or work_um is None:
        raise ValueError("the arrays carry no voxel size (a 'transform' attribute) to cut cells at")
    work_shape = open_store_array(store, f"{source}/{scale}").shape
    say(f"reading {membrane}, {seed}" + (f", {outside}" if outside else "") + f" at {coarse} ({coarse_um.um[1] * 1000:.0f} nm)")
    labels = derive_cell_labels(read(membrane, coarse), read(outside, coarse) if outside else None, read(seed, coarse),
                                coarse_um.um, min_seed_um3=min_seed_um3, wall_voxels=wall_voxels, max_membrane_um=max_membrane_um)
    found = cells_at_scale(labels, coarse_um.um, work_um.um, work_shape, drop_edge=drop_edge)
    if not found:
        raise ValueError(f"No cell found: no {seed} blob of at least {min_seed_um3:g} µm³ with a wall around it. "
                         "Lower --min-seed-um3, or check the three arrays are the same crop.")
    derived = {"membrane": membrane, "outside": outside, "seed": seed, "mask_scale": coarse, "min_seed_um3": min_seed_um3,
               "wall_voxels": wall_voxels, "max_membrane_um": max_membrane_um, "method": "organella.model.cells.derive_cell_labels"}
    for cell in found:
        folder = write_cell_folder(out_dir / f"{prefix}_{cell.number:02d}", cell, store=store, scale=scale, source=source,
                                   entities=declared, object_name=object_name, derived_from=derived)
        say(f"{folder.name}: {cell.volume_um3:8.0f} µm³  window {box_string(cell.window)}"
            + (f"  cut off at {cell.touches_edge}" if cell.touches_edge else "  whole"))
    say(f"{len(found)} cell(s) -> {out_dir}")
    return found
