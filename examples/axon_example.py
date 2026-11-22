#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "tifffile", "scipy", "pillow"]
# ///
"""A 2D example with a membrane-like surrounding: transmission electron micrographs of mouse corpus callosum, every myelinated axon a fibre
with its axon inside its myelin sheath (some forty to fifty fibres in each of 158 images).

    uv run examples/axon_example.py DATA        # downloads ~1 GB, writes DATA/axon_input/callosum/<mouse>_<sample>/
    uv run organella process DATA/axon_input -p callosum -o axon.parquet --object-mask field --object-noun micrograph \\
        --voxel-size-um 0.00236,0.00236 --with-mesh

The data are the TEM images and manual axon and myelin segmentations of AxonDeepSeg (Zaimi et al. 2018), DANDI 001436 (CC BY 4.0), of the
splenium of control and cuprizone-intoxicated mice (Jelescu et al., NeuroImage 2016); 20 mice, 0.00236 um per pixel. The record does not say
which mouse is which, so there is one group. In the masks myelin is 128 and axon 255 of the combined mask; neighbouring fibres are separated
by a two-pixel gap, so each connected piece of the combined mask is one fibre, and its axon and myelin carry that fibre's id.
"""
import argparse
import json
import re
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image
from scipy import ndimage

API = "https://api.dandiarchive.org/api/dandisets/001436/versions/draft/assets/"
MIN_FIBRE_PIXELS = 300       # smaller pieces of the mask are specks


def assets(prefix: str) -> list[dict]:
    found, url = [], f"{API}?path={prefix}&page_size=200"
    while url:
        page = json.load(urllib.request.urlopen(url))
        found += page["results"]
        url = page.get("next")
    return found


def fetch(asset: dict, to: Path) -> None:
    if to.exists():
        return
    to.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(6):
        try:
            urllib.request.urlretrieve(f"{API}{asset['asset_id']}/download/", to.with_suffix(".part"))
            to.with_suffix(".part").rename(to)
            return
        except OSError:
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"could not download {asset['path']}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data", type=Path)
    ap.add_argument("--mice", help="only these mice, comma separated (07,09 ...)")
    args = ap.parse_args()
    raw = args.data / "axon" / "raw"
    wanted = [a for a in assets("") if re.search(r"_TEM(_seg-(axon|myelin|axonmyelin)-manual)?\.png$", a["path"])]
    if args.mice:
        keep = {f"nyuMouse{m}" for m in args.mice.split(",")}
        wanted = [a for a in wanted if any(k in a["path"] for k in keep)]
    print(len(wanted), "files")
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda a: fetch(a, raw / a["path"]), wanted))
    out = args.data / "axon_input" / "callosum"
    images = sorted(p for p in raw.glob("sub-*/micr/*_TEM.png"))
    for image in images:
        mouse, sample = re.search(r"sub-nyuMouse(\w+)_sample-(\w+)_TEM", image.name).groups()
        labels = raw / "derivatives" / "labels" / f"sub-nyuMouse{mouse}" / "micr"
        combined = labels / image.name.replace("_TEM.png", "_TEM_seg-axonmyelin-manual.png")
        if not combined.exists():
            print("no labels for", image.name)
            continue
        name = f"m{mouse}_s{sample}"          # one underscore, as the landing page splits names
        folder = out / name
        folder.mkdir(parents=True, exist_ok=True)
        picture = np.array(Image.open(image).convert("L"))
        mask = np.array(Image.open(combined))
        if mask.ndim == 3:                     # a few masks carry an alpha channel next to the grey one
            mask = mask[..., 0]
        fibres, count = ndimage.label(mask > 0)
        sizes = np.bincount(fibres.ravel())
        keep = np.flatnonzero(sizes >= MIN_FIBRE_PIXELS)
        keep = keep[keep > 0]
        lut = np.zeros(len(sizes), np.uint16)
        lut[keep] = np.arange(1, len(keep) + 1)
        fibre = lut[fibres]
        tifffile.imwrite(folder / f"{name}.tif", picture, compression="zlib")
        tifffile.imwrite(folder / f"{name}_field_mask.tif", np.full(picture.shape, 255, np.uint8), compression="zlib")
        tifffile.imwrite(folder / f"{name}_fibre_labels.tif", fibre, compression="zlib")
        tifffile.imwrite(folder / f"{name}_axon_labels.tif", np.where(mask == 255, fibre, 0).astype(np.uint16), compression="zlib")
        tifffile.imwrite(folder / f"{name}_myelin_labels.tif", np.where(mask == 128, fibre, 0).astype(np.uint16), compression="zlib")
        print(name, len(keep), "fibres")
    print("wrote", out.parent)


if __name__ == "__main__":
    main()
