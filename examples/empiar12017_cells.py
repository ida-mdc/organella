#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "tifffile", "imagecodecs", "zarr<3"]
# ///
"""EMPIAR-12017 step 1: the cells of one animal at 32 nm, and which of them are whole.

    uv run examples/empiar12017_cells.py ZIP OUT.zarr [--factor 4]

ZIP is the "cell segmentation slices" archive of one animal (one TIFF per 8 nm slice, a label image whose grey value is the cell's
id). Every `factor`-th slice is read, each reduced by `factor` in x and y by taking the label at the block's corner (a label
image must not be averaged), and the stack is written as a Zarr array. The table printed at the end gives per label its
voxel count, bounding box in micrometres and whether the box touches the edge of the volume - a cell that does is cut off.
"""
import argparse
import io
import zipfile
from pathlib import Path

import numpy as np
import tifffile
import zarr


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("zip", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--factor", type=int, default=4)
    ap.add_argument("--voxel-nm", type=float, default=8.0)
    args = ap.parse_args()
    f = args.factor
    with zipfile.ZipFile(args.zip) as z:
        names = sorted((n for n in z.namelist() if n.lower().endswith((".tif", ".tiff"))), key=lambda n: int(Path(n).stem))
        picked = names[::f]
        first = tifffile.imread(io.BytesIO(z.read(picked[0])))
        shape = (len(picked), first.shape[0] // f, first.shape[1] // f)
        store = zarr.open(str(args.out), mode="w", shape=shape, chunks=(64, 256, 256), dtype="u1")
        for i, n in enumerate(picked):
            store[i] = tifffile.imread(io.BytesIO(z.read(n)))[::f, ::f][: shape[1], : shape[2]]
            if i % 200 == 0:
                print("slice", i, "/", len(picked), flush=True)
    volume = store[:]
    step = args.voxel_nm * f / 1000
    print("shape", shape, "voxel", step, "um")
    print("label  voxels   volume_um3   box_um (z y x extent)   touches_edge")
    for label in np.unique(volume):
        if label == 0:
            continue
        where = np.argwhere(volume == label)
        low, high = where.min(0), where.max(0)
        edge = any(low[a] == 0 or high[a] == shape[a] - 1 for a in range(3))
        print(f"{label:5d} {len(where):9d} {len(where) * step ** 3:12.0f}   {tuple(np.round((high - low + 1) * step, 1))}   {edge}")


if __name__ == "__main__":
    main()
