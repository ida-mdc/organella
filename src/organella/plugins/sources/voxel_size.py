"""Voxel size from an image file, whatever its format. A size is read in micrometres: a file that says nanometres or millimetres is converted, which is the unit a run uses unless it is given another."""
from __future__ import annotations

from pathlib import Path

import SimpleITK as sitk
import tifffile

from organella.core import VoxelSize
from organella.plugins.sources.readers import TIFF_SUFFIXES, image_suffix

_TO_UM = {"micron": 1.0, "microns": 1.0, "micrometer": 1.0, "micrometers": 1.0, "um": 1.0, "µm": 1.0, "μm": 1.0,
          "nm": 1e-3, "nanometer": 1e-3, "nanometers": 1e-3, "mm": 1e3, "millimeter": 1e3, "millimeters": 1e3}


def micrometres_per(unit: object) -> float | None:
    """How many µm one ``unit`` is, or None for a unit that is not a known length. The one table every source reads units with."""
    return _TO_UM.get(str(unit).strip().lower())

# NIfTI spacing is millimetres unless it says otherwise, and its unit field is very often 0 ("unknown"), as in
# TotalSegmentator. Assuming mm is what every reader of these does; --voxel-size overrides it.
_MM_TO_UM = 1000.0


def voxel_size_from_file(path: Path) -> VoxelSize | None:
    if image_suffix(path) in TIFF_SUFFIXES:
        return voxel_size_from_tiff(path)
    reader = sitk.ImageFileReader()
    reader.SetFileName(str(path))
    reader.ReadImageInformation()
    spacing = tuple(s * _MM_TO_UM for s in reversed(reader.GetSpacing()))     # (x, y, z) to (z, y, x)
    return VoxelSize(spacing[1:] if tuple(reader.GetSize()[2:]) == (1,) else spacing)


def voxel_size_from_tiff(path: Path) -> VoxelSize | None:
    """Voxel size from ImageJ or resolution tags, as many axes as the image has, or None when it does not say."""
    with tifffile.TiffFile(path) as tif:
        ndim = len(tif.series[0].shape)
        meta = tif.imagej_metadata or {}
        tags = tif.pages.first.tags
        x, y = _resolution(tags.get("XResolution")), _resolution(tags.get("YResolution"))
        scale = micrometres_per(meta.get("unit", ""))
        if scale is None or x is None or y is None:
            return None
        if ndim == 2:
            return VoxelSize((y * scale, x * scale))
        if ndim == 3 and meta.get("spacing") is not None:
            return VoxelSize((float(meta["spacing"]) * scale, y * scale, x * scale))
        return None


def _resolution(tag) -> float | None:
    if tag is None:
        return None
    numerator, denominator = tag.value
    return denominator / numerator if numerator else None
