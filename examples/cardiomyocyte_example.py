#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "tifffile", "imagecodecs", "scipy"]
# ///
"""A 2D example with a cell outline and several organelles: transmission electron micrographs of isolated mouse cardiomyocytes,
each a whole cell with its nucleus, myofibres and some thousand mitochondria.

    uv run examples/cardiomyocyte_example.py DATA     # downloads ~500 MB, writes DATA/cardiomyocyte_input/<group>/<image>/
    uv run organella process DATA/cardiomyocyte_input -p KO -p unmarked -o cardiomyocyte.parquet --object-mask cell --object-noun cell \\
        --voxel-size-um 0.005938,0.005938 --with-mesh

The data are the images and analysis masks of "Comprehensive Transmission Electron Microscopy Platform for Spatially Resolved
Mitochondrial and Nuclear Architecture in Isolated Cardiomyocytes" (Zenodo 10.5281/zenodo.17068504, CC BY 4.0), made for the MitoMapper
tool. The masks are binary, one folder per structure; mitochondria, myofibres and nuclei are split here into instances (connected
pieces). Pixel size is the 168.4 pixels per micrometre of the TIFF headers, 5.94 nm.

Groups: the record states none. A mask set whose name starts with "KO_" is put in the group KO, every other in "unmarked"; the
images themselves do not carry the prefix. Nine of the eleven mask sets have their image in the deposit, so those nine are used.
"""
import argparse
import re
import urllib.request
import json
from pathlib import Path

import numpy as np
import tifffile
from scipy import ndimage

RECORD = "https://zenodo.org/api/records/17068504"
KINDS = {"cell": None, "nucleus": "nucleus", "nucleolus": "nucleolus", "mito": "mitochondrion", "myo": "myofibre"}
FOLDERS = {"cell": "Cell_Masks", "nucleus": "Nucleus_Masks", "nucleolus": "Nucleolus_Masks", "mito": "Mito_Masks", "myo": "Myo_Masks"}
MIN_PIXELS = {"mito": 60, "myo": 400, "nucleus": 400, "nucleolus": 40}     # smaller pieces are specks of the mask


def download(data: Path) -> Path:
    raw = data / "cardiomyocyte" / "raw"
    raw.mkdir(parents=True, exist_ok=True)
    for f in json.load(urllib.request.urlopen(RECORD))["files"]:
        to = raw / f["key"]
        if not to.exists():
            print("downloading", f["key"])
            urllib.request.urlretrieve(f["links"]["self"], to)
    masks = data / "cardiomyocyte" / "masks"
    if not masks.exists():
        import zipfile
        for z in raw.glob("*Masks.zip"):
            zipfile.ZipFile(z).extractall(masks)
    return data / "cardiomyocyte"


def to_uint8(image: np.ndarray) -> np.ndarray:
    if image.dtype == np.uint8:
        return image
    low, high = np.percentile(image, [0.5, 99.5])
    return (np.clip((image.astype(np.float32) - low) / (high - low), 0, 1) * 255).astype(np.uint8)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data", type=Path)
    args = ap.parse_args()
    root = download(args.data)
    out = args.data / "cardiomyocyte_input"
    for image in sorted((root / "raw").glob("*.tif")):
        stem = image.stem
        if stem.endswith("_nucleus"):                      # a mask that was uploaded among the images
            continue
        ko = any((root / "masks" / FOLDERS["cell"]).glob(f"KO_{stem}_cell.tif"))
        masks = {k: next((root / "masks" / FOLDERS[k]).glob(f"{'KO_' if ko else ''}{stem}_{k if k != 'mito' else 'mito'}.tif"), None) for k in KINDS}
        if masks["cell"] is None:
            print("no masks for", stem)
            continue
        name = ("ko_" if ko else "other_") + stem.replace("_", "-").replace(".", "-")     # one underscore, as the landing page splits names
        folder = out / ("KO" if ko else "unmarked") / name
        folder.mkdir(parents=True, exist_ok=True)
        tifffile.imwrite(folder / f"{name}.tif", to_uint8(tifffile.imread(image)), compression="zlib")
        cell = tifffile.imread(masks["cell"]) > 0
        tifffile.imwrite(folder / f"{name}_cell_mask.tif", cell.astype(np.uint8) * 255, compression="zlib")
        kept = []
        for kind, structure in KINDS.items():
            if structure is None or masks[kind] is None:
                continue
            pieces, count = ndimage.label(tifffile.imread(masks[kind]) > 0)
            sizes = np.bincount(pieces.ravel())
            big = np.flatnonzero(sizes >= MIN_PIXELS[kind])
            big = big[big > 0]
            relabelled = np.zeros(pieces.shape, np.uint16)
            relabelled[np.isin(pieces, big)] = np.searchsorted(big, pieces[np.isin(pieces, big)]) + 1
            tifffile.imwrite(folder / f"{name}_{structure}_labels.tif", relabelled, compression="zlib")
            kept.append(f"{structure} {len(big)}")
        print(name, ", ".join(kept))
    print("wrote", out)


if __name__ == "__main__":
    main()
