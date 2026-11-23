#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pynrrd", "scipy", "tifffile", "imagecodecs"]
# ///
"""Two diatom species grown at two iron levels, whole cells in 3D FIB-SEM: the groups to compare.

    uv run examples/diatoms_iron_example.py DATA        # downloads ~40 MB of masks, writes DATA/diatoms_iron_input/<group>/<cell>/
    sbatch examples/diatoms_iron_slurm.sh DATA/diatoms_iron_input diatoms_iron.parquet

The data are BioImage Archive S-BIAD3307 (Thalassiosira oceanica and T. pseudonana at 5 nM and 100 nM iron, FIB-SEM,
34 cells). The masks are 3D Slicer segmentations (.seg.nrrd). The record states no licence.
A voxel is taken as 16 nm, as the record's methods give it.

- Each mask is one file per class. The pieces (connected components) of a class are its instances.
- The cell's mask is the object.
- Only the masks are read. The image stacks (60 to 90 MB each) are not needed. The tool names its files after a
  plain image, and the cell's mask stands in for it.
- Cristae and thylakoids lie inside mitochondria and chloroplasts, and are left out.
"""
import argparse
import re
import time
import urllib.request
from pathlib import Path

import nrrd
import numpy as np
import tifffile
from scipy import ndimage

BASE = "https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/307/S-BIAD3307/Files/"
KEEP = {"Chloroplast": "chloroplast", "Mitochondria": "mitochondrion", "Nucleus": "nucleus", "Vacuole": "vacuole", "Pyrenoid": "pyrenoid",
        "Lipids": "lipid", "Peroxisome": "peroxisome"}


def read(url: str) -> bytes:
    """The bytes at ``url``, retried: the server drops connections."""
    for _ in range(10):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                return r.read()
        except OSError:
            time.sleep(3)
    raise SystemExit("cannot read " + url)


def fetch(url: str, dest: Path) -> Path:
    """Download ``url`` to ``dest`` unless it is already there."""
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        print("downloading", url)
        dest.write_bytes(read(url))
    return dest


def entries(url: str) -> list[str]:
    """The names listed in a directory of the archive's file server."""
    html = read(url).decode()
    return [n for n in re.findall(r'href="([^"?/][^"?]*)"', html) if not n.startswith("/")]


def mask(path: Path) -> np.ndarray:
    """A Slicer segmentation as a 3D array: every segment of every layer is a nonzero voxel."""
    data, _ = nrrd.read(str(path))
    return (data > 0).any(axis=0) if data.ndim == 4 else data > 0


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data", type=Path)
    data = ap.parse_args().data
    out = data / "diatoms_iron_input"
    for group_dir in sorted(n for n in entries(BASE) if n.startswith("Thalass") and n.endswith("/")):
        group = group_dir.strip("/").replace("Thalassiossira_", "").replace("Thalassiosira_", "")
        for cell_dir in sorted(n for n in entries(BASE + group_dir) if n.startswith("cell") and n.endswith("/")):
            seg = BASE + group_dir + cell_dir + "segmentation/"
            files = {n.removesuffix(".seg.nrrd").capitalize(): n for n in entries(seg) if n.endswith(".seg.nrrd")}    # Cell.seg.nrrd or cell.seg.nrrd
            if "Cell" not in files:
                print("no cell mask in", group_dir + cell_dir)
                continue
            name = f"{group.split('_')[0][:3]}{group.split('_')[-1]}_{cell_dir.strip('/').replace('cell', '')}"
            folder = out / group / name
            folder.mkdir(parents=True, exist_ok=True)
            raw = data / "diatoms_iron_raw" / group / name
            cell = mask(fetch(seg + files["Cell"], raw / files["Cell"]))
            cell = ndimage.binary_fill_holes(cell)
            tifffile.imwrite(folder / f"{name}.tif", cell.astype(np.uint8) * 255, compression="zlib")
            tifffile.imwrite(folder / f"{name}_cell_mask.tif", cell.astype(np.uint8) * 255, compression="zlib")
            kept = []
            for label, file in files.items():
                if label not in KEEP:
                    continue
                region = mask(fetch(seg + file, raw / file))
                if region.shape != cell.shape:
                    print("skipping", group_dir + cell_dir + file, "(a different shape from the cell)")
                    continue
                pieces, count = ndimage.label(region)
                tifffile.imwrite(folder / f"{name}_{KEEP[label]}_labels.tif", pieces.astype(np.uint16), compression="zlib")
                kept.append(f"{KEEP[label]} {count}")
            print(group, name, cell.shape, int(cell.sum()), "vox;", ", ".join(kept), flush=True)


if __name__ == "__main__":
    main()
