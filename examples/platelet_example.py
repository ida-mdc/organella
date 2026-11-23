#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "tifffile", "scipy"]
# ///
"""A 2D example with a cell outline: human platelets in one slice of a serial block-face EM volume, every platelet a cell with its organelles.

    uv run examples/platelet_example.py DATA        # downloads ~100 MB, writes DATA/platelet_input/<platelet>/
    uv run organella process DATA/platelet_input -p z20 -p z35 -o platelet.parquet --object-mask cell --object-noun platelet \\
        --voxel-size-um 0.01,0.01 --with-mesh

The data are the platelet-em volumes of Guay et al. (Sci Rep 2021), made by the Laboratory of Cellular Imaging and Macromolecular
Biophysics (NIH/NIBIB), as mirrored on Hugging Face (MedOtter/3D-Platelet-EM): SBF-SEM at 10 x 10 nm in the plane, with the
cell and five organelle classes labelled. The work is a US-government release cleared for the public; the paper is CC BY 4.0.
This script takes SLICES slices of the train volume. For each platelet in them it writes a folder with the slice, the
platelet's mask and the organelles of each class as 2D instances (connected pieces of the class).
The released labels number the classes 3 = alpha granule and 4 = canalicular vessel. The paper's prose has these two
swapped. The names here follow the files.
"""
import argparse
import urllib.request
from pathlib import Path

import numpy as np
import tifffile
from scipy import ndimage

BASE = "https://huggingface.co/datasets/MedOtter/3D-Platelet-EM/resolve/main/"
FILES = ["images/train.tif", "labels-semantic/train.tif", "labels-instance/train-cell.tif"]
CLASSES = {2: "mitochondrion", 3: "alpha_granule", 4: "canalicular_vessel", 5: "dense_granule", 6: "dense_granule_core"}


def fetch(url: str, dest: Path) -> Path:
    """Download ``url`` to ``dest`` unless it is already there."""
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        print("downloading", url)
        urllib.request.urlretrieve(url, dest)
    return dest


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data", type=Path)
    ap.add_argument("--slices", default="20,35", help="the z slices of the train volume, comma separated")
    ap.add_argument("--margin", type=int, default=25, help="pixels kept around each platelet")
    ap.add_argument("--min-pixels", type=int, default=20000, help="smallest platelet kept (pixels of 10 x 10 nm); the rest are slivers")
    args = ap.parse_args()
    image, semantic, cell_rgba = (tifffile.imread(fetch(BASE + f, args.data / "platelet_em" / f)) for f in FILES)
    # The instance map stores one colour per cell; the four channels together are its id.
    cell_id = cell_rgba.astype(np.uint32)
    cell_id = cell_id[..., 0] | (cell_id[..., 1] << 8) | (cell_id[..., 2] << 16)
    low, high = np.percentile(image, [0.5, 99.5])
    out = args.data / "platelet_input"
    for z in (int(s) for s in args.slices.split(",")):
        picture = np.clip((image[z].astype(np.float32) - low) / (high - low), 0, 1)
        picture = (picture * 255).astype(np.uint8)
        for n, cid in enumerate(i for i in np.unique(cell_id[z]) if i):
            mask = cell_id[z] == cid
            if mask.sum() < args.min_pixels:
                continue
            name = f"slice{z:02d}_{n + 1:02d}"
            folder = out / f"z{z:02d}" / name
            folder.mkdir(parents=True, exist_ok=True)
            # The folder holds the platelet and a margin around it, not the 800 x 800 slice.
            rows, cols = np.where(mask)
            window = (slice(max(rows.min() - args.margin, 0), rows.max() + args.margin + 1), slice(max(cols.min() - args.margin, 0), cols.max() + args.margin + 1))
            mask, picture_here, semantic_here = mask[window], picture[window], semantic[z][window]
            tifffile.imwrite(folder / f"{name}.tif", picture_here)
            tifffile.imwrite(folder / f"{name}_cell_mask.tif", mask.astype(np.uint8) * 255)
            tifffile.imwrite(folder / f"{name}_platelet_labels.tif", mask.astype(np.uint16))     # the cell's own outline, drawn as a structure
            kept = []
            for value, kind in CLASSES.items():
                pieces, count = ndimage.label((semantic_here == value) & mask)
                if count:
                    tifffile.imwrite(folder / f"{name}_{kind}_labels.tif", pieces.astype(np.uint16))
                    kept.append(f"{kind} {count}")
            print(name, int(mask.sum()), "px;", ", ".join(kept))
    print("wrote", out)


if __name__ == "__main__":
    main()
