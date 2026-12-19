"""The outlines of the instances of a plane: the boundary of each as closed loops.

A plane is read as one chunk, and every label in it is outlined from its own box of that read: a contour cut at a chunk face would not join.
"""
from __future__ import annotations

import dask.array as da
import numpy as np
from scipy import ndimage

from organella.arrays.aggregation import Aggregation, Read, aggregate
from organella.geometry.surfaces import generate_outline


def _outlines(read: Read, window: np.ndarray, voxel_edge: tuple[float, ...], wanted: frozenset[int]) -> dict[int, bytes]:
    labels, dense = np.unique(window, return_inverse=True)
    boxes = ndimage.find_objects(dense.reshape(window.shape).astype(np.intp) + 1)     # the box of every label, in one pass
    out = {}
    for label, box in zip(labels.tolist(), boxes, strict=True):
        if label in wanted and label != 0:
            out[int(label)] = generate_outline(window[box] == label, np.array([s.start for s in box]) + read.origin, voxel_edge)
    return out


def _united(reports: list[dict[int, bytes]]) -> dict[int, bytes]:
    return {label: payload for report in reports for label, payload in report.items()}


OUTLINES = Aggregation(_outlines, _united)


def outlines_of(data: da.Array, labels, voxel_edge: tuple[float, ...], offset=None) -> dict[int, bytes]:
    """The outline payload of each of ``labels`` in the plane ``data``; a label that is not in it has none. ``offset`` is where ``data``'s
    first voxel is in the frame the outlines are drawn in."""
    import dask
    return dask.compute(aggregate(OUTLINES, data.rechunk(data.shape), voxel_edge, frozenset(int(v) for v in labels), offset=offset))[0]
