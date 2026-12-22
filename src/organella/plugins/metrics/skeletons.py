"""``skeletons``: the curve skeleton of each instance of the structures named by --skeletons: how many branches, how long, how straight,
and where it ends.

Traced chunk by chunk, every label of a chunk at once: kimimaro's TEASAR in a volume (each chunk read with a halo, the traces cut to
the chunk's own voxels and joined where they meet at a face), a thinning in a plane (read as one chunk). The result is not the trace of
the whole instance: where a path crosses a face it can differ by a voxel or two. Reach is relative to each instance's own width.

    instance rows  instance_branches, instance_length, instance_tortuosity, instance_tortuosity_local, instance_soam: for every labelled structure
                   once any is traced,
                   NaN where it is not
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

import dask
import dask.array as da
import kimimaro
import numpy as np
from osteoid import Skeleton
from scipy import ndimage
from skimage.morphology import skeletonize

from organella.arrays.aggregation import Aggregation, Read, aggregate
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

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> dict[int, Result]:
        edge, cells = tuple(sample.voxel_size.size), sample.objects.ids
        measured = [s for s in sample.labelled() if settings.instances and any(found[c]["stats"][s.name].height for c in cells)]
        done = {s.name: _traced_by_cell(s.data, sample.objects.map, edge, settings) for s in measured if settings.wants_skeleton(s.name)}
        results = {}
        for cell in cells:
            stats = found[cell]["stats"]
            traced = {name: [by_cell.get(cell, {}).get(int(label), _untraced(len(edge))) for label in stats[name]["id"]]
                      for name, by_cell in done.items()}
            tips = {name: {int(label): t.tips for label, t in zip(stats[name]["id"], each, strict=True)} for name, each in traced.items()}
            # Once any structure is traced, every one has the columns, NaN where it was not.
            instances = [instance_columns(s.name, stats[s.name]["id"], **_columns(traced.get(s.name), stats[s.name].height))
                         for s in measured if stats[s.name].height] if traced else []
            results[cell] = Result({RowType.INSTANCE: stacked(instances)}, {"skeletons": traced, "tips": tips})
        return results


def _untraced(ndim: int) -> Traced:
    return Traced(*graph_metrics(None, 1.0), np.zeros((0, ndim)))


def _traced_by_cell(data: da.Array, cells: da.Array, edge: tuple[float, ...], settings: Settings) -> dict[int, dict[int, Traced]]:
    """The skeleton of every label of ``data``, per object of ``cells``."""
    if data.ndim == 3:
        data = data.rechunk([_chunk_sizes(n, SKELETON_CHUNK, SKELETON_HALO) for n in data.shape])
    else:
        data = data.rechunk(data.shape)         # a plane is thinned whole: a thinning cut at a face would not join
    halo = min(SKELETON_HALO, *data.shape) if data.ndim == 3 else 0
    return traced_labels(data, edge, settings.skeleton_params, settings.keep_skeletons, halo, cells)


def _columns(traced: list[Traced] | None, n: int) -> dict[str, np.ndarray]:
    return {f"instance_{column}": (np.array([getattr(t, attribute) for t in traced], dtype=np.float64) if traced is not None
                                   else np.full(n, np.nan))
            for column, attribute in (("branches", "branches"), ("length", "length_phys"), ("tortuosity", "tortuosity"),
                                      ("tortuosity_local", "tortuosity_local"), ("soam", "soam"))}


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
    tortuosity_local: float
    soam: float
    tips: np.ndarray
    # The whole skeleton, kept only when it is drawn.
    vertices: np.ndarray | None = None
    edges: np.ndarray | None = None
    radii: np.ndarray | None = None


class _Polyline:
    """A 2D skeleton read the way kimimaro's is: vertices, edges, length."""

    __slots__ = ("vertices", "edges", "radii")

    def __init__(self, vertices: np.ndarray, edges: np.ndarray, radii: np.ndarray) -> None:
        self.vertices, self.edges, self.radii = vertices, edges, radii   # radii: how far each vertex is from the boundary, µm

    def cable_length(self) -> float:
        if len(self.edges) == 0:
            return 0.0
        return float(np.linalg.norm(self.vertices[self.edges[:, 0]] - self.vertices[self.edges[:, 1]], axis=1).sum())


def prune_spurs(skeleton, factor: float):
    """Cut the terminal branches shorter than ``factor`` radii, in place; the skeleton back.

    A terminal branch runs from a tip to its junction; its length is compared with the radius there, or with the instance's median radius
    where that is larger: a fork at a blunt end has its junction near the boundary, where the radius is small. Short ones go first.
    The longest branches at a junction are never cut, and an unbranched path is left alone.
    """
    vertices, edges = np.asarray(skeleton.vertices), np.asarray(skeleton.edges)
    radii = skeleton.radii
    if factor <= 0 or len(edges) == 0 or radii is None or len(radii) != len(vertices):
        return skeleton
    pos, radius = vertices.astype(np.float64), np.asarray(radii, dtype=np.float64)
    radius = np.maximum(radius, float(np.median(radius)))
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


# A branch is cut into consecutive pieces of this length, in µm, for the local tortuosity.
TORTUOSITY_PIECE = 1.0


# The sum of angles metric resamples every branch at this many of the largest voxel side, so that the voxel lattice is not read as bending.
SOAM_STEP_VOXELS = 3
# Near a tip the trace runs into the rounded end of the instance, towards whichever boundary voxel lies farthest, and bends where the
# instance does not; the turning within this many median radii of a tip is not counted.
SOAM_TIP_RADII = 2.0


def graph_metrics(skeleton, step: float) -> tuple[float, float, float, float, float]:
    """``(branches, cable length in µm, tortuosity, local tortuosity, sum of angles metric in rad/µm)`` of a skeleton.

    Branches are chains between tips and junctions. The skeleton is measured as it is: it has been smoothed once, in ``_traced``, and
    is stored and drawn as measured. Tortuosity is the length-weighted mean of arc over chord per branch (1 is straight): the distance
    metric of Bullitt et al. (IEEE Trans. Med. Imaging 2003). The local tortuosity cuts every branch into pieces of TORTUOSITY_PIECE
    and averages arc over chord over the pieces of all branches. The sum of angles metric (SOAM, Bullitt et al. 2003) resamples every
    branch at ``step`` µm, adds up the angle between each step and the next over all branches, and divides by the length of those
    branches: how much the skeleton turns per µm, 0 for straight lines. The turning within SOAM_TIP_RADII median radii of a tip is
    left out, where the trace runs into the end of the instance. Bullitt's torsion term is left out: only the change in direction is
    counted, not the twist of the plane it turns in.
    """
    if skeleton is None or len(skeleton.vertices) == 0 or len(skeleton.edges) == 0:
        return 0, 0.0, np.nan, np.nan, np.nan
    vertices, edges = np.asarray(skeleton.vertices, dtype=np.float64), np.asarray(skeleton.edges)
    degree = np.bincount(edges.reshape(-1), minlength=len(vertices))
    adjacent: list[list[int]] = [[] for _ in range(len(vertices))]
    for a, b in edges:
        adjacent[int(a)].append(int(b))
        adjacent[int(b)].append(int(a))
    segments = _branch_segments(adjacent, degree)
    radii = getattr(skeleton, "radii", None)
    trim = SOAM_TIP_RADII * float(np.median(radii)) if radii is not None and len(radii) else 0.0
    total_arc = weighted = length = turned = 0.0
    pieces: list[np.ndarray] = []
    for path in segments:
        points = vertices[path]
        arc = float(np.linalg.norm(np.diff(points, axis=0), axis=1).sum())
        length += arc      # a closed loop has no chord but has a length
        chord = float(np.linalg.norm(points[-1] - points[0]))
        if arc > 0 and chord > 0:
            weighted += arc * (arc / chord)
            total_arc += arc
        pieces.append(piecewise(points, TORTUOSITY_PIECE))
        turned += turning(points, step, trim if degree[path[0]] == 1 else 0.0, trim if degree[path[-1]] == 1 else 0.0)
    both = np.concatenate(pieces) if pieces else np.zeros((0, 2))
    return (len(segments), length, weighted / total_arc if total_arc > 0 else np.nan,
            float((both[:, 0] / both[:, 1]).mean()) if len(both) else np.nan,
            turned / length if length > 0 else np.nan)


def resampled(points: np.ndarray, step: float) -> np.ndarray:
    """A polyline's points every ``step`` along it from its start, and its end: the last step is the shorter one that is left."""
    steps = np.linalg.norm(np.diff(points, axis=0), axis=1)
    along = np.concatenate([[0.0], np.cumsum(steps)])
    if along[-1] <= 0:
        return points[:1]
    cuts = np.append(np.arange(0.0, along[-1], step), along[-1])
    return np.stack([np.interp(cuts, along, points[:, k]) for k in range(points.shape[1])], axis=1)


def turning(points: np.ndarray, step: float, skip_start: float = 0.0, skip_end: float = 0.0) -> float:
    """The angles, in radians, between each step and the next of a polyline resampled every ``step``, added up; those at points
    closer than ``skip_start`` to its start or ``skip_end`` to its end, along it, left out."""
    if len(points) < 3:
        return 0.0
    p = resampled(points, step)
    d = np.diff(p, axis=0)
    steps = np.linalg.norm(d, axis=1)
    keep = steps > 0
    d, along = d[keep], np.concatenate([[0.0], np.cumsum(steps[keep])])
    if len(d) < 2:
        return 0.0
    d /= np.linalg.norm(d, axis=1)[:, None]
    angles = np.arccos(np.clip((d[:-1] * d[1:]).sum(axis=1), -1.0, 1.0))
    at = along[1:-1]                    # where each angle is, along the line
    return float(angles[(at >= skip_start) & (at <= along[-1] - skip_end)].sum())


def piecewise(points: np.ndarray, piece: float) -> np.ndarray:
    """Arc and chord of each consecutive ``piece`` along a polyline, from its start, as rows ``(arc, chord)``; what is left at the
    end, shorter than a piece, is not used. A line shorter than ``piece`` is one piece, all of it. Pieces with no chord are left out."""
    if len(points) < 2:
        return np.zeros((0, 2))
    steps = np.linalg.norm(np.diff(points, axis=0), axis=1)
    along = np.concatenate([[0.0], np.cumsum(steps)])
    arc = along[-1]
    if arc <= 0:
        return np.zeros((0, 2))
    count = int(arc // piece)
    if count == 0:
        chord = float(np.linalg.norm(points[-1] - points[0]))
        return np.array([[arc, chord]]) if chord > 0 else np.zeros((0, 2))
    cuts = np.arange(count + 1) * piece
    k = np.clip(np.searchsorted(along, cuts, side="right") - 1, 0, len(steps) - 1)
    t = ((cuts - along[k]) / np.where(steps[k] > 0, steps[k], 1.0))[:, None]
    chords = np.linalg.norm(np.diff(points[k] + t * (points[k + 1] - points[k]), axis=0), axis=1)
    chords = chords[chords > 0]
    return np.stack([np.full(len(chords), piece), chords], axis=1)


# Laplacian passes over a centre line, and how far each moves a node toward its neighbours' average.
CENTRE_LINE_PASSES = 10
CENTRE_LINE_STRENGTH = 0.5


def smooth_centre_line(vertices: np.ndarray, edges: np.ndarray, radii: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Take the voxel lattice out of a skeleton. Only nodes with two neighbours move; junctions and tips stay."""
    if len(vertices) < 3 or len(edges) == 0:
        return vertices, radii
    left, right = edges[:, 0].astype(np.intp), edges[:, 1].astype(np.intp)
    degree = np.bincount(left, minlength=len(vertices)) + np.bincount(right, minlength=len(vertices))
    moving = degree == 2
    if not moving.any():
        return vertices, radii
    points, widths = vertices.astype(np.float64, copy=True), radii.astype(np.float64, copy=True)
    share = np.maximum(degree, 1)
    for _ in range(CENTRE_LINE_PASSES):
        neighbour_points, neighbour_widths = np.zeros_like(points), np.zeros_like(widths)
        np.add.at(neighbour_points, left, points[right])
        np.add.at(neighbour_points, right, points[left])
        np.add.at(neighbour_widths, left, widths[right])
        np.add.at(neighbour_widths, right, widths[left])
        points[moving] += CENTRE_LINE_STRENGTH * (neighbour_points / share[:, None] - points)[moving]
        widths[moving] += CENTRE_LINE_STRENGTH * (neighbour_widths / share - widths)[moving]
    return points.astype(np.float32), widths.astype(np.float32)


def _smoothed(skeleton):
    """The skeleton with the voxel staircase taken out of its line: the one smoothing, so what is measured is what is stored and drawn.
    The raw path from voxel to voxel is a staircase about 10% longer than the line it follows. Tips and junctions stay where they are."""
    if len(skeleton.vertices) < 3 or len(skeleton.edges) == 0:
        return skeleton
    vertices, radii = smooth_centre_line(np.asarray(skeleton.vertices, dtype=np.float64), np.asarray(skeleton.edges), np.asarray(skeleton.radii, dtype=np.float64))
    return _Polyline(np.asarray(vertices, dtype=np.float64), np.asarray(skeleton.edges), np.asarray(radii, dtype=np.float64))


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


# Chunks of this many voxels along an axis are traced at a time (a last chunk shorter than the halo joins the one before it).
SKELETON_CHUNK = 256
# Voxels read round a chunk: a radius, and so the reach of TEASAR round a path, is only right where the instance is whole in the read.
SKELETON_HALO = 24
# A fragment's end this close to a face of its chunk (in voxels) is joined to the end of the same label on the other side.
JOIN_VOXELS = 4.0

Fragment = tuple[np.ndarray, np.ndarray, np.ndarray | None]      # vertices (voxels of the volume), edges, radii (µm; None in a plane)


def _chunk_sizes(length: int, edge: int, least: int) -> tuple[int, ...]:
    """Chunk sizes along one axis, ``edge`` each, the last one joined to the one before when it is shorter than ``least``."""
    sizes = [edge] * (length // edge) + ([length % edge] if length % edge else [])
    if len(sizes) > 1 and sizes[-1] < least:
        sizes[-2:] = [sizes[-2] + sizes[-1]]
    return tuple(sizes)


def _fragments(read: Read, window: np.ndarray, voxel_edge: tuple[float, ...], params: SkeletonParams, keep: bool) -> dict[int, list[Fragment]]:
    """For each label with voxels in the chunk's core, the part of its trace that lies in the core. Every label is traced in one call.
    (``keep`` is for ``_traced``: a chunk and the finish take the same fixed arguments.)"""
    present = np.unique(window[read.core])
    if not (present > 0).any():
        return {}
    if window.ndim == 2:
        return {int(label): [_thinned(window == label, read.origin, voxel_edge)] for label in present[present > 0]
                if np.count_nonzero(window == label) >= DUST_VOXELS}
    labels = window if np.issubdtype(window.dtype, np.unsignedinteger) else window.astype(np.uint64)      # kimimaro takes unsigned ids
    traced = kimimaro.skeletonize(np.asfortranarray(labels), teasar_params=_teasar(params, voxel_edge), anisotropy=voxel_edge,
                                  dust_threshold=DUST_VOXELS, fix_branching=True, fix_borders=True, progress=False, parallel=1)
    inside = np.array([n - 2 * h for n, h in zip(window.shape, read.halo, strict=True)])
    out: dict[int, list[Fragment]] = {}
    for label, skeleton in traced.items():
        if int(label) not in present or len(skeleton.vertices) == 0:
            continue
        voxels = np.rint(np.asarray(skeleton.vertices, dtype=np.float64) / np.asarray(voxel_edge)) - np.array(read.halo)      # in the core's frame
        within = np.all((voxels >= 0) & (voxels < inside), axis=1)
        if not within.any():
            continue
        remap = np.cumsum(within) - 1
        edges = np.asarray(skeleton.edges)
        edges = edges[within[edges[:, 0]] & within[edges[:, 1]]]
        out[int(label)] = [(voxels[within] + read.origin, remap[edges], np.asarray(skeleton.radii, dtype=np.float64)[within])]
    return out


def _thinned(region: np.ndarray, origin: np.ndarray, voxel_edge: tuple[float, ...]) -> Fragment:
    """One label's medial axis in a plane (TEASAR is 3D only), as vertices, and an edge between every 4-connected pair and between a
    diagonal pair with no skeleton pixel next to both, so a junction is one node and a diagonal step is the square root of two long; and
    each vertex's distance to the boundary in µm, which spurs are pruned against as in a volume."""
    coords = np.argwhere(skeletonize(region))
    radii = ndimage.distance_transform_edt(region, sampling=voxel_edge)[tuple(coords.T)]
    index = {(int(y), int(x)): i for i, (y, x) in enumerate(coords)}
    edges = [(i, index[(int(y) + dy, int(x) + dx)]) for i, (y, x) in enumerate(coords)
             for dy, dx in _PLANAR_NEIGHBOURS if (int(y) + dy, int(x) + dx) in index
             and not (dy and dx and ((int(y) + dy, int(x)) in index or (int(y), int(x) + dx) in index))]
    return coords + origin, np.asarray(edges, dtype=int).reshape(-1, 2), radii


def _gathered(reports: list[dict[int, list[Fragment]]]) -> dict[int, list[Fragment]]:
    out: dict[int, list[Fragment]] = {}
    for report in reports:
        for label, fragments in report.items():
            out.setdefault(label, []).extend(fragments)
    return out


def _joined(parts: list[Fragment], voxel_edge: tuple[float, ...]) -> Skeleton:
    """One skeleton from the fragments of a label: the pieces that meet at a face of a chunk are joined by kimimaro, at their nearest
    vertices when these are no farther apart than their radii and ``JOIN_VOXELS`` voxels allow."""
    starts = np.cumsum([0] + [len(p[0]) for p in parts])[:-1]
    edges = [p[1] + start for p, start in zip(parts, starts, strict=True) if len(p[1])]
    whole = Skeleton(np.concatenate([p[0] for p in parts]) * np.asarray(voxel_edge), np.concatenate(edges) if edges else np.zeros((0, 2), int),
                     np.concatenate([p[2] for p in parts]).astype(np.float32), space="physical")     # type: ignore[arg-type]
    return kimimaro.join_close_components([whole], radius=JOIN_VOXELS * max(voxel_edge), restrict_by_radius=True)


def _traced(gathered: dict[int, list[Fragment]], voxel_edge: tuple[float, ...], params: SkeletonParams, keep: bool) -> dict[int, Traced]:
    """The metrics of each label's joined skeleton, spurs pruned; the skeleton itself where it is drawn."""
    out: dict[int, Traced] = {}
    for label, fragments in gathered.items():
        if len(voxel_edge) == 2:      # a plane is thinned whole, so one fragment
            vertices, edges, radii = fragments[0]
            assert radii is not None   # a plane's fragment always carries its radii
            skeleton = prune_spurs(_Polyline(vertices * np.asarray(voxel_edge, dtype=float), edges, radii), params.prune)
        else:
            skeleton = prune_spurs(_joined(fragments, voxel_edge), params.prune)
        skeleton = _smoothed(skeleton)
        metrics = graph_metrics(skeleton, SOAM_STEP_VOXELS * float(np.max(voxel_edge)))
        whole = (np.asarray(skeleton.vertices), np.asarray(skeleton.edges), skeleton.radii) if keep else (None,) * 3
        out[label] = Traced(*metrics, tips_phys(skeleton), *whole)
    return out


GATHERED = Aggregation(_fragments, _gathered, lambda gathered, *fixed: gathered)
# The labels are finished in this many tasks at most, so that no one process joins and prunes every instance's skeleton.
FINISH_TASKS = 256


def traced_labels(data: da.Array, edge: tuple[float, ...], params: SkeletonParams, keep: bool, halo: int,
                  cells: da.Array | None = None) -> dict:
    """The skeleton of every label of ``data``: the chunks' fragments gathered by label, then the labels dealt out to tasks that join and
    measure them. With ``cells``, ``{object: {label: Traced}}``."""
    if cells is None:
        return traced_labels(data, edge, params, keep, halo, da.ones(data.shape, np.uint8, chunks=data.chunks)).get(1, {})
    gathered = dask.compute(aggregate(GATHERED, data, edge, params, keep, halo=halo, cells=cells))[0]
    pairs = [(cell, label) for cell, labels in gathered.items() for label in labels]
    parts = [dask.delayed(_traced_pairs)([(cell, label, gathered[cell][label]) for cell, label in pairs[task::FINISH_TASKS]], edge, params, keep)
             for task in range(min(FINISH_TASKS, len(pairs)))]
    out: dict[int, dict[int, Traced]] = {cell: {} for cell in gathered}
    for part in dask.compute(*parts):
        for cell, label, found in part:
            out[cell][label] = found
    return out


def _traced_pairs(pieces: list, edge: tuple[float, ...], params: SkeletonParams, keep: bool) -> list:
    return [(cell, label, _traced({label: fragments}, edge, params, keep)[label]) for cell, label, fragments in pieces]
