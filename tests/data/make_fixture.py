"""Cut the committed fixture out of the public platelet-em data (see README.md in this folder).

    uv run python tests/data/make_fixture.py PLATELET_EM_DIR tests/data/platelet3d tests/data/platelet2d PLATELET_2D_INPUT

PLATELET_EM_DIR holds labels-semantic/{train,eval}.tif and images/{train,eval}.tif (Guay et al. 2021, NIH release).
PLATELET_2D_INPUT holds z20/slice20_02 and z35/slice35_05 style folders cut from the same volumes (optional)."""
import sys
from pathlib import Path

import numpy as np
import tifffile
from scipy import ndimage

# (group, folder, z0, y0, x0): windows picked to hold every class; 20 slices of 160 x 160 pixels
CROPS = [("train", "crop_a", 15, 0, 120), ("eval", "crop_b", 2, 0, 460)]
SIZE = (20, 160, 160)
VOXEL_UM = (0.04, 0.01, 0.01)


def write(path: Path, array: np.ndarray) -> None:
    z, y, x = VOXEL_UM
    tifffile.imwrite(path, array, compression="zlib", imagej=True, resolution=(1 / x, 1 / y),
                     metadata={"spacing": z, "unit": "micron"})


def main(source: Path, out3d: Path, out2d: Path | None = None, input2d: Path | None = None) -> None:
    for group, folder, z0, y0, x0 in CROPS:
        window = (slice(z0, z0 + SIZE[0]), slice(y0, y0 + SIZE[1]), slice(x0, x0 + SIZE[2]))
        semantic = tifffile.imread(source / "labels-semantic" / f"{group}.tif")[window]
        image = tifffile.imread(source / "images" / f"{group}.tif")[window]
        target = out3d / group / folder
        target.mkdir(parents=True, exist_ok=True)
        # the semantic ids: 1 platelet cytoplasm (the object mask is every id above 0, organelles lie inside the cell), 2 mitochondrion, 3 alpha granule, 4 canalicular vessel,
        # 5 dense granule; alpha granules, mitochondria and vessels are numbered per connected component
        write(target / "sample.tif", (image >> 8).astype(np.uint8) if image.dtype == np.uint16 and image.max() > 255 else image.astype(np.uint8))
        write(target / "sample_cell_mask.tif", (semantic > 0).astype(np.uint8))
        write(target / "sample_mito_label.tif", ndimage.label(semantic == 2)[0].astype(np.uint16))
        write(target / "sample_alpha_label.tif", ndimage.label(semantic == 3)[0].astype(np.uint16))
        write(target / "sample_vessel_label.tif", ndimage.label(semantic == 4)[0].astype(np.uint16))
        write(target / "sample_dense_mask.tif", (semantic == 5).astype(np.uint8))
    if out2d is not None and input2d is not None:
        for group, folder, name, rows, cols in (("z20", "slice20_02", "slice20_02", slice(0, 200), slice(0, 200)),
                                                ("z35", "slice35_05", "slice35_05", slice(0, 200), slice(100, 300))):
            target = out2d / group / folder
            target.mkdir(parents=True, exist_ok=True)
            for file in sorted((input2d / group / folder).glob("*.tif")):
                tifffile.imwrite(target / file.name, tifffile.imread(file)[rows, cols], compression="zlib")


if __name__ == "__main__":
    main(*(Path(a) for a in sys.argv[1:]))
