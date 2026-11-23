#!/usr/bin/env -S uv run python
"""Cut the cells of an OpenOrganelle mouse-liver volume apart, one object folder each, from the published cell labels.

    uv run python examples/liver_cells.py jrc_mus-liver-6 OUT --scale s3 --mask-scale s4

`jrc_mus-liver-6` and `-7` ship a `cell` array in which every cell has its own id (the segmentation of Parlakgül,
Arruda et al., Nature 2022). Unlike `organella cells`, nothing is derived here. Each id is carried to --scale and
written as a manifest and a mask that `organella process` reads.

The other structures are read from the store at --scale. They are binary (0 and 255) masks, not labelled instances,
so every one is declared as a mask. A mask is one region per structure and cell, with a volume and a surface but no
per-droplet or per-mitochondrion numbers. Touching droplets or mitochondria are one connected piece in the published
arrays, so cutting them apart would count clusters.

Cells under --min-um3 are slivers of cells that the volume cuts off, and are left out. Cells that reach a volume face
are kept and marked.
"""
from __future__ import annotations

import argparse
import json
import urllib.request
from pathlib import Path

from organella.cells.derive import cells_at_scale
from organella.cells.folders import write_cell_folder
from organella.sources.arrays import open_store_array

BUCKET = "janelia-cosem-datasets"
SEG_ROOT = "recon-1/labels/inference/segmentations"
EM = "recon-1/em/fibsem-uint8"


def voxel_um(store: str, array: str, scale: str) -> tuple[float, ...]:
    """The array's multiscale metadata gives nanometres per voxel at each scale, in array order."""
    url = f"https://{BUCKET}.s3.amazonaws.com/{store.split('/', 3)[3]}/{array}/.zattrs"
    with urllib.request.urlopen(url) as response:
        attrs = json.load(response)
    for level in attrs["multiscales"][0]["datasets"]:
        if level["path"] == scale:
            return tuple(v / 1000.0 for v in level["coordinateTransformations"][0]["scale"])
    raise SystemExit(f"no scale {scale} in {array}")


def present(store: str, seg_root: str, names: list[str], scale: str) -> list[str]:
    """The structures among ``names`` that have an array at ``scale`` under ``seg_root``."""
    found = []
    for name in names:
        try:
            open_store_array(store, f"{seg_root}/{name}/{scale}")
            found.append(name)
        except FileNotFoundError:
            continue
    return found


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("dataset")
    ap.add_argument("out", type=Path)
    ap.add_argument("--scale", default="s3")
    ap.add_argument("--mask-scale", default="s4")
    ap.add_argument("--min-um3", type=float, default=100.0)
    ap.add_argument("--entities", default="mito,er,ld,nuc_mem,er-sheets,er-tubules")
    ap.add_argument("--seg-root", default=SEG_ROOT, help="where the label arrays are, inside the store")
    ap.add_argument("--cell-array", default="cell", help="the array in which every cell has its own id")
    ap.add_argument("--prefix", help="the cells' names, <prefix>_01 (default: the dataset's name without jrc_ and the mus-)")
    args = ap.parse_args()

    store = f"s3://{BUCKET}/{args.dataset}/{args.dataset}.zarr"
    names = present(store, args.seg_root, args.entities.split(","), args.scale)
    cell_array = f"{args.seg_root}/{args.cell_array}"
    coarse_um = voxel_um(store, cell_array, args.mask_scale)
    work_um = voxel_um(store, cell_array, args.scale)
    labels = open_store_array(store, f"{cell_array}/{args.mask_scale}").compute()
    work_shape = open_store_array(store, f"{cell_array}/{args.scale}").shape
    print(f"{args.dataset}: {labels.shape} at {args.mask_scale}, {len(set(labels.ravel().tolist())) - 1} cells, entities {names}")
    found = cells_at_scale(labels, coarse_um, work_um, work_shape)
    # The published arrays are binary, so every structure is a mask; there is no label array to take instances from.
    entities = {n: {"array": f"{args.seg_root}/{n}", "kind": "mask"} for n in names}
    prefix = args.prefix or args.dataset.replace("jrc_mus-", "").replace("jrc_", "").replace("-", "")
    kept = 0
    for c in found:
        if c.volume_um3 < args.min_um3:
            continue
        kept += 1
        folder = write_cell_folder(
            args.out / f"{prefix}_{c.number:02d}", c, store=store, scale=args.scale, source=EM, entities=entities,
            object_name="cell", derived_from={"method": "published cell labels", "array": cell_array, "mask_scale": args.mask_scale},
            voxel_size_um=work_um)          # the store records no voxel size on these arrays themselves
        print(f"{folder.name}: {c.volume_um3:8.0f} um3  {'cut off at ' + c.touches_edge if c.touches_edge else ''}")
    print(f"{kept} of {len(found)} cells kept (>= {args.min_um3:g} um3) -> {args.out}")


if __name__ == "__main__":
    main()
