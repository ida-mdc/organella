#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pandas", "tifffile", "scipy"]
# ///
"""A 2D tissue example: imaging mass cytometry of four cancer patients, cell types as the structures of a region.

    uv run examples/imc_example.py DATA        # downloads ~45 MB, writes DATA/imc_input/<patient>/<region>/
    uv run organella process DATA/imc_input -p Patient1 -p Patient2 -p Patient3 -p Patient4 -o imc.parquet \\
        --object-mask tissue --object-noun region --voxel-size-um 1,1 --with-mesh

The data are the steinbock example of Windhager et al. (Nat Protoc 2023), from the IMMUcan project, Zenodo 7624451 (CC BY 4.0):
14 regions of 600 x 600 pixels at 1 um, 40 markers, and a segmentation of every cell (DeepCell). The published cell types sit in
R objects that this script does not read. It types each cell itself, from the mean of its markers. A cell is typed by
thresholds at a percentile of all cells, tried in a fixed order. These are rough phenotypes that show what the tool
measures, not the published gating.
The tissue mask is the cells closed over a gap of 12 um.
"""
import argparse
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import tifffile
from scipy import ndimage

ZENODO = "https://zenodo.org/records/7624451/files/"
# type: the first rule a cell meets decides its type.
# For a rule marked "all", every (marker, percentile) pair must hold. For "any", one pair is enough.
RULES = [
    ("tumour", "all", [("Ecad", 85)]),
    ("CD8 T cell", "all", [("CD3", 85), ("CD8a", 85)]),
    ("CD4 T cell", "all", [("CD3", 85), ("CD4", 85)]),
    ("B cell", "all", [("CD20", 93)]),
    ("neutrophil", "any", [("MPO", 95), ("CD15", 95)]),
    ("myeloid", "any", [("CD68", 90), ("CD163", 90), ("CD14", 90)]),
    ("stroma", "any", [("SMA", 90), ("PDGFRb", 90)]),
]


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
    data = ap.parse_args().data
    data.mkdir(parents=True, exist_ok=True)
    masks = zipfile.ZipFile(fetch(ZENODO + "masks_deepcell.zip", data / "masks_deepcell.zip"))
    masks.extractall(data / "imc_masks")
    cells = pd.read_csv(fetch(ZENODO + "cells.csv", data / "cells.csv"))
    high = {m: np.percentile(cells[m], p) for _, _, rule in RULES for m, p in rule}
    kind = pd.Series("", index=cells.index)
    for name, how, rule in RULES:
        hit = [cells[m] >= high[m] for m, _ in rule]
        hit = np.logical_and.reduce(hit) if how == "all" else np.logical_or.reduce(hit)
        kind[(kind == "") & hit] = name
    cells["kind"] = kind.replace("", "other")
    print(cells.kind.value_counts().to_string())
    for tiff in sorted((data / "imc_masks").rglob("*.tiff")):
        region, patient = tiff.stem, tiff.stem.split("_")[0]
        labels = tifffile.imread(tiff)
        mine = cells[cells.Image == tiff.name].set_index("Object").kind
        out = data / "imc_input" / patient / region
        out.mkdir(parents=True, exist_ok=True)
        tifffile.imwrite(out / f"{region}.tif", (labels > 0).astype(np.uint8) * 255)        # the plain image the files are named after
        tissue = ndimage.binary_closing(labels > 0, structure=np.ones((3, 3)), iterations=12)
        tifffile.imwrite(out / f"{region}_tissue_mask.tif", tissue.astype(np.uint8) * 255)
        for name in sorted(set(mine) - {"other"}):                                       # cells no rule typed are left out
            keep = np.isin(labels, mine.index[mine == name].to_numpy())
            tifffile.imwrite(out / f"{region}_{name.replace(' ', '_')}_labels.tif", np.where(keep, labels, 0).astype(np.uint16))
    print("wrote", data / "imc_input")


if __name__ == "__main__":
    main()
