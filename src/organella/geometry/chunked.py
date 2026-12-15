"""The surface of a big mask drawn chunk by chunk, as the fragments of a tileset: no mesh, and no box of voxels, is ever held whole.

The mask is cut in chunks of ``FRAGMENT_EDGE`` voxels. A chunk is read with a halo, its signed distance field is smoothed, and marching
cubes runs on the cells whose lower corner is in the chunk: the cells of two chunks never overlap and the field they read is the same
numbers, so the fragments join where a whole-box mesh of the same field would. A fragment is the tile of its chunk.

The levels of detail are a pyramid of the mask: a level has half the voxels of the one below along each axis (a voxel is set if any of
its eight is), and is meshed the same way, so a chunk of any level covers the cell of its parent. The grids are the nested ones of
``levels.py`` (a cell is twice as wide at each level), and the level's error is the edge of its voxel.
"""
from __future__ import annotations

import math
from typing import Sequence

import dask
import dask.array as da
import edt
import numpy as np
from dask.array.overlap import overlap
from dask.delayed import Delayed
from scipy.ndimage import gaussian_filter
from skimage.measure import marching_cubes

from organella.arrays.chunks import over_chunks
from organella.geometry.levels import Fragment, Level
from organella.geometry.tileset import glb

# Voxels along each axis of a chunk, and so of a fragment's cell, at every level.
FRAGMENT_EDGE = 128
# Background voxels added round the mask so that a surface at its border is closed by cells of the padded array.
BORDER = 2
# The mask is meshed at every level until a level has no more voxels than a chunk, or at most this many levels.
MAX_LEVELS = 10
# A field smoothed with a kernel of this many sigmas on either side.
KERNEL_SIGMAS = 3.0


def halo_for(sigma_voxels: float) -> int:
    """Voxels read round a chunk: the field is wanted a kernel and a cell past the chunk, and each value of it an exact distance, which
    near a surface is from voxels within as far again."""
    return 2 * (int(math.ceil(KERNEL_SIGMAS * max(sigma_voxels, 0.0))) + 2)


def _field(window: np.ndarray, spacing: Sequence[float], sigma_voxels: float) -> np.ndarray:
    """Inside minus outside distance (in the units of ``spacing``) of the mask in ``window``, smoothed by ``sigma_voxels`` of the finest axis."""
    inside = edt.edt(np.ascontiguousarray(window), anisotropy=tuple(float(v) for v in spacing), black_border=False)
    values = inside - edt.edt(np.ascontiguousarray(~window), anisotropy=tuple(float(v) for v in spacing), black_border=False)
    if sigma_voxels > 0:
        finest = min(spacing)
        values = gaussian_filter(values, sigma=tuple(sigma_voxels * finest / s for s in spacing))
    return values


def mesh_chunk(window: np.ndarray, spacing: Sequence[float], sigma_voxels: float, halo: int, edge: int) -> tuple[np.ndarray, np.ndarray] | None:
    """The surface of the chunk at the centre of ``window``, which has ``halo`` voxels round a core of ``edge`` along each axis.

    Vertices are in samples of the core's first voxel, array order (z, y, x); faces index them. Only the cells whose lower corner is in
    the core are meshed. ``None`` where the chunk has no surface."""
    binary = window.astype(bool)
    if not binary.any() or binary.all():
        return None
    values = _field(binary, spacing, sigma_voxels)
    core = tuple(slice(halo, halo + edge + 1) for _ in range(values.ndim))
    try:
        vertices, faces, _, _ = marching_cubes(values[core], level=0.0)
    except (ValueError, RuntimeError):      # no value of the field is on either side of 0 here
        return None
    return vertices, faces


def _fragment_of(origin: np.ndarray, window: np.ndarray, spacing: tuple[float, ...], sigma_voxels: float, halo: int, edge: int,
                 stride: int, shift: tuple[float, ...], first: tuple[float, ...]) -> Fragment | None:
    """The tile of one chunk of a level: ``origin`` is where the read starts in the padded, overlapped array, ``stride`` how many voxels
    of the mask one of this level is, ``shift`` the voxel of the mask that is the padded array's first, ``first`` the position (µm, x, y, z)
    of the level's first sample."""
    made = mesh_chunk(window, spacing, sigma_voxels, halo, edge)
    if made is None:
        return None
    vertices, faces = made
    block = origin // (edge + 2 * halo)
    # Array order (z, y, x) to (x, y, z), in µm: sample j of a level is at first + j * stride * spacing.
    samples = vertices[:, ::-1] + (block[::-1] * edge)
    xyz = (np.array(first) + samples * stride * np.array(spacing[::-1])).astype(np.float32)
    return Fragment(tuple(int(v) for v in block[::-1]), glb(xyz, faces, np.zeros(len(xyz), dtype=np.uint32)), len(xyz), len(faces))


def levels_needed(shape: Sequence[int], edge: int | None = None) -> int:
    """How many levels a mask of ``shape`` voxels has: until one fits in a chunk."""
    edge = edge or FRAGMENT_EDGE
    return min(MAX_LEVELS, 1 + max(0, math.ceil(math.log2(max(max(shape) + 2 * BORDER, 1) / edge))))


def pyramid(mask: da.Array, edge: int | None = None) -> list[da.Array]:
    """The mask padded with ``BORDER`` voxels of background and up to a whole number of chunks of the coarsest level, and each coarser level of
    it, as boolean arrays in chunks of ``edge``. The first is level 0."""
    edge = edge or FRAGMENT_EDGE
    count = levels_needed(mask.shape, edge)
    whole = edge * 2 ** (count - 1)
    padded = da.pad(mask > 0, [(BORDER, -(mask.shape[axis] + BORDER) % whole) for axis in range(mask.ndim)], mode="constant", constant_values=False)
    out = [padded.rechunk(edge)]
    for _ in range(count - 1):
        out.append(da.coarsen(np.max, out[-1], {axis: 2 for axis in range(mask.ndim)}).rechunk(edge))
    return out


def lazy_levels(mask: da.Array, origin_voxels: Sequence[int] | np.ndarray, spacing: Sequence[float], sigma_voxels: float,
                edge: int | None = None) -> list[tuple[Level, list[Delayed]]]:
    """For each level of the mask, finest first: the level without its fragments, and a lazy fragment (or ``None``) for every chunk of it.

    ``origin_voxels`` is where the mask's first voxel is in its volume (z, y, x), ``spacing`` the voxel's edge in µm (z, y, x)."""
    edge = edge or FRAGMENT_EDGE
    halo = halo_for(sigma_voxels)
    out = []
    for l, array in enumerate(pyramid(mask, edge)):
        stride = 2 ** l
        # Sample j of this level is the middle of voxels stride*j .. stride*j+stride-1 of the padded array.
        shift = tuple(float(o) - BORDER for o in origin_voxels)
        first = tuple((shift[axis] + (stride - 1) / 2) * spacing[axis] for axis in range(array.ndim))[::-1]
        padded = overlap(array, depth=halo, boundary=0)
        fragments = [piece for _, piece in over_chunks(_fragment_of, [padded], tuple(spacing), sigma_voxels, halo, edge, stride, shift, first)]
        side = edge * stride
        level = Level(error_phys=float(max(spacing)) * stride, origin=first, cell_edge=tuple(side * s for s in spacing[::-1]))
        out.append((level, fragments))
    return out


def compute_levels(mask: da.Array, origin_voxels: Sequence[int] | np.ndarray, spacing: Sequence[float], sigma_voxels: float,
                   edge: int | None = None) -> list[Level]:
    """The levels of ``mask`` as tilesets take them, finest first, with every fragment computed."""
    pending = lazy_levels(mask, origin_voxels, spacing, sigma_voxels, edge)
    done = dask.compute(*[fragments for _, fragments in pending])
    levels = []
    for (level, _), fragments in zip(pending, done, strict=True):
        level.fragments = [f for f in fragments if f is not None]
        if level.fragments:
            levels.append(level)
    return levels


def stored_surface(levels: list[Level], limit: int) -> tuple[np.ndarray, np.ndarray]:
    """The surface the geometry file keeps for the mask: the finest level with at most ``limit`` vertices, else the coarsest, as vertices and faces."""
    from organella.geometry.tileset import read_glb      # tile reading is only needed here
    chosen = next((level for level in levels if sum(f.vertices for f in level.fragments) <= limit), levels[-1])
    parts = [read_glb(f.tile) for f in chosen.fragments]
    starts = np.cumsum([0] + [len(x) for x, _ in parts])[:-1]
    return np.concatenate([x for x, _ in parts]), np.concatenate([f + start for (_, f), start in zip(parts, starts, strict=True)])


def sphere_of(level: Level) -> dict:
    """Centre and radius (µm) of the sphere round the cells of ``level``'s fragments."""
    cells = np.array([f.cell for f in level.fragments])
    low = np.array(level.origin) + cells.min(axis=0) * np.array(level.cell_edge)
    high = np.array(level.origin) + (cells.max(axis=0) + 1) * np.array(level.cell_edge)
    return {"centre": ((low + high) / 2).tolist(), "radius": float(np.linalg.norm(high - low) / 2)}


# ---- labelled instances ----

def mesh_chunk_labels(window: np.ndarray, spacing: Sequence[float], sigmas: dict[int, float], halo: int, edge: int
                      ) -> list[tuple[int, np.ndarray, np.ndarray]]:
    """The surface of every label of ``sigmas`` that has voxels in the core of ``window`` (the core is ``edge`` voxels round which the read has
    ``halo``): ``(label, vertices, faces)`` as in ``mesh_chunk``, the vertices in samples of the core's first voxel.

    A label is meshed from its own field, in its own box: the voxels of the label in the core, widened by the halo. Another label is background."""
    core = tuple(slice(halo, halo + edge) for _ in range(window.ndim))
    inside = window[core]
    wanted = np.array(sorted(sigmas))
    present = np.unique(inside[np.isin(inside, wanted)])
    out = []
    for label in present:
        where = np.argwhere(inside == label)
        low = where.min(axis=0)       # the core starts at ``halo`` in the read, so this is the label's box widened by the halo
        high = np.minimum(where.max(axis=0) + halo + halo + 1, window.shape)
        box = tuple(slice(int(a), int(b)) for a, b in zip(low, high, strict=True))
        binary = window[box] == label
        if binary.all():
            continue
        values = _field(binary, spacing, sigmas[int(label)])
        # The cells whose lower corner is in the core, and that the box holds: their samples are the core's plus one.
        cells = tuple(slice(max(halo - int(a), 0), min(halo + edge + 1 - int(a), values.shape[axis])) for axis, a in enumerate(low))
        try:
            vertices, faces, _, _ = marching_cubes(values[cells], level=0.0)
        except (ValueError, RuntimeError):
            continue
        # Back to samples of the core's first voxel.
        out.append((int(label), vertices + np.array([c.start for c in cells]) + low - halo, faces))
    return out


def _label_fragment_of(origin: np.ndarray, window: np.ndarray, spacing: tuple[float, ...], sigmas: dict[int, float], position: dict[int, int],
                       halo: int, edge: int, stride: int, first: tuple[float, ...]) -> Fragment | None:
    """The tile of one chunk of a level for every label in it: one glb, each vertex carrying its label's position in ``position``."""
    made = mesh_chunk_labels(window, spacing, sigmas, halo, edge)
    if not made:
        return None
    block = origin // (edge + 2 * halo)
    xyz, faces, ids, offset = [], [], [], 0
    for label, vertices, triangles in made:
        samples = vertices[:, ::-1] + (block[::-1] * edge)
        xyz.append((np.array(first) + samples * stride * np.array(spacing[::-1])).astype(np.float32))
        faces.append(triangles + offset)
        ids.append(np.full(len(vertices), position[label], dtype=np.uint32))
        offset += len(vertices)
    all_xyz = np.concatenate(xyz)
    return Fragment(tuple(int(v) for v in block[::-1]), glb(all_xyz, np.concatenate(faces), np.concatenate(ids)), len(all_xyz), sum(len(f) for f in faces))


def label_pyramid(data: da.Array, labels: Sequence[int], edge: int | None = None) -> list[da.Array]:
    """The labels in ``labels`` of ``data`` (every other voxel background), padded like ``pyramid``, and each coarser level: a voxel takes the
    largest label among its eight."""
    edge = edge or FRAGMENT_EDGE
    count = levels_needed(data.shape, edge)
    whole = edge * 2 ** (count - 1)
    wanted = np.asarray(sorted(labels))
    kept = da.map_blocks(lambda block: np.where(np.isin(block, wanted), block, 0).astype(block.dtype), data, dtype=data.dtype)
    padded = da.pad(kept, [(BORDER, -(data.shape[axis] + BORDER) % whole) for axis in range(data.ndim)], mode="constant", constant_values=0)
    out = [padded.rechunk(edge)]
    for _ in range(count - 1):
        out.append(da.coarsen(np.max, out[-1], {axis: 2 for axis in range(data.ndim)}).rechunk(edge))
    return out


def lazy_label_levels(data: da.Array, labels: Sequence[int], sigmas: Sequence[float], origin_voxels: Sequence[int] | np.ndarray,
                      spacing: Sequence[float], edge: int | None = None) -> list[tuple[Level, list[Delayed]]]:
    """``lazy_levels`` for the labels ``labels`` of one volume: a lazy fragment per chunk of each level, holding every label in that chunk.
    A vertex's id is its label's position in ``labels``. ``sigmas`` is the smoothing of each label, in voxels."""
    edge = edge or FRAGMENT_EDGE
    by_label = {int(label): float(sigma) for label, sigma in zip(labels, sigmas, strict=True)}
    position = {int(label): i for i, label in enumerate(labels)}
    halo = halo_for(max(by_label.values()))
    out = []
    for l, array in enumerate(label_pyramid(data, list(by_label), edge)):
        stride = 2 ** l
        shift = tuple(float(o) - BORDER for o in origin_voxels)
        first = tuple((shift[axis] + (stride - 1) / 2) * spacing[axis] for axis in range(array.ndim))[::-1]
        padded = overlap(array, depth=halo, boundary=0)
        fragments = [piece for _, piece in over_chunks(_label_fragment_of, [padded], tuple(spacing), by_label, position, halo, edge, stride, first)]
        side = edge * stride
        out.append((Level(error_phys=float(max(spacing)) * stride, origin=first, cell_edge=tuple(side * s for s in spacing[::-1])), fragments))
    return out


def stored_surfaces(levels: list[Level], count: int) -> list[tuple[np.ndarray, np.ndarray]]:
    """For each of ``count`` labels, the mesh the geometry file keeps: its surface at the coarsest level that has any of it."""
    from organella.geometry.tileset import read_glb_with_ids
    found: dict[int, tuple[np.ndarray, np.ndarray]] = {}
    for level in reversed(levels):
        missing = [i for i in range(count) if i not in found]
        if not missing:
            break
        pieces = [read_glb_with_ids(f.tile) for f in level.fragments]
        for i in missing:
            parts = []
            for xyz, faces, ids in pieces:
                if (ids == i).any():
                    keep = ids[faces[:, 0]] == i
                    used, local = np.unique(faces[keep], return_inverse=True)
                    parts.append((xyz[used], local.reshape(-1, 3)))
            if parts:
                starts = np.cumsum([0] + [len(x) for x, _ in parts])[:-1]
                found[i] = (np.concatenate([x for x, _ in parts]), np.concatenate([f + a for (_, f), a in zip(parts, starts, strict=True)]))
    return [found.get(i, (np.zeros((0, 3), np.float32), np.zeros((0, 3), np.int64))) for i in range(count)]
