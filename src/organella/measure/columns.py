"""What the size and shape columns are called: a volume and its surface, or a plane and its outline.

The report page has the same rule in ``extentTerms`` (viewer/src/analysis/extent.js); a rename here is a rename there."""
from __future__ import annotations


def size(ndim: int) -> str:
    return "area" if ndim == 2 else "volume"


def total_size(ndim: int) -> str:
    return "total_area" if ndim == 2 else "total_volume"


def object_size(ndim: int) -> str:
    return "object_area" if ndim == 2 else "object_volume"


def segmented_size(ndim: int) -> str:
    """The extent covered by at least one structure: the union, where the structures' totals count an overlap once each."""
    return "segmented_area" if ndim == 2 else "segmented_volume"


def boundary(ndim: int) -> str:
    return "perimeter" if ndim == 2 else "surface_area"


def roundness(ndim: int) -> str:
    return "circularity" if ndim == 2 else "sphericity"
