#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "nibabel", "scipy", "tifffile"]
# ///
"""Whole diatom cells in 3D FIB-SEM, with their chloroplasts, vacuoles and mitochondria: photosynthetic algae, the plant-like example.

    uv run examples/diatoms_example.py DATA        # downloads ~200 MB, writes DATA/diatoms_input/<cell>/
    uv run organella process DATA/diatoms_input -o diatoms.parquet --object-mask cell --object-noun cell \\
        --voxel-size-um 0.008,0.008,0.008 --with-mesh

The data are BioImage Archive S-BIAD2407 (CC0; MorphoLearn, Phaeodactylum tricornutum and Thalassiosira pseudonana, FIB-SEM).
The paper gives isotropic voxels of 5 to 10 nm. This script assumes 8 nm, because neither the files (whose headers say 1)
nor the record give the voxel size of each volume.

Each volume holds one cell, and the image is already cut to it: everything outside the cell is 0.
The cell's mask is therefore the filled shape of the nonzero image.

- Phaeodactylum comes with chloroplast and vacuole masks.
- Thalassiosira comes with one label file, where 1 is the chloroplast and 2 the mitochondria. The files do not name
  the classes, so these two are told apart by volume.

Every label array is split into its connected pieces, one instance each.
"""
import argparse
import urllib.request
from pathlib import Path

import nibabel as nib
import numpy as np
import tifffile
from scipy import ndimage

BASE = "https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/407/S-BIAD2407/Files/"
# name: (image, [(structure, file, label value, or None for a binary file)])
CELLS = {
    "pt18_01": ("P-tricornutum18/inputs/Pt18_stack01.nii", [("chloroplast", "P-tricornutum18/labels_chloroplast/Pt18_Segmentation_chl01.nii", None), ("vacuole", "P-tricornutum18/labels_vacuole/Pt18_Segmentation01.nii", None)]),
    "pt18_02": ("P-tricornutum18/inputs/Pt18_stack02.nii", [("chloroplast", "P-tricornutum18/labels_chloroplast/Pt18_Segmentation_chl02.nii", None), ("vacuole", "P-tricornutum18/labels_vacuole/Pt18_Segmentation02.nii", None)]),
    "tp_06": ("Tharassiossira_pseudonana/input/cell06.nii", [("chloroplast", "Tharassiossira_pseudonana/label_chloroplast-mitochondria/Segmentation_cell06.nii", 1), ("mitochondrion", "Tharassiossira_pseudonana/label_chloroplast-mitochondria/Segmentation_cell06.nii", 2)]),
    "tp_13": ("Tharassiossira_pseudonana/input/cell13.nii", [("chloroplast", "Tharassiossira_pseudonana/label_chloroplast-mitochondria/Segmentation_cell13.nii", 1), ("mitochondrion", "Tharassiossira_pseudonana/label_chloroplast-mitochondria/Segmentation_cell13.nii", 2)]),
}


def fetch(url: str, dest: Path) -> Path:
    """Download ``url`` to ``dest`` unless it is already there."""
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        print("downloading", url)
        urllib.request.urlretrieve(url, dest)
    return dest


def load(name: str, data: Path) -> np.ndarray:
    """One archive file as an (x, y, z) array."""
    return np.asarray(nib.load(fetch(BASE + name, data / "diatoms_raw" / name)).dataobj)


def cell_mask(image: np.ndarray) -> np.ndarray:
    """The cell is the one big piece of the image's nonzero voxels, closed and filled."""
    shape = ndimage.binary_closing(image > 0, structure=np.ones((3, 3, 3)), iterations=2)
    pieces, count = ndimage.label(shape)
    if count > 1:
        sizes = ndimage.sum(shape, pieces, range(1, count + 1))
        shape = pieces == (1 + int(np.argmax(sizes)))
    return ndimage.binary_fill_holes(shape)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data", type=Path)
    data = ap.parse_args().data
    out = data / "diatoms_input"
    for name, (image_file, structures) in CELLS.items():
        image = load(image_file, data)
        folder = out / name
        folder.mkdir(parents=True, exist_ok=True)
        # nibabel's axes are x, y, z; the volumes are written z, y, x for the tool.
        tifffile.imwrite(folder / f"{name}.tif", image.transpose(2, 1, 0))
        mask = cell_mask(image)
        tifffile.imwrite(folder / f"{name}_cell_mask.tif", mask.transpose(2, 1, 0).astype(np.uint8) * 255)
        report = [f"cell {int(mask.sum())} vox"]
        for structure, file, value in structures:
            labels = load(file, data)
            region = (labels > 0) if value is None else (labels == value)
            pieces, count = ndimage.label(region)
            tifffile.imwrite(folder / f"{name}_{structure}_labels.tif", pieces.transpose(2, 1, 0).astype(np.uint16))
            report.append(f"{structure} {count} piece(s), {int(region.sum())} vox")
        print(name, "; ".join(report))
    print("wrote", out)


if __name__ == "__main__":
    main()
