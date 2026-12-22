"""Writing one cell as an object folder ``organella process`` reads: a manifest naming the store and the cell's window, and the cell's mask."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from organella.cells.derive import Cell
from organella.plugins.sources.store import MANIFEST


def box_string(window: tuple[slice, ...]) -> str:
    return ",".join(f"{s.start}:{s.stop}" for s in window)


def write_cell_folder(folder: Path, cell: Cell, *, store: str, scale: str, source: str | None, entities: dict, object_name: str,
                      derived_from: dict, voxel_size: tuple[float, ...] | None = None, volume: tuple[str, tuple[int, ...]] | None = None) -> Path:
    """A folder ``organella process`` reads: a manifest naming the store and the cell's window, and the cell's mask. ``volume``, the name
    and shape (in working voxels) of the volume the cell was cut from, files the cell's report under that volume."""
    folder.mkdir(parents=True, exist_ok=True)
    mask_file = f"{object_name}_mask.npz"
    # The file holds the coarse block, and which of its voxels each working voxel takes.
    # The mask at the working scale is rebuilt from them a chunk at a time, so a cell is never held whole, however fine the scale.
    np.savez_compressed(folder / mask_file, coarse=cell.coarse, **{f"pick{axis}": pick for axis, pick in enumerate(cell.picks)})  # type: ignore[arg-type]
    manifest = {
        "store": store, "scale": scale, "crop": box_string(cell.window), "entities": entities,
        "masks": {object_name: mask_file}, "object_mask": object_name,
        "derived": {**derived_from, "cell": cell.number, "touches_volume_edge": cell.touches_edge or None,
                    "volume_um3": round(cell.volume_um3, 1)},
    }
    if volume is not None:
        manifest["volume"] = {"name": volume[0], "shape": [int(n) for n in volume[1]]}
    if source:                          # recorded, never read
        manifest["source"] = source
    if voxel_size is not None:      # for arrays whose store records no voxel size of its own, in µm
        manifest["voxel_size"], manifest["unit"] = list(voxel_size), "um"
    (folder / MANIFEST).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return folder
