#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "tifffile", "imagecodecs", "remotezip"]
# ///
"""Arabidopsis ovules in 3D: every cell with its nucleus, a plant tissue of over a thousand cells per sample.

    uv run examples/ovule_example.py DATA        # reads ~150 MB of the 2.8 GB archive, writes DATA/ovule_input/<ovule>/
    sbatch examples/ovule_process_slurm.sh DATA/ovule_input ovule.parquet

The data are the "Go-Nuclear" training set of Lin et al. (Nat Commun 2024), BioImage Archive S-BIAD1026 (CC0): confocal stacks of
ovules with a 3D instance segmentation of every cell (cellseg) and of every nucleus (the StarDist gold standard). Only those two
label files of each ovule are read from the archive, by range requests, so the images (up to 700 MB each) are not downloaded.
The ovule's own mask is its cells together.

A voxel is 0.127 x 0.127 x 0.28 um. The files say 0.1267 to 0.1276 in the plane and 0.278 to 0.284 in z, and this script
uses one size for all five ovules. Where the two label stacks differ by a slice or a row, both are cut to the shape
they share.
"""
import argparse
import time
from pathlib import Path

import numpy as np
import tifffile
from remotezip import RemoteZip

URL = "https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/026/S-BIAD1026/Files/Nuclei_training_segmentation/Training%20image%20dataset_Tiff%20Files.zip"
OVULES = ("1135", "1136", "1137", "1139", "1170")


def labels_of(ovule: str, kind: str, data: Path) -> np.ndarray:
    """One label file of one ovule out of the archive (retried: the server drops long connections)."""
    cache = data / "ovule_raw"
    for attempt in range(15):
        try:
            archive = RemoteZip(URL)
            name = next(i for i in archive.infolist() if f"/{ovule}/{ovule}_{kind}" in i.filename)
            path = cache / name.filename
            if not path.exists() or path.stat().st_size != name.file_size:
                archive.extract(name, cache)
            return tifffile.imread(path)
        except OSError as error:        # a dropped connection, not a file that cannot be read
            print("retrying", ovule, kind, type(error).__name__, error)
            time.sleep(3)
    raise SystemExit(f"could not read {ovule} {kind}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data", type=Path)
    ap.add_argument("--ovules", default=",".join(OVULES))
    args = ap.parse_args()
    data = args.data
    for ovule in args.ovules.split(","):
        cells, nuclei = labels_of(ovule, "cellseg", data), labels_of(ovule, "n_stain_StarDist_goldGT", data)
        common = tuple(slice(0, min(a, b)) for a, b in zip(cells.shape, nuclei.shape))      # a stack can be a slice or a row longer than the other
        cells, nuclei = cells[common], nuclei[common]
        folder = data / "ovule_input" / f"ovule{ovule}"
        folder.mkdir(parents=True, exist_ok=True)
        name = folder.name
        top = np.bincount(cells.ravel())[1:].argmax() + 1 if cells.any() else 0
        if top and (cells == top).mean() > 0.3:          # one stack (1136) numbers its background 1 instead of 0: that is not a cell
            cells = np.where(cells == top, 0, cells)
        body = cells > 0
        tifffile.imwrite(folder / f"{name}.tif", body.astype(np.uint8) * 255, compression="zlib")
        tifffile.imwrite(folder / f"{name}_ovule_mask.tif", body.astype(np.uint8) * 255, compression="zlib")
        tifffile.imwrite(folder / f"{name}_cell_labels.tif", cells.astype(np.uint16), compression="zlib")
        tifffile.imwrite(folder / f"{name}_nucleus_labels.tif", nuclei.astype(np.uint16), compression="zlib")
        print(name, cells.shape, len(np.unique(cells)) - 1, "cells,", len(np.unique(nuclei)) - 1, "nuclei")


if __name__ == "__main__":
    main()
