"""Big surfaces drawn chunk by chunk, as the fragments of a tileset: no mesh, and no box of voxels, is ever held whole.

A volume of labels (a mask is the label 1) is cut in chunks of ``FRAGMENT_EDGE`` voxels. A chunk is read with a halo; every label in its core is
meshed from its own smoothed signed distance field, by marching cubes on the cells whose lower corner is in the core. The cells of two chunks
never overlap and read the same field values, so the pieces join where a whole-box mesh of the same field would. One tile holds the meshes of
all the labels in a chunk, each vertex with its label's position in the list asked for.

The levels of detail come from the same field: level *l* is marching cubes on every 2^l-th sample of it, so a chunk is read once and meshed at every
level. A tile of level *l* is the pieces of the 2^l x 2^l x 2^l chunks in its cell, which are the nested grids of ``levels.py``; the level's error is
the edge of its sample: an object thinner than that may have no surface at the level, which is what the error says.
"""
from __future__ import annotations

import functools
import math
from typing import Hashable, Sequence

import dask
import dask.array as da
import edt
import numpy as np
from dask.array.overlap import overlap
from dask.delayed import Delayed
from scipy.ndimage import gaussian_filter, maximum_filter
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from skimage.measure import marching_cubes

from organella.arrays.aggregation import Aggregation, aggregate
from organella.arrays.chunks import grouped, over_chunks
from organella.geometry.levels import Fragment, Level
from organella.geometry.tileset import glb

# Voxels along each axis of a chunk, and so of a fragment's cell, at every level.
FRAGMENT_EDGE = 128
# Background voxels added round the mask so that a surface at its border is closed by cells of the padded array.
BORDER = 2
# The mask is meshed at every level until a level has no more voxels than a chunk, or at most this many levels.
MAX_LEVELS = 10
# Two vertices of one label this close, in voxels, are one: the same point that two chunks each made on the border between them
# (a tile's Draco positions are rounded to a few thousandths of a voxel).
WELD_VOXELS = 0.008
# A field smoothed with a kernel of this many sigmas on either side.
KERNEL_SIGMAS = 3.0


def halo_for(sigma_voxels: float) -> int:
    """Voxels read round a chunk: the field is wanted a kernel and a cell past the chunk, and each value of it an exact distance, which
    near a surface is from voxels within as far again."""
    return 2 * (int(math.ceil(KERNEL_SIGMAS * max(sigma_voxels, 0.0))) + 2)


def _field(window: np.ndarray, spacing: Sequence[float], sigma_voxels: float) -> np.ndarray:
    """Inside minus outside distance (in the units of ``spacing``) of the mask in ``window``, smoothed by ``sigma_voxels`` of the finest axis."""
    anisotropy = tuple(float(v) for v in spacing)
    inside = edt.edt(np.ascontiguousarray(window), anisotropy=anisotropy, black_border=False)
    values = inside - edt.edt(np.ascontiguousarray(~window), anisotropy=anisotropy, black_border=False)
    if sigma_voxels > 0:
        values = gaussian_filter(values, sigma=tuple(sigma_voxels * min(spacing) / s for s in spacing))
    return values


def _samples(low: int, size: int, edge: int, stride: int) -> slice | None:
    """The slice of a field box (which starts ``low`` voxels from the core's first, ``size`` long) that holds the samples every ``stride`` voxels
    of the core's, the last one included, or None when it holds fewer than two."""
    first, last = max(0, -(-low // stride)), min(edge // stride, (low + size - 1) // stride)
    return slice(first * stride - low, last * stride - low + 1) if last > first else None


def _label_fields(window: np.ndarray, spacing: Sequence[float], sigmas: dict[int, float], halo: int, edge: int):
    """For each label of ``sigmas`` in the core of ``window`` (``edge`` voxels, with ``halo`` round them in the read): the first voxel of its box
    (from the core's first, the core being widened by the halo), its voxels there, and its smoothed field. A label is meshed from its own field, in
    its own box; another label is background. A label that fills its box has none."""
    core = tuple(slice(halo, halo + edge) for _ in range(window.ndim))
    inside = window[core]
    wanted = np.array(sorted(sigmas))
    for label in np.unique(inside[np.isin(inside, wanted)]):
        where = np.argwhere(inside == label)
        low = where.min(axis=0)         # the core starts at ``halo`` in the read, so this is the label's box widened by the halo
        high = np.minimum(where.max(axis=0) + 2 * halo + 1, window.shape)
        binary = window[tuple(slice(int(a), int(b)) for a, b in zip(low, high, strict=True))] == label
        if binary.all():
            continue
        yield int(label), low, binary, _field(binary, spacing, sigmas[int(label)])


def _own_samples(low: np.ndarray, shape: tuple[int, ...], halo: int, edge: int) -> tuple[slice, ...]:
    """The part of a label's box (starting ``low`` from the core's first voxel, widened by the halo) that is the chunk's own."""
    return tuple(slice(max(halo - int(a), 0), min(halo - int(a) + edge, n)) for a, n in zip(low, shape, strict=True))


# Field values are counted in bins this share of the finest voxel wide: the level that keeps a label's volume is found to that.
LEVEL_BINS_PER_VOXEL = 64
# The field is read at the samples and halfway between them, in this many planes at a time: each sample stands for an eighth of a voxel.
SLAB_PLANES = 8


def _halved(values: np.ndarray, axis: int) -> np.ndarray:
    """``values`` with a sample halfway between each two along ``axis`` (the last of them repeated): twice as many, the field trilinear."""
    after = np.concatenate([np.take(values, range(1, values.shape[axis]), axis=axis), np.take(values, [-1], axis=axis)], axis=axis)
    out = np.empty(values.shape[:axis] + (2 * values.shape[axis],) + values.shape[axis + 1:], values.dtype)
    out[(slice(None),) * axis + (slice(0, None, 2),)] = values
    out[(slice(None),) * axis + (slice(1, None, 2),)] = (values + after) / 2
    return out


def _level_report(read, window: np.ndarray, spacing: tuple[float, ...], sigmas: dict[int, float], halo: int, edge: int) -> dict[int, tuple]:
    """For each label in the chunk: how many samples of its field, read at twice the density, fall in each bin of values over the chunk's own
    cells; and the label's voxels there. A cell is the samples from one to the next, so each chunk counts the cells that are its own."""
    width = min(spacing) / LEVEL_BINS_PER_VOXEL
    out = {}
    for label, low, binary, values in _label_fields(window, spacing, sigmas, halo, edge):
        own = _own_samples(low, binary.shape, halo, edge)
        bins: list[np.ndarray] = []
        counts: list[np.ndarray] = []
        for start in range(own[0].start, own[0].stop, SLAB_PLANES):
            part = (slice(start, min(start + SLAB_PLANES, own[0].stop)), *own[1:])
            # The part and one sample more on each axis (the cells' far side), read halfway between samples, and the half-steps that are the part's.
            up = values[tuple(slice(p.start, min(p.stop + 1, n)) for p, n in zip(part, values.shape, strict=True))]
            for axis in range(values.ndim):
                up = _halved(up, axis)
            up = up[tuple(slice(0, 2 * (p.stop - p.start)) for p in part)]
            found, number = np.unique(np.floor(up / width).astype(np.int64), return_counts=True)
            bins.append(found)
            counts.append(number)
        merged = _levels_added([{label: (b, c, 0)} for b, c in zip(bins, counts, strict=True)])[label]
        out[label] = (merged[0], merged[1], int(binary[own].sum()))
    return out


def _levels_added(reports: list[dict]) -> dict[int, tuple]:
    out: dict[int, tuple] = {}
    for report in reports:
        for label, (bins, counts, voxels) in report.items():
            if label in out:
                bins = np.concatenate([out[label][0], bins])
                counts = np.concatenate([out[label][1], counts])
                voxels += out[label][2]
            unique, at = np.unique(bins, return_inverse=True)
            out[label] = (unique, np.bincount(at, weights=counts).astype(np.int64), voxels)
    return out


def _levels_found(report: dict[int, tuple], read_spacing: tuple[float, ...], *fixed) -> dict[int, tuple[float, float]]:
    """For each label the level above which the field's volume (each of its samples an eighth of a voxel) is the label's voxels: smoothing pulls a
    surface inwards, a thin object loses most of its volume at level 0. The surface at this level encloses about the object's own volume. With it,
    the highest value of the field: how far the object's ridge stands above that level."""
    width = min(read_spacing) / LEVEL_BINS_PER_VOXEL
    out = {}
    for label, (bins, counts, voxels) in report.items():
        reached = min(int(np.searchsorted(np.cumsum(counts[::-1]), voxels * 2 ** len(read_spacing))), len(bins) - 1)
        out[label] = (float(bins[::-1][reached]) * width if voxels else 0.0, float(bins[-1] + 1) * width)
    return out


LEVELS = Aggregation(_level_report, _levels_added, _levels_found)


def mesh_chunk(window: np.ndarray, spacing: Sequence[float], sigmas: dict[int, float], halo: int, edge: int, levels: int,
               isos: dict[int, tuple[float, float]]) -> list[tuple[int, int, np.ndarray, np.ndarray]]:
    """The surfaces of the labels of ``sigmas`` in the core of ``window`` at each of ``levels`` levels: ``(label, level, vertices, faces)``, the
    vertices in voxels from the core's first, array order (z, y, x). A label is meshed at its own level ``isos`` of its field (and the height of its
    ridge), the same in every chunk, so the pieces join. Level *l* takes every 2^l-th sample, and the cells whose lower corner is in the core. A sample is the largest
    value within half a step of it (as far as the halo reaches, the same on both sides of a border), so a thin object stays one piece; that lifts
    the surface out by the reach, which the level is raised by, but never above halfway up the label's ridge, or a thin object would be cut again."""
    out = []
    for label, low, binary, values in _label_fields(window, spacing, sigmas, halo, edge):
        iso, peak = isos.get(label, (0.0, 0.0))
        for level in range(levels):
            stride = 2 ** level
            found = [_samples(int(a) - halo, n, edge, stride) for a, n in zip(low, values.shape, strict=True)]
            cut = [c for c in found if c is not None]
            if len(cut) < len(found):
                continue
            reach = min(stride // 2, halo)
            sampled = maximum_filter(values, size=2 * reach + 1, mode="nearest") if reach else values
            raised = iso + min(reach * min(spacing), max(peak - iso, 0.0) / 2)
            try:
                vertices, faces, _, _ = marching_cubes(sampled[tuple(cut)], level=raised, step_size=stride)
            except (ValueError, RuntimeError):      # no sample of the field is on either side of the level here
                continue
            vertices = vertices + np.array([c.start for c in cut]) + (low - halo)
            out.append((label, level, vertices, faces))
    return out


def _pieces_of(origin: np.ndarray, window: np.ndarray, spacing: tuple[float, ...], sigmas: dict[int, float], isos: dict[int, tuple[float, float]],
               position: dict[int, int], halo: int, edge: int, levels: int, shift: tuple[float, ...]) -> dict[tuple, tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """What one chunk gives each tile: for each ``(level, cell)`` its vertices (µm, x, y, z), faces and vertex ids, all labels together.
    ``shift`` is the volume's voxel (z, y, x) that is the padded array's first."""
    block = origin // (edge + 2 * halo)
    parts: dict[tuple, list] = {}
    for label, level, vertices, faces in mesh_chunk(window, spacing, sigmas, halo, edge, levels, isos):
        xyz = ((vertices + block * edge + np.array(shift))[:, ::-1] * np.array(spacing[::-1])).astype(np.float32)
        cell = tuple(int(v) >> level for v in block[::-1])
        parts.setdefault((level, cell), []).append((xyz, faces, np.full(len(xyz), position[label], dtype=np.uint32)))
    out = {}
    for key, found in parts.items():
        starts = np.cumsum([0] + [len(x) for x, _, _ in found])[:-1]
        out[key] = (np.concatenate([x for x, _, _ in found]), np.concatenate([f + a for (_, f, _), a in zip(found, starts, strict=True)]),
                    np.concatenate([i for _, _, i in found]))
    return out


def welded(xyz: np.ndarray, faces: np.ndarray, ids: np.ndarray, tolerance: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """One mesh from the pieces that were made apart: vertices of the same id (the instance) within ``tolerance`` of each other (µm) become one, so
    the pieces join along the borders of the chunks they came from. A face left with a vertex twice is dropped."""
    count = len(xyz)
    pairs = cKDTree(np.column_stack([xyz, ids.astype(np.float64) * 1e6])).query_pairs(tolerance, output_type="ndarray")
    if not len(pairs):
        return xyz, faces, ids
    _, group = connected_components(coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(count, count)), directed=False)
    first = np.unique(group, return_index=True)[1]          # each group is kept as its first vertex
    faces = group[faces]                                    # the groups are numbered 0, 1, ... in the order of ``first``
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    return xyz[first], faces, ids[first]


def _tile(chunks: list[dict], key: tuple, tolerance: float) -> tuple[int, Fragment] | None:
    """The tile ``key`` = ``(level, cell)`` from the chunks that have a piece of it: their pieces together, as one glb."""
    found = [c[key] for c in chunks if key in c]
    if not found:
        return None
    starts = np.cumsum([0] + [len(x) for x, _, _ in found])[:-1]
    xyz, faces, ids = (np.concatenate([x for x, _, _ in found]), np.concatenate([f + a for (_, f, _), a in zip(found, starts, strict=True)]),
                       np.concatenate([i for _, _, i in found]))
    xyz, faces, ids = welded(xyz, faces, ids, tolerance)
    return key[0], Fragment(key[1], glb(xyz, faces, ids), len(xyz), len(faces))


def levels_needed(shape: Sequence[int], edge: int) -> int:
    """How many levels a volume of ``shape`` voxels has: until one tile covers it."""
    return min(MAX_LEVELS, 1 + max(0, math.ceil(math.log2(max(max(shape) + 2 * BORDER, 1) / edge))))


def lazy_levels(data: da.Array, labels: Sequence[int], sigmas: Sequence[float], origin_voxels: Sequence[int] | np.ndarray,
                spacing: Sequence[float], edge: int | None = None) -> tuple[list[Level], list[Delayed]]:
    """The levels of the labels ``labels`` of one volume, finest first, without their fragments, and one lazy ``(level, fragment)`` (or ``None``)
    per tile. A vertex's id is its label's position in ``labels``; ``sigmas`` is the smoothing of each label in voxels. ``origin_voxels`` is where
    the volume's first voxel is in its own frame (z, y, x), ``spacing`` the voxel's edge in µm (z, y, x)."""
    edge = edge or FRAGMENT_EDGE
    by_label = {int(label): float(sigma) for label, sigma in zip(labels, sigmas, strict=True)}
    position = {int(label): i for i, label in enumerate(labels)}
    halo, count = halo_for(max(by_label.values())), levels_needed(data.shape, edge)
    wanted = np.asarray(sorted(by_label))
    kept = da.map_blocks(lambda block: np.where(np.isin(block, wanted), block, 0).astype(block.dtype), data, dtype=data.dtype)
    padded = da.pad(kept, [(BORDER, -(data.shape[axis] + BORDER) % edge) for axis in range(data.ndim)], mode="constant", constant_values=0).rechunk(edge)
    shift = tuple(float(o) - BORDER for o in origin_voxels)
    isos = dask.compute(aggregate(LEVELS, padded, tuple(spacing), by_label, halo, edge, halo=halo))[0]
    chunks = over_chunks(_pieces_of, [overlap(padded, depth=halo, boundary=0)], tuple(spacing), by_label, isos, position, halo, edge, count, shift)
    # A tile of level l is made from the chunks whose block, shifted down l times, is its cell.
    groups: dict[Hashable, list[int]] = {}
    for i, (origin, _) in enumerate(chunks):
        block = origin // (edge + 2 * halo)
        for level in range(count):
            groups.setdefault((level, tuple(int(v) >> level for v in block[::-1])), []).append(i)
    tiles = grouped([piece for _, piece in chunks], groups, functools.partial(_tile, tolerance=WELD_VOXELS * float(min(spacing))))
    first = tuple(shift[axis] * spacing[axis] for axis in range(data.ndim))[::-1]
    levels = [Level(error_phys=float(max(spacing)) * 2 ** l, origin=first, cell_edge=tuple(edge * 2 ** l * s for s in spacing[::-1])) for l in range(count)]
    return levels, list(tiles.values())


def assemble(levels: list[Level], tiles: Sequence) -> list[Level]:
    """``levels`` with the computed ``tiles`` (``lazy_levels``'s) as their fragments; a level with none is left out."""
    for found in tiles:
        if found is not None:
            levels[found[0]].fragments.append(found[1])
    return [level for level in levels if level.fragments]


# An instance whose finest surface has at most this many vertices is stored in its row whole; a bigger one keeps a coarser level.
SMALL_STORED_VERTICES = 6_000


def _meshes_of(pieces: list, tolerance: float) -> dict[int, tuple[np.ndarray, np.ndarray]]:
    """Every label's mesh (vertices, faces) in the tiles ``pieces`` (vertices, faces, ids), joined along the borders of the tiles."""
    parts: dict[int, list] = {}
    for xyz, faces, ids in pieces:
        owner = ids[faces[:, 0]]
        order = np.argsort(owner, kind="stable")
        owner, faces = owner[order], faces[order]
        starts = np.flatnonzero(np.r_[True, owner[1:] != owner[:-1]])
        for begin, end, label in zip(starts, [*starts[1:], len(owner)], owner[starts], strict=True):
            used, local = np.unique(faces[begin:end], return_inverse=True)
            parts.setdefault(int(label), []).append((xyz[used], local.reshape(-1, 3)))
    out = {}
    for label, found in parts.items():
        first = np.cumsum([0] + [len(x) for x, _ in found])[:-1]
        xyz, faces = np.concatenate([x for x, _ in found]), np.concatenate([f + a for (_, f), a in zip(found, first, strict=True)])
        xyz, faces, _ = welded(xyz, faces, np.zeros(len(xyz), np.uint32), tolerance)
        out[label] = (xyz, faces)
    return out


def stored_surfaces(levels: list[Level], count: int, limit: int = 0, areas: Sequence[float | None] | None = None
                    ) -> list[tuple[np.ndarray, np.ndarray]]:
    """For each of ``count`` labels, the mesh the geometry file keeps, a part of one level's tiles.

    With ``areas`` (what each label's surface measures, in the units of the mesh squared) a label of at most ``SMALL_STORED_VERTICES`` keeps its
    finest surface, a bigger one the coarsest level where it keeps at least ``MIN_COARSE_AREA`` of that, else its finest. Without, it is the
    finest level with at most ``limit`` vertices, else the coarsest (0 asks for the coarsest), and a label that has nothing there is taken from
    the next coarser level that has it, else the next finer."""
    from organella.geometry.levels import MIN_COARSE_AREA, area
    from organella.geometry.tileset import read_glb_with_ids
    meshes = [None] * len(levels)

    def at(level: int) -> dict[int, tuple[np.ndarray, np.ndarray]]:
        if meshes[level] is None:
            meshes[level] = _meshes_of([read_glb_with_ids(f.tile) for f in levels[level].fragments], WELD_VOXELS * levels[level].error_phys)     # type: ignore[call-overload]
        return meshes[level]     # type: ignore[return-value]

    found: dict[int, tuple[np.ndarray, np.ndarray]] = {}
    if areas is None:
        start = next((i for i, level in enumerate(levels) if limit and sum(f.vertices for f in level.fragments) <= limit), len(levels) - 1)
        for level in [*range(start, len(levels)), *reversed(range(start))]:
            for i, mesh in at(level).items():
                if i < count:
                    found.setdefault(i, mesh)
    else:
        for i in range(count):
            finest = at(0).get(i)
            if finest is not None and len(finest[0]) <= SMALL_STORED_VERTICES:
                found[i] = finest
                continue
            wanted = areas[i]
            for level in reversed(range(len(levels))):
                piece = at(level).get(i)
                if piece is not None and (finest is None or not wanted or not wanted > 0 or area(*piece) >= MIN_COARSE_AREA * wanted):
                    found[i] = piece
                    break
    return [found.get(i, (np.zeros((0, 3), np.float32), np.zeros((0, 3), np.int64))) for i in range(count)]
