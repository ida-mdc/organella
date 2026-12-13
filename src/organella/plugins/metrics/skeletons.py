"""``skeletons``: the curve skeleton of each instance of the structures named by --skeletons: how many branches, how long, how straight,
and where it ends.

Traced one instance at a time in its own box: kimimaro's TEASAR in a volume, a thinning in a plane.
Reach is relative to each instance's own width.

    instance rows  instance_branches, instance_length, instance_tortuosity: for every labelled structure once any is traced,
                   NaN where it is not
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

import dask.array as da
import kimimaro
import numpy as np
from dask.delayed import Delayed
from skimage.morphology import skeletonize

from organella.arrays.chunks import windowed
from organella.arrays.windows import box, over_instances
from organella.core import RowType, Sample
from organella.core.contracts import Result
from organella.core.rows import instance_columns, stacked
from organella.core.settings import Settings, SkeletonParams


class Skeletons:
    NAME = "skeletons"
    NEEDS = ("stats",)
    # skeletons: per traced structure, a Traced per instance in the order of its stats rows
    # tips:      per traced structure, label -> the skeleton's end points (n, ndim) in µm
    PROVIDES = ("skeletons", "tips")
    ROWS = (RowType.INSTANCE,)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        stats, edge = found["stats"], tuple(sample.voxel_size.size)
        measured = [s for s in sample.labelled() if settings.instances and stats[s.name].height]
        traced = {s.name: over_instances(s.data, stats[s.name],
                                         lambda data, low, high, label: lazy_skeleton(data, low, high, label, edge, settings.skeleton_params,
                                                                                      settings.max_skeleton_voxels, settings.keep_skeletons),
                                         settings.surface_batch)
                  for s in measured if settings.wants_skeleton(s.name)}
        tips = {name: {int(label): t.tips for label, t in zip(stats[name]["id"], each, strict=True)} for name, each in traced.items()}
        # Once any structure is traced, every one has the columns, NaN where it was not.
        instances = [instance_columns(s.name, stats[s.name]["id"], **_columns(traced.get(s.name), stats[s.name].height))
                     for s in measured] if traced else []
        return Result({RowType.INSTANCE: stacked(instances)}, {"skeletons": traced, "tips": tips})


def _columns(traced: list[Traced] | None, n: int) -> dict[str, np.ndarray]:
    return {f"instance_{column}": (np.array([getattr(t, attribute) for t in traced], dtype=np.float64) if traced is not None
                                   else np.full(n, np.nan))
            for column, attribute in (("branches", "branches"), ("length", "length_phys"), ("tortuosity", "tortuosity"))}


# Below this many voxels there is nothing to trace.
DUST_VOXELS = 2
# 8-connected neighbour offsets, each pair counted once: the edges of a 2D skeleton.
_PLANAR_NEIGHBOURS = ((0, 1), (1, 0), (1, 1), (1, -1))


@dataclass(frozen=True, slots=True, eq=False)
class Traced:
    """What one instance's skeleton comes to: its metrics and its tips (µm, array order). Opaque to dask."""

    branches: float
    length_phys: float
    tortuosity: float
    tips: np.ndarray
    # The whole skeleton, kept only when it is drawn.
    vertices: np.ndarray | None = None
    edges: np.ndarray | None = None
    radii: np.ndarray | None = None


def _unmeasured(ndim: int) -> Traced:
    return Traced(np.nan, np.nan, np.nan, np.zeros((0, ndim)))


class _Polyline:
    """A 2D skeleton read the way kimimaro's is: vertices, edges, length."""

    __slots__ = ("vertices", "edges", "radii")

    def __init__(self, vertices: np.ndarray, edges: np.ndarray) -> None:
        self.vertices, self.edges, self.radii = vertices, edges, None   # a thinning has no radius

    def cable_length(self) -> float:
        if len(self.edges) == 0:
            return 0.0
        return float(np.linalg.norm(self.vertices[self.edges[:, 0]] - self.vertices[self.edges[:, 1]], axis=1).sum())


def prune_spurs(skeleton, factor: float):
    """Cut the terminal branches shorter than ``factor`` radii, in place; the skeleton back.

    A terminal branch runs from a tip to its junction; its length is compared with the radius there. Short ones go first.
    The longest branches at a junction are never cut, and an unbranched path is left alone.
    """
    vertices, edges = np.asarray(skeleton.vertices), np.asarray(skeleton.edges)
    radii = skeleton.radii
    if factor <= 0 or len(edges) == 0 or radii is None or len(radii) != len(vertices):
        return skeleton
    pos, radius = vertices.astype(np.float64), np.asarray(radii, dtype=np.float64)
    neighbours: list[set[int]] = [set() for _ in range(len(vertices))]
    for a, b in edges:
        neighbours[int(a)].add(int(b))
        neighbours[int(b)].add(int(a))

    removed: set[int] = set()
    while _cut_shortest_spurs(neighbours, pos, radius, factor, removed):
        pass
    if not removed:
        return skeleton
    keep = np.array([v for v in range(len(vertices)) if v not in removed])
    remap = np.full(len(vertices), -1, dtype=np.int64)
    remap[keep] = np.arange(len(keep))
    kept = np.array([(remap[a], remap[b]) for a, b in edges if a not in removed and b not in removed], dtype=edges.dtype)
    skeleton.vertices, skeleton.edges, skeleton.radii = vertices[keep], kept.reshape(-1, 2), np.asarray(radii)[keep]
    if getattr(skeleton, "vertex_types", None) is not None:
        skeleton.vertex_types = np.asarray(skeleton.vertex_types)[keep]
    return skeleton


def _terminal_branch(neighbours: list[set[int]], pos: np.ndarray, tip: int) -> tuple[float, list[int]]:
    """The length of the branch from ``tip`` to the first junction (or the end of the path), and the vertices on it, junction last."""
    path, previous, here, length = [tip], None, tip, 0.0
    while len(neighbours[here]) <= 2:
        step = [n for n in neighbours[here] if n != previous]
        if not step:
            break
        previous, here = here, step[0]
        length += float(np.linalg.norm(pos[here] - pos[previous]))
        path.append(here)
    return length, path


def _cut_shortest_spurs(neighbours: list[set[int]], pos: np.ndarray, radius: np.ndarray, factor: float, removed: set[int]) -> bool:
    """One round: cut every terminal branch shorter than ``factor`` radii at its junction, shortest first. Whether any was cut."""
    spurs = []
    for tip in range(len(neighbours)):
        if len(neighbours[tip]) != 1 or tip in removed:
            continue
        length, path = _terminal_branch(neighbours, pos, tip)
        if len(neighbours[path[-1]]) >= 3 and length < factor * radius[path[-1]]:
            spurs.append((length, path))
    cut = False
    for _, path in sorted(spurs, key=lambda spur: spur[0]):
        if len(neighbours[path[-1]]) < 3:   # an earlier cut this round left it a plain bend
            continue
        for vertex in path[:-1]:
            for n in neighbours[vertex]:
                neighbours[n].discard(vertex)
            neighbours[vertex] = set()
            removed.add(vertex)
        cut = True
    return cut


def _branch_segments(adjacent: list[list[int]], degree: np.ndarray) -> list[list[int]]:
    """Split a skeleton graph into maximal chains between nodes of degree other than 2."""
    def key(a: int, b: int) -> tuple[int, int]:
        return (a, b) if a < b else (b, a)

    seen: set[tuple[int, int]] = set()
    segments: list[list[int]] = []
    breakpoints = [v for v in range(len(adjacent)) if adjacent[v] and degree[v] != 2]
    # A closed loop has no breakpoint, also when another part of the skeleton has: every chain between breakpoints is walked from them
    # first, and the edges left over, which are loops, are walked from any of their vertices.
    listed = set(breakpoints)
    for start in [*breakpoints, *(v for v in range(len(adjacent)) if adjacent[v] and v not in listed)]:
        for neighbour in adjacent[start]:
            if key(start, neighbour) in seen:
                continue
            seen.add(key(start, neighbour))
            path, previous, current = [start, neighbour], start, neighbour
            while degree[current] == 2:
                following = [x for x in adjacent[current] if x != previous]
                if not following or key(current, following[0]) in seen:
                    break
                seen.add(key(current, following[0]))
                path.append(following[0])
                previous, current = current, following[0]
            segments.append(path)
    return segments


def _smoothed(points: np.ndarray, window: int = 2, passes: int = 2) -> np.ndarray:
    """A moving average along a polyline, ends fixed: it removes the voxel staircase that would inflate tortuosity."""
    if len(points) <= 2:
        return points
    p = points.astype(np.float64, copy=True)
    for _ in range(passes):
        q = p.copy()
        for i in range(1, len(p) - 1):
            q[i] = p[max(0, i - window):min(len(p), i + window + 1)].mean(axis=0)
        p = q
    return p


def graph_metrics(skeleton) -> tuple[float, float, float]:
    """``(branches, cable length in µm, tortuosity)`` of a skeleton.

    Branches are chains between tips and junctions. The cable length is the sum of their smoothed arcs, so that it follows the same
    path the tortuosity does: the raw voxel-to-voxel path is a staircase about 10% longer than the line it follows. Tortuosity is the
    length-weighted mean of arc over chord per branch (1 is straight).
    """
    if skeleton is None or len(skeleton.vertices) == 0 or len(skeleton.edges) == 0:
        return 0, 0.0, np.nan
    vertices, edges = np.asarray(skeleton.vertices, dtype=np.float64), np.asarray(skeleton.edges)
    degree = np.bincount(edges.reshape(-1), minlength=len(vertices))
    adjacent: list[list[int]] = [[] for _ in range(len(vertices))]
    for a, b in edges:
        adjacent[int(a)].append(int(b))
        adjacent[int(b)].append(int(a))
    segments = _branch_segments(adjacent, degree)
    total_arc = weighted = length = 0.0
    for path in segments:
        points = _smoothed(vertices[path])
        arc = float(np.linalg.norm(np.diff(points, axis=0), axis=1).sum())
        length += arc      # a closed loop has no chord but has a length
        chord = float(np.linalg.norm(points[-1] - points[0]))
        if arc > 0 and chord > 0:
            weighted += arc * (arc / chord)
            total_arc += arc
    return len(segments), length, weighted / total_arc if total_arc > 0 else np.nan


def tips_phys(skeleton) -> np.ndarray:
    """Where a skeleton stops: its degree-1 vertices. A closed loop, or a lone vertex, has none."""
    vertices, edges = np.asarray(skeleton.vertices, dtype=np.float64), np.asarray(skeleton.edges)
    if not len(vertices) or not edges.size:
        return vertices[:0]
    return vertices[np.bincount(edges.reshape(-1).astype(np.int64), minlength=len(vertices)) == 1]


def _teasar(params: SkeletonParams, voxel_edge: tuple[float, ...]) -> dict:
    """kimimaro's parameters for this resolution; its soma handling targets neurons, not organelles."""
    return {"scale": params.scale, "const": params.const_voxels * max(voxel_edge), "pdrf_scale": 100000,
            "pdrf_exponent": 4, "soma_detection_threshold": 1e9, "soma_acceptance_threshold": 1e9}


def _trace_volume(window: np.ndarray, label: int, origin: np.ndarray, voxel_edge: tuple[float, ...],
                  params: SkeletonParams):
    """One instance's centre line, in the volume's frame. The window is grown by a voxel wherever the volume has one
    to spare, so only an instance that really reaches the volume's face is anchored there."""
    # A fresh mask of this one label: the box holds whatever else passes through it, kimimaro traces every id, and the
    # window may be a view of a chunk shared with other instances, which must not be written to.
    crop = np.asfortranarray(window == label, dtype=np.uint8)
    skeleton = kimimaro.skeletonize(
        crop, teasar_params=_teasar(params, voxel_edge), anisotropy=voxel_edge, dust_threshold=DUST_VOXELS,
        fix_branching=True, fix_borders=True, progress=False, parallel=1, in_place=True,
    ).get(1)
    if skeleton is None:
        return None
    # Into the volume's frame in voxels first: a vertex is a voxel centre, so the micrometres that come back are the
    # ones a trace of the whole volume would have given.
    anisotropy = np.asarray(voxel_edge, dtype=np.float32)
    voxels = np.rint(np.asarray(skeleton.vertices, dtype=np.float64) / anisotropy) + origin
    skeleton.vertices = voxels.astype(np.float32) * anisotropy
    return prune_spurs(skeleton, params.prune)


def _trace_plane(window: np.ndarray, label: int, origin: np.ndarray, voxel_edge: tuple[float, ...]):
    """One instance's medial axis in a plane: TEASAR is 3D only, so a plane gets a thinning.
    It has an edge between every 4-connected pair and between a diagonal pair with no skeleton pixel next to both, so a junction is
    one node and a diagonal step is the square root of two pixels long."""
    region = window == label
    if int(region.sum()) < DUST_VOXELS:
        return None
    coords = np.argwhere(skeletonize(region))
    if not len(coords):
        return _Polyline(np.zeros((0, 2)), np.zeros((0, 2), dtype=int))
    index = {(int(y), int(x)): i for i, (y, x) in enumerate(coords)}
    edges = [(i, index[(int(y) + dy, int(x) + dx)]) for i, (y, x) in enumerate(coords)
             for dy, dx in _PLANAR_NEIGHBOURS if (int(y) + dy, int(x) + dx) in index
             and not (dy and dx and ((int(y) + dy, int(x)) in index or (int(y), int(x) + dx) in index))]
    vertices = (coords + origin).astype(np.float64) * np.asarray(voxel_edge, dtype=float)
    return _Polyline(vertices, np.asarray(edges, dtype=int).reshape(-1, 2))


def _summarise(window: np.ndarray, label: int, origin: np.ndarray, voxel_edge: tuple[float, ...],
               params: SkeletonParams, max_voxels: int | None, keep: bool) -> Traced:
    ndim = len(voxel_edge)
    if max_voxels is not None and np.count_nonzero(window == label) > max_voxels:
        return _unmeasured(ndim)   # over the size cap: not measured, which is not the same as no branches
    traced = _trace_volume(window, label, origin, voxel_edge, params) if ndim == 3 else _trace_plane(window, label, origin, voxel_edge)
    branches, length, tortuosity = graph_metrics(traced)
    if traced is None:
        return Traced(branches, length, tortuosity, np.zeros((0, ndim)))
    whole = (np.asarray(traced.vertices), np.asarray(traced.edges), traced.radii) if keep else (None,) * 3
    return Traced(branches, length, tortuosity, tips_phys(traced), *whole)


def lazy_skeleton(data: da.Array, low: np.ndarray, high: np.ndarray, label: int, voxel_edge: tuple[float, ...],
                  params: SkeletonParams, max_voxels: int | None, keep: bool = False) -> Delayed:
    pad = 1 if len(low) == 3 else 0
    origin = np.maximum(low - pad, 0)
    return windowed(box(data, low, high, pad=pad), _summarise, label, origin, voxel_edge, params, max_voxels, keep)
