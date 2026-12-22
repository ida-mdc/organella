"""What every sample goes through before it is measured."""
from __future__ import annotations

import os
from dataclasses import replace

import dask
import dask.array as da
import numpy as np
from scipy import ndimage

from organella.plugins.metrics.sizes import counts_and_centroids
from organella.core.settings import Settings
from organella.core import Kind, Sample
from organella.core.sample import Cells


# What transforming one whole object costs per voxel: the target, the signed map, the float32 field and the copies made of it.
WHOLE_OBJECT_BYTES_PER_VOXEL = 20


def prepared(sample: Sample, settings: Settings) -> Sample:
    if settings.reach is None:
        _require_whole_object_fits(sample)
    # Without a reach a distance is looked for everywhere, so the volume is one chunk (``Distances`` says when that does not fit).
    sample = _on_one_chunk_grid(sample, settings.chunk_edge if settings.reach is not None else None)
    sample = _clipped_to_region(sample)
    return _with_cells(_without_specks(sample, settings.min_voxels, settings.min_volume))


def _with_cells(sample: Sample) -> Sample:
    """The sample with its objects found: the values of its object mask, or the whole volume as one."""
    like = sample._any.data
    if sample.object_mask is None:
        whole = tuple(slice(0, n) for n in like.shape)
        return replace(sample, cells=Cells(da.ones(like.shape, np.uint8, chunks=like.chunks), (1,), {1: ""}, {1: (0.0,) * like.ndim}, {1: whole}))
    data = sample.structures[sample.object_mask].data
    cells = data if np.issubdtype(data.dtype, np.integer) and data.dtype != bool else data.astype(np.uint32)
    # The objects are the mask's values, found chunk by chunk; one reaches the volume's edge along an axis where it is on either face
    # across that axis, and the voxels it has there, times the area of one voxel's face across that axis, are how much of it the edge cuts.
    faces = [da.unique(cells[(slice(None),) * axis + (end,)], return_counts=True) for axis in range(cells.ndim) for end in (0, -1)]
    blocks = cells.to_delayed()
    starts = [np.concatenate([[0], np.cumsum(c)]) for c in cells.chunks]
    per_block = [dask.delayed(_extents)(blocks[index], tuple(int(s[i]) for s, i in zip(starts, index, strict=True))) for index in np.ndindex(blocks.shape)]
    found, *on_faces = dask.compute(per_block, *faces)
    # Each object's box: the voxels from its lowest to its highest along every axis, over every block it is in.
    boxes: dict[int, tuple[slice, ...]] = {}
    for extents in found:
        for value, (low, high) in extents.items():
            was = boxes.get(value)
            boxes[value] = tuple(slice(lo, hi) for lo, hi in zip(low, high, strict=True)) if was is None else \
                tuple(slice(min(lo, w.start), max(hi, w.stop)) for lo, hi, w in zip(low, high, was, strict=True))
    ids = tuple(sorted(boxes))
    if not ids:
        raise ValueError(f"{sample.id}: the object mask '{sample.object_mask}' is empty")
    axes = sample.voxel_size.axes
    on_face = [dict(zip(values.tolist(), counts.tolist(), strict=True)) for values, counts in on_faces]
    # A sample cut out of a larger volume reaches that volume's edge only on the faces it shares with it.
    if sample.within is not None:
        on_face = [counts if shared else {} for counts, shared in zip(on_face, sample.within.faces, strict=True)]
    face = [float(np.prod([e for j, e in enumerate(sample.voxel_size.size) if j != i])) for i in range(cells.ndim)]
    edge_area = {cell: tuple((on_face[2 * i].get(cell, 0) + on_face[2 * i + 1].get(cell, 0)) * face[i] for i in range(cells.ndim)) for cell in ids}
    at_edge = {cell: "".join(a for a, area in zip(axes, edge_area[cell], strict=True) if area) for cell in ids}
    return replace(sample, cells=Cells(cells, ids, at_edge, edge_area, boxes))


def _extents(block: np.ndarray, origin: tuple[int, ...]) -> dict[int, tuple[tuple[int, ...], tuple[int, ...]]]:
    """Each non-zero value of a block and the box it fills there, from its first voxel to one past its last, in the volume."""
    values, dense = np.unique(block, return_inverse=True)
    found = ndimage.find_objects(dense.reshape(block.shape).astype(np.intp) + 1)
    return {int(v): (tuple(o + b.start for o, b in zip(origin, box, strict=True)), tuple(o + b.stop for o, b in zip(origin, box, strict=True)))
            for v, box in zip(values.tolist(), found, strict=True) if v and box is not None}


def _on_one_chunk_grid(sample: Sample, edge: int | None) -> Sample:
    """Lazy arrays only combine when their chunks line up. No edge is one chunk."""
    return replace(sample, structures={
        name: replace(s, data=s.data.rechunk(edge if edge is not None else s.data.shape)) for name, s in sample.structures.items()
    })


def _clipped_to_region(sample: Sample) -> Sample:
    """Measured structures stop at the object boundary; the mask itself is left as it is."""
    if sample.object_mask is None:
        return sample
    region = sample.region
    return replace(sample, structures={
        name: s if name == sample.object_mask else replace(s, data=da.where(region, s.data, 0))
        for name, s in sample.structures.items()
    })


def _without_specks(sample: Sample, minimum: int, minimum_volume: float = 0.0) -> Sample:
    """Labels of fewer than ``minimum`` voxels, or of less than ``minimum_volume`` in the report's unit, counted after clipping, become
    background. Costs one more pass over each label structure."""
    if minimum <= 1 and minimum_volume <= 0:
        return sample
    voxel_volume = sample.voxel_size.volume
    structures = {}
    for name, s in sample.structures.items():
        if s.kind is not Kind.LABEL:
            structures[name] = s
            continue
        found = dask.compute(counts_and_centroids(s.data))[0]
        small = found.filter((found["count"] < minimum) | (found["count"] * voxel_volume < minimum_volume))["id"].to_numpy()
        structures[name] = replace(s, data=s.data.map_blocks(_zeroed, small, dtype=s.data.dtype)) if small.size else s  # type: ignore[arg-type]
    return replace(sample, structures=structures)


def _zeroed(chunk: np.ndarray, ids: np.ndarray) -> np.ndarray:
    return np.where(np.isin(chunk, ids), 0, chunk).astype(chunk.dtype)


def _require_whole_object_fits(sample: Sample) -> None:
    """Without a reach the object is one chunk, and a distance is transformed over all of it: a field, the target, and the transform's working copies."""
    need = int(np.prod(sample.shape)) * WHOLE_OBJECT_BYTES_PER_VOXEL
    have = _physical_memory()
    if have and need > have * 0.6:
        raise ValueError(
            f"{sample.id}: the whole object ({need / 2**30:.0f} GB to transform at once) does not fit this machine's memory "
            f"({have / 2**30:.0f} GB): give --reach, the farthest distance you need, to read it in blocks"
        )


def _physical_memory() -> int | None:
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        return None   # Windows has no sysconf: no check
