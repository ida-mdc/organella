"""Voxel size from an image file, whatever its format. A size is read in micrometres: a file that says nanometres or millimetres is converted, which is the unit a run uses unless it is given another."""
from __future__ import annotations

import logging
import re
from pathlib import Path

import SimpleITK as sitk
import tifffile

from organella.core import VoxelSize
from organella.plugins.sources.readers import TIFF_SUFFIXES, image_suffix

log = logging.getLogger(__name__)

_TO_UM = {"micron": 1.0, "microns": 1.0, "micrometer": 1.0, "micrometers": 1.0, "um": 1.0, "µm": 1.0, "μm": 1.0,
          "nm": 1e-3, "nanometer": 1e-3, "nanometers": 1e-3, "mm": 1e3, "millimeter": 1e3, "millimeters": 1e3}


def micrometres_per(unit: object) -> float | None:
    """How many µm one ``unit`` is, or None for a unit that is not a known length. The one table every source reads units with."""
    return _TO_UM.get(str(unit).strip().lower())

# NIfTI spacing is millimetres unless it says otherwise, and its unit field is very often 0 ("unknown"), as in
# TotalSegmentator. Assuming mm is what every reader of these does; --voxel-size overrides it.
_MM_TO_UM = 1000.0


_NRRD_SUFFIXES = (".nrrd", ".nhdr")


def _nrrd_factors(path: Path, axes: int) -> tuple[float, ...] | None:
    """µm per spacing unit on each space axis, from the ``space units:`` line of an NRRD header that SimpleITK does not
    apply, or None when the header names none or one that is not a known length (then the millimetres of ``_MM_TO_UM``)."""
    with path.open("rb") as handle:
        for raw in handle:
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                break     # the header ends at the first blank line
            key, _, value = line.partition(":")
            if key.strip().lower() == "space units":
                units = re.findall(r'"([^"]*)"', value) or value.split()
                factors = [micrometres_per(unit) for unit in units]
                if len(factors) == axes and None not in factors:
                    return tuple(f for f in factors if f is not None)
                log.warning("%s: space units %s are not lengths organella knows; assuming millimetres (--voxel-size overrides)", path.name, value.strip())
                return None
    log.info("%s declares no space units: assuming millimetres (--voxel-size overrides)", path.name)
    return None


def voxel_size_from_file(path: Path) -> VoxelSize | None:
    if image_suffix(path) in TIFF_SUFFIXES:
        return voxel_size_from_tiff(path)
    reader = sitk.ImageFileReader()
    reader.SetFileName(str(path))
    reader.ReadImageInformation()
    factors = _nrrd_factors(path, len(reader.GetSpacing())) if image_suffix(path) in _NRRD_SUFFIXES else None
    if factors is None:
        factors = (_MM_TO_UM,) * len(reader.GetSpacing())
    spacing = tuple(s * f for s, f in zip(reversed(reader.GetSpacing()), reversed(factors), strict=True))     # (x, y, z) to (z, y, x)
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
