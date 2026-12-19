"""An instance drawn as an ellipsoid or a tube instead of a mesh, decided over chunks.

Which instances qualify comes from their metrics (``surfaces.choose_surface``). Each is given its shape from its moments (an ellipsoid) or its
skeleton and voxels (a tube); the shape is kept when it stands for the voxels of every piece of the instance, else the instance is meshed.

    radii    per chunk, the section radius of each node of a tube's centre line that lies in the chunk's own voxels, from the voxels round it;
             the chunks' radii fill the line
    fits     per chunk, whether the shape, cut to the chunk's own voxels, stands for the piece of the instance there (``geometry.fit``); the
             pieces are added up by voxels, and the shape is kept when the pieces that do not fit hold at most ``MAX_UNFIT_SHARE`` of the
             instance. An instance whole in one chunk is tested as a whole; the sliver a chunk's corner takes off a curved surface is too thin to
             be told from the voxel grid, and does not decide for the rest.
"""
from __future__ import annotations

import math
from typing import Sequence
from dataclasses import dataclass

import dask.array as da
import numpy as np

from organella.arrays.aggregation import Aggregation, Read, aggregate
from organella.geometry import fit, tubes
from organella.geometry.payloads import ellipsoid_payload, tube_payload

# The share of an instance's voxels that may lie in pieces where its shape does not fit, for the shape to be kept.
MAX_UNFIT_SHARE = 0.1


@dataclass(frozen=True)
class Line:
    """The smoothed centre line of an instance: nodes (µm, z, y, x), edges, and the inscribed width at each node."""

    points: np.ndarray
    edges: np.ndarray
    widths: np.ndarray


@dataclass(frozen=True)
class Shape:
    """What an instance is drawn as when not a mesh: an ellipsoid (``payload``) or a tube (``line`` with ``radii``)."""

    kind: str
    payload: bytes = b""
    line: Line | None = None
    radii: np.ndarray | None = None


def ellipsoid_of(covariance_voxels: np.ndarray, centroid_voxels: np.ndarray, voxel_edge: np.ndarray, voxels: int) -> bytes:
    """Ellipsoid payload: centre, diameters, axes (x, y, z; rows, ascending diameter).

    Diameters come from the second moments (variance r²/5 per axis), scaled to the instance's volume. No axis has less
    variance than one voxel, a solid cube, has across itself: an instance one voxel thick keeps that thickness instead of
    fitting a flat disc whose other diameters the volume then stretches."""
    if len(voxel_edge) != 3:
        return b""
    values, vectors = np.linalg.eigh(covariance_voxels * np.outer(voxel_edge, voxel_edge))
    values = np.maximum(values, float(np.min(voxel_edge)) ** 2 / 12.0)
    diameters = 2.0 * np.sqrt(5.0 * np.maximum(values, 0.0))
    implied = np.pi / 6.0 * np.prod(diameters)
    if implied > 0:
        diameters = diameters * (voxels * np.prod(voxel_edge) / implied) ** (1.0 / 3.0)
    return ellipsoid_payload((centroid_voxels * voxel_edge)[::-1], diameters, vectors.T[:, ::-1].ravel())


def line_of(vertices: np.ndarray, edges: np.ndarray, inscribed: np.ndarray) -> Line:
    return Line(*tubes.smoothed_line(vertices, edges, inscribed))


def tube_payload_of(shape: Shape) -> bytes:
    assert shape.line is not None and shape.radii is not None
    return tube_payload(*tubes.finished_tube(shape.line.points, shape.line.edges, shape.radii))


# ---- radii ---------------------------------------------------------------------------------------------------------------------------

def halo_for(lines: dict[int, Line], voxel_edge: tuple[float, ...]) -> int:
    """Voxels a section ray can reach from a node: as far as ``tubes`` lets it go."""
    reach = max((tubes.SECTION_REACH * float(line.widths.max()) for line in lines.values()), default=0.0) + max(voxel_edge)
    return int(math.ceil(reach / min(voxel_edge))) + 1


def _in_core(points: np.ndarray, read: Read, size: np.ndarray, voxel_edge: np.ndarray) -> np.ndarray:
    at = np.rint(points / voxel_edge).astype(np.int64)
    return np.all((at >= read.origin) & (at < read.origin + size), axis=1)


def _radii(read: Read, window: np.ndarray, voxel_edge: tuple[float, ...], lines: dict[int, Line]) -> dict[int, list]:
    """For each line with nodes in the chunk's core: those nodes, and their section radii measured on the voxels of the instance in the read."""
    edge = np.asarray(voxel_edge, float)
    halo = np.array(read.halo)
    size = np.array(window.shape) - 2 * halo
    origin = read.origin - halo                      # of the window
    out = {}
    for label in np.intersect1d(np.unique(window[read.core]), list(lines)):
        line = lines[int(label)]
        nodes = np.flatnonzero(_in_core(line.points, read, size, edge))
        if not len(nodes):
            continue
        reach = tubes.SECTION_REACH * line.widths[nodes] + edge.max()
        low = np.maximum(np.floor((line.points[nodes].min(axis=0) - reach.max()) / edge).astype(np.int64) - origin, 0)
        high = np.minimum(np.ceil((line.points[nodes].max(axis=0) + reach.max()) / edge).astype(np.int64) - origin + 1, window.shape)
        box = tuple(slice(int(a), int(b)) for a, b in zip(low, high, strict=True))
        out[int(label)] = [(nodes, tubes.section_radii(window[box] == label, origin + low, edge, line.points, line.edges, line.widths, nodes))]
    return out


def _gathered(reports: list[dict]) -> dict[int, list]:
    out: dict[int, list] = {}
    for report in reports:
        for label, found in report.items():
            out.setdefault(label, []).extend(found)
    return out


def _filled(gathered: dict[int, list], voxel_edge: tuple[float, ...], lines: dict[int, Line]) -> dict[int, np.ndarray]:
    """A radius for each node of each line: what the chunks measured, the inscribed width where no chunk had the node (it lies outside the volume)."""
    out = {}
    for label, line in lines.items():
        radii = line.widths.astype(float).copy()
        for nodes, found in gathered.get(label, []):
            radii[nodes] = found
        out[label] = radii
    return out


RADII = Aggregation(_radii, _gathered, _filled)


def tube_radii(data: da.Array, lines: dict[int, Line], voxel_edge: tuple[float, ...], offset: Sequence[int] | None = None) -> dict[int, np.ndarray]:
    """The section radius of every node of every line, measured on ``data``'s labels chunk by chunk; ``offset`` is where ``data``'s first voxel
    is in the lines' frame."""
    import dask
    return dask.compute(aggregate(RADII, data, voxel_edge, lines, halo=halo_for(lines, voxel_edge), offset=offset))[0]


# ---- fits ----------------------------------------------------------------------------------------------------------------------------

def _fits(read: Read, window: np.ndarray, voxel_edge: tuple[float, ...], shapes: dict[int, Shape]) -> dict[int, tuple[int, int]]:
    """For each label of ``shapes`` with voxels in the chunk: its voxels there, and how many of them are in a piece the shape does not fit."""
    out = {}
    clip = (read.origin, read.origin + np.array(window.shape))
    for label in np.intersect1d(np.unique(window), list(shapes)):
        shape = shapes[int(label)]
        where = np.argwhere(window == label)
        low, high = where.min(axis=0), where.max(axis=0) + 1
        binary = window[tuple(slice(int(a), int(b)) for a, b in zip(low, high, strict=True))] == label
        origin = read.origin + low
        if shape.kind == "ellipsoid":
            fitted = fit.ellipsoid_fits(binary, origin, voxel_edge, shape.payload, clip)
        else:
            assert shape.line is not None and shape.radii is not None
            points, edges, radii = tubes.finished_tube(shape.line.points, shape.line.edges, shape.radii)
            fitted = fit.tube_fits(binary, origin, voxel_edge, points, edges, radii, clip)
        out[int(label)] = (len(where), 0 if fitted else len(where))
    return out


def _added(reports: list[dict[int, tuple[int, int]]]) -> dict[int, tuple[int, int]]:
    out: dict[int, tuple[int, int]] = {}
    for report in reports:
        for label, (voxels, unfit) in report.items():
            before = out.get(label, (0, 0))
            out[label] = (before[0] + voxels, before[1] + unfit)
    return out


def _kept(report: dict[int, tuple[int, int]], *fixed) -> dict[int, bool]:
    return {label: unfit <= MAX_UNFIT_SHARE * voxels for label, (voxels, unfit) in report.items()}


FITS = Aggregation(_fits, _added, _kept)


def fitting(data: da.Array, shapes: dict[int, Shape], voxel_edge: tuple[float, ...], offset: Sequence[int] | None = None) -> dict[int, bool]:
    """Whether each shape stands for every piece of its instance in ``data``; an instance with no voxels there does not fit. ``offset`` is
    where ``data``'s first voxel is in the shapes' frame."""
    import dask
    found = dask.compute(aggregate(FITS, data, voxel_edge, shapes, offset=offset))[0]
    return {label: found.get(label, False) for label in shapes}
