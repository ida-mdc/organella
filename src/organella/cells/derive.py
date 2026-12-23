"""Cut the cells of one volume apart, from the membrane around them.

The membrane is a thin surface and the extracellular space is another class; neither is the cell, and a surface cut by the volume's edge cannot be filled.

1. Membrane (thickened by ``wall_voxels``) and extracellular space are walls. The volume's edge is not an exit.
2. Free space is flooded from each nucleus. What a nucleus reaches without crossing a wall is its cell.
3. Touching cells are cut at their necks by a watershed on the distance transform, grown from each nucleus.
4. Optionally, nothing further than ``max_membrane_um`` from a membrane is kept. Off by default.

A derived cell is marked as derived in its manifest.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

import edt
import numpy as np
from scipy import ndimage as ndi
from skimage.segmentation import watershed


def _dilated(mask: np.ndarray, structure: np.ndarray, voxels: int) -> np.ndarray:
    """``mask`` grown by ``voxels``. scipy reads 0 iterations as "until nothing changes", which fills the volume; here 0 is no growth."""
    return ndi.binary_dilation(mask, structure=structure, iterations=voxels) if voxels > 0 else mask

def derive_cell_labels(membrane: np.ndarray, outside: np.ndarray | None, seed: np.ndarray, voxel_edge: Sequence[float], *,
                       min_seed_um3: float = 40.0, wall_voxels: int = 3, max_membrane_um: float | None = None) -> np.ndarray:
    """One id per cell, 0 elsewhere, from the cell with the largest nucleus down.

    A nucleus smaller than ``min_seed_um3`` is not a cell of its own.
    """
    membrane = membrane > 0
    outside_mask = (outside > 0) if outside is not None else np.zeros_like(membrane)
    voxel_volume = float(np.prod(voxel_edge))
    anisotropy = tuple(float(v) for v in voxel_edge)

    seed_labels, _ = ndi.label(seed > 0)
    sizes = np.bincount(seed_labels.ravel())
    sizes[0] = 0
    wanted = [i for i in np.argsort(sizes)[::-1] if sizes[i] * voxel_volume >= min_seed_um3]
    if not wanted:
        return np.zeros(membrane.shape, np.uint16)

    structure = ndi.generate_binary_structure(membrane.ndim, membrane.ndim)
    walls = _dilated(membrane, structure, wall_voxels) | outside_mask
    free_labels, _ = ndi.label(~walls)
    reached = np.isin(free_labels, np.unique(free_labels[np.isin(seed_labels, wanted) & (free_labels > 0)]))
    cell = _dilated(reached, structure, wall_voxels) & ~outside_mask   # the band the walls took off
    cell |= membrane & ndi.binary_dilation(cell, structure=structure)   # the membrane is the cell's own surface
    del walls, free_labels, reached

    if max_membrane_um is not None and membrane.any():
        cell &= edt.edt(~membrane, anisotropy=anisotropy, black_border=False) <= max_membrane_um

    markers = np.zeros(membrane.shape, np.int32)
    for number, i in enumerate(wanted, 1):
        markers[(seed_labels == i) & cell] = number
    depth = edt.edt(cell, anisotropy=anisotropy, black_border=False)
    return watershed(-depth, markers, mask=cell).astype(np.uint16)


@dataclass
class Cell:
    """One cell cut from a volume, at the scale the report will be measured at."""

    number: int
    window: tuple[slice, ...]     # in working-scale voxels, array order
    coarse: np.ndarray            # bool, the cell's box of the coarse labels; for every cell in one file, their labels
    picks: tuple[np.ndarray, ...]  # per axis, the coarse voxel each working voxel of the window takes
    touches_edge: str = ""        # axes (z, y, x) whose volume face it reaches
    volume_um3: float = 0.0

    @property
    def mask(self) -> np.ndarray:
        """The mask at the working scale, in the window's shape. As large as the window: for small volumes and tests."""
        return self.coarse[np.ix_(*self.picks)]


def cells_at_scale(labels: np.ndarray, coarse_voxel: Sequence[float], work_voxel: Sequence[float], work_shape: Sequence[int], *,
                   drop_edge: bool = False) -> list[Cell]:
    """Each cell's window and mask at the working scale.

    A working voxel takes the value of the coarse voxel that contains its centre. The scale ratio need not be whole.
    A boundary moves by at most one coarse voxel.
    """
    ratio = np.array(work_voxel, float) / np.array(coarse_voxel, float)       # coarse voxels per fine one
    cells: list[Cell] = []
    # Each label is looked for only in its own bounding box, so a large volume with many labels is read once per label box, not whole.
    for number, box in enumerate(ndi.find_objects(labels), start=1):
        if box is None:
            continue
        found_box = labels[box] == number       # find_objects gives the tight box, so it is the cell's own
        low = np.array([b.start for b in box])
        high = np.array([b.stop for b in box])
        edge = "".join(a for a, lo, hi, n in zip("zyx", low, high, labels.shape, strict=True) if lo == 0 or hi == n)
        if drop_edge and edge:
            continue
        window, picks = [], []
        for axis in range(labels.ndim):
            start = int(round(low[axis] / ratio[axis]))
            stop = min(int(round(high[axis] / ratio[axis])), int(work_shape[axis]))
            window.append(slice(start, stop))
            at = np.floor((np.arange(start, stop) + 0.5) * ratio[axis]).astype(int)
            picks.append(np.clip(at, low[axis], high[axis] - 1) - low[axis])
        coarse = found_box
        # Working voxels per coarse voxel, for the volume.
        weights = [np.bincount(pick, minlength=n) for pick, n in zip(picks, coarse.shape, strict=True)]
        # A plane at a time, so a large cell is never copied whole as floats.
        planes = coarse if coarse.ndim == 3 else coarse[None]
        first = weights[0] if coarse.ndim == 3 else np.ones(1)
        voxels = float(sum(w * (weights[-2] @ plane.astype(np.float64) @ weights[-1]) for w, plane in zip(first, planes, strict=True)))
        cells.append(Cell(number, tuple(window), coarse, tuple(picks), edge, voxels * float(np.prod(work_voxel))))
    return cells


def label_map_at_scale(labels: np.ndarray, cells: Sequence[Cell], coarse_voxel: Sequence[float], work_voxel: Sequence[float],
                       work_shape: Sequence[int]) -> Cell:
    """Every cell of ``cells`` in one label map over the whole volume at the working scale, as one ``Cell`` numbered 0."""
    ratio = np.array(work_voxel, float) / np.array(coarse_voxel, float)
    kept = np.where(np.isin(labels, [c.number for c in cells]), labels, 0).astype(np.uint16)
    picks = tuple(np.clip(np.floor((np.arange(n) + 0.5) * r).astype(int), 0, m - 1) for n, r, m in zip(work_shape, ratio, labels.shape, strict=True))
    return Cell(0, tuple(slice(0, int(n)) for n in work_shape), kept, picks, "", sum(c.volume_um3 for c in cells))
