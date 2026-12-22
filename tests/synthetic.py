"""Two small batches that look like cells, with known answers, and the check that a report measured from one is right.

    python tests/synthetic.py make 3d batch        # four objects: batch/control/object_{a,b}, batch/treated/object_{c,d}
    python tests/synthetic.py make 2d batch2d 6    # six to a group: control/object_{a..f}, treated/object_{g..l}
    python tests/synthetic.py check 3d report.parquet
    python tests/synthetic.py fields 3d batch      # files of three to seven cells to a group: batch/{control,treated}/field_{1,2,3}, pm a label map
    python tests/synthetic.py fields 3d batch 5    # five files to a group


Each object is a cell with a ragged outline (``pm``, the object mask), an irregular nucleus, a Golgi crescent,
curved mitochondria and granules. The treated group has more, fatter mitochondria and fewer granules. Each cell leans along an axis of
its own in the plane: its nucleus sits off the centre away from it and its Golgi faces it. A control cell's axis points anywhere; a treated
cell's points along x, give or take, and its granules crowd towards that side. Everything is seeded.

``check`` rebuilds the arrays and takes volumes, centroids, distances and contacts from numpy and scipy by brute force,
and holds every drawn surface to the test in ``organella.geometry.fit``.
The pytest suite and the install job of CI run it; the Pages workflow publishes the reports.

Needs organella installed (it brings numpy, scipy and tifffile).
"""
from __future__ import annotations

import json
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import SimpleITK as sitk
import tifffile
from scipy import ndimage
from scipy.spatial import cKDTree
import polars as pl

from organella.geometry.fit import surface_fits
from organella.geometry.payloads import decode_quantised, payload_counts
from organella.plugins.metrics.skeletons import SOAM_STEP_VOXELS, SOAM_TIP_RADII, turning

OBJECTS = {"control": ("object_a", "object_b"), "treated": ("object_c", "object_d")}
# Object names: a to z, then aa, ab and on, so a group can hold more than 26.
LETTERS = [*"abcdefghijklmnopqrstuvwxyz"] + [a + b for a in "abcdefghijklmnopqrstuvwxyz" for b in "abcdefghijklmnopqrstuvwxyz"]
# Files that hold a patch of tissue: several cells that touch, the ones at the volume's edge cut by it.
FIELDS = ("field_1", "field_2", "field_3")
MIN_CELL_VOXELS = {3: 15000, 2: 1500}
REACH_UM = 1.0
# Each cell's axis: in the control group any direction, in the treated group along x within this spread (degrees). A treated cell's
# granules are placed with a weight that grows towards its axis, exp(LEAN * cos) of the angle from the cell's centre.
AXIS_SPREAD_DEG, LEAN = 25.0, 2.0
CONTACT_MAX_UM = 0.5

# Voxel size, shape and (per group) how many mitochondria and granules a cell has and how fat a mitochondrion is, in voxels.
SPEC = {
    3: dict(voxel=(0.1, 0.08, 0.08), shape=(40, 128, 128), cell=(15, 54, 46), nucleus=(8, 21, 19), nucleus_at=(0, -4, 20),
            counts={"control": (22, 70, 3.0), "treated": (32, 45, 3.6)},
            field=dict(shape=(40, 192, 224), cells=(4, 7), semi=(13, 46, 44))),
    2: dict(voxel=(0.05, 0.05), shape=(192, 192), cell=(78, 68), nucleus=(30, 26), nucleus_at=(-6, 28),
            counts={"control": (24, 60, 4.5), "treated": (34, 38, 5.5)},
            field=dict(shape=(176, 256), cells=(4, 7), semi=(40, 44))),
}


def _smooth_noise(rng: np.random.Generator, shape, sigma: float) -> np.ndarray:
    field = ndimage.gaussian_filter(rng.normal(size=shape), sigma)
    return field / np.abs(field).max()


def _radius(grid, centre, semi_axes) -> np.ndarray:
    """Distance from ``centre`` in units of the semi-axes: 1 on the ellipsoid."""
    return np.sqrt(sum(((g - c) / a) ** 2 for g, c, a in zip(grid, centre, semi_axes)))


def _paint_capsules(labels: np.ndarray, region: np.ndarray, rng, count: int, length: tuple[int, int], radius: float,
                    bend: float, flat: float, weight: np.ndarray | None = None) -> dict[int, tuple[np.ndarray, float, int]]:
    """``count`` rods with round ends, straight or bent, each label painted only where nothing is yet, inside ``region``; a rod starts at a
    voxel of ``region`` drawn in proportion to ``weight`` there (evenly without). Returns each label's centreline, the corners of its path
    in voxels, its radius in voxels, and how many voxels the rod has before the cell and the rods already there take theirs: what it was
    made around."""
    ndim, placed, lines, tries = labels.ndim, 0, {}, 0
    inside = np.argwhere(region)
    odds = np.cumsum(weight[region] if weight is not None else np.ones(len(inside)))
    while placed < count and tries < 100 * count:        # a small cell, cut by the volume's edge, may have no room for all of them
        tries += 1
        start = inside[min(int(np.searchsorted(odds, rng.random() * odds[-1])), len(inside) - 1)].astype(float)
        direction = rng.normal(size=ndim)
        direction[0] *= flat if ndim == 3 else 1.0       # in a section, rods lie mostly in the plane
        direction /= np.linalg.norm(direction)
        points, step = [start], rng.integers(*length) / 2
        for _ in range(2):
            points.append(points[-1] + direction * step)
            turned = direction + rng.normal(size=ndim) * bend
            direction = turned / np.linalg.norm(turned)
        r = radius * rng.uniform(0.8, 1.25)
        low = np.maximum(np.floor(np.min(points, axis=0) - r - 1), 0).astype(int)
        high = np.minimum(np.ceil(np.max(points, axis=0) + r + 2), labels.shape).astype(int)
        box = tuple(slice(a, b) for a, b in zip(low, high))
        grid = np.indices(tuple(b - a for a, b in zip(low, high))).astype(float) + low.reshape((-1,) + (1,) * ndim)
        nearest = np.full(grid.shape[1:], np.inf)
        for a, b in zip(points[:-1], points[1:]):
            along = b - a
            t = np.clip(sum((g - p) * d for g, p, d in zip(grid, a, along)) / max(float(along @ along), 1e-9), 0, 1)
            nearest = np.minimum(nearest, np.sqrt(sum((g - (p + t * d)) ** 2 for g, p, d in zip(grid, a, along))))
        shape = (nearest <= r) & region[box] & (labels[box] == 0)
        # Where the region's ragged edge or a rod already there cuts it, a rod keeps no part thinner than a voxel or two (an opening) and only
        # its largest piece: a segmentation gives an instance as one solid piece, not with spikes and specks.
        shape = ndimage.binary_opening(shape)
        pieces, count_pieces = ndimage.label(shape)
        if count_pieces > 1:
            shape = pieces == 1 + int(np.argmax(np.bincount(pieces.ravel())[1:]))
        if shape.sum() >= 12:
            placed += 1
            labels[box][shape] = placed
            lines[placed] = (np.array(points), r, int((nearest <= r).sum()))
    return lines


def names_of(per_group: int) -> dict[str, tuple[str, ...]]:
    """The objects of a batch of ``per_group`` to a group, lettered on from one group to the next."""
    return {group: tuple(f"object_{LETTERS[g * per_group + i]}" for i in range(per_group)) for g, group in enumerate(OBJECTS)}


def arrays_of(ndim: int, group: str, name: str) -> dict[str, np.ndarray]:
    """The five structures of one object, with everything clipped to the cell."""
    return _build(ndim, group, LETTERS.index(name.removeprefix("object_")))[0]


def _axis(ndim: int, group: str, rng) -> np.ndarray:
    """A cell's axis, a unit vector in the plane (z, y, x or y, x): anywhere in the control group, along x within ``AXIS_SPREAD_DEG`` in the
    treated one."""
    angle = rng.uniform(-np.pi, np.pi) if group == "control" else np.radians(rng.normal(0.0, AXIS_SPREAD_DEG))
    yx = np.array([np.sin(angle), np.cos(angle)])
    return np.concatenate([[0.0], yx]) if ndim == 3 else yx


@lru_cache(maxsize=None)
def _build(ndim: int, group: str, index: int) -> tuple[dict[str, np.ndarray], dict[int, tuple[np.ndarray, float, int]]]:
    """The arrays of the group's ``index``th cell, and the centreline of each mitochondrion that was painted around."""
    spec = SPEC[ndim]
    rng = np.random.default_rng(1000 * (ndim == 3) + 10 * list(OBJECTS).index(group) + index + 7)
    shape, centre = spec["shape"], np.array(spec["shape"]) / 2
    grid = np.indices(shape).astype(float)
    pm = (_radius(grid, centre, spec["cell"]) <= 1 + 0.16 * _smooth_noise(rng, shape, 7)).astype(np.uint8)
    arrays, centrelines = _inside(ndim, group, rng, grid, pm > 0, centre, np.ones(ndim))
    return {"pm": pm, **arrays}, centrelines


def _inside(ndim: int, group: str, rng, grid: np.ndarray, cell: np.ndarray, centre: np.ndarray, scale: np.ndarray):
    """A nucleus, a Golgi crescent, mitochondria and granules in the voxels of ``cell``, all of it ``scale`` times the size it has in a
    cell of ``SPEC``. Returns the arrays and the centreline of each mitochondrion."""
    spec = SPEC[ndim]
    shape = cell.shape
    axis = _axis(ndim, group, rng)
    nucleus_semi = np.array(spec["nucleus"]) * scale
    # the nucleus sits a little off the centre, on the side away from the axis, so the Golgi on its far side lies well towards the axis
    at = centre - axis * 0.4 * np.linalg.norm(np.array(spec["nucleus_at"]) * scale) * rng.uniform(0.7, 1.1)
    nucleus = ((_radius(grid, at, nucleus_semi) <= 1 + 0.13 * _smooth_noise(rng, shape, 5)) & cell).astype(np.uint8)
    # a crescent hugging the side of the nucleus that faces the axis: a shell of it, within a wedge of directions
    out = np.array([g - c for g, c in zip(grid, at)])[-2:]
    unit = out / (np.linalg.norm(out, axis=0) + 1e-9)
    around = _radius(grid, at, nucleus_semi)
    side = axis[-2:]
    golgi = ((around > 1.12) & (around < 1.5) & (unit[0] * side[0] + unit[1] * side[1] > 0.55) & cell).astype(np.uint8)
    if ndim == 3:
        golgi[np.abs(grid[0] - centre[0]) > 0.45 * spec["cell"][0] * scale[0]] = 0
    cytoplasm = cell & (nucleus == 0) & (golgi == 0)
    mitochondria, granules, fat = spec["counts"][group]
    share = float(np.prod(scale))          # a smaller cell holds fewer of them
    mito = np.zeros(shape, np.uint16)
    centrelines = _paint_capsules(mito, cytoplasm, rng, max(round(mitochondria * share), 4) + int(rng.integers(-2, 3)), (16, 44), fat,
                                  bend=0.55, flat=0.3)
    granule = np.zeros(shape, np.uint16)
    # a treated cell's granules crowd towards its axis
    away = np.array([g - c for g, c in zip(grid, centre)])
    cosine = sum(a * u for a, u in zip(away, axis)) / (np.linalg.norm(away, axis=0) + 1e-9)
    weight = np.exp(LEAN * cosine) if group == "treated" else None
    _paint_capsules(granule, cytoplasm & (mito == 0), rng, max(round(granules * share), 8) + int(rng.integers(-5, 6)), (2, 3),
                    2.6 if ndim == 3 else 3.6, bend=0.0, flat=1.0, weight=weight)
    return {"nucleus": nucleus, "golgi": golgi, "mito": mito, "granule": granule}, centrelines


LABELLED = ("mito", "granule")


@lru_cache(maxsize=None)
def _field(ndim: int, group: str, index: int) -> tuple[dict[str, np.ndarray], dict[int, tuple[np.ndarray, float, int]]]:
    """One file of tissue: cells of different sizes and in a different number in each file, that touch where they meet and are cut by the
    volume's edge where they reach it. They are smaller than the single cells of ``SPEC``, and hold fewer mitochondria and granules for
    it. ``pm`` is a label map, a cell one label; the mitochondria and granules are numbered on from cell to cell, so each is one label in
    the file. Returns the arrays and the centreline of each mitochondrion."""
    spec = SPEC[ndim]["field"]
    rng = np.random.default_rng(5000 + 1000 * (ndim == 3) + 10 * list(OBJECTS).index(group) + index)
    shape, grid, semi = spec["shape"], np.indices(spec["shape"]).astype(float), np.array(spec["semi"])
    # centres fall anywhere in the volume, a little past its edge too, but not closer to one another than the cells' own size
    cells, sizes = [], []
    for _ in range(int(rng.integers(spec["cells"][0], spec["cells"][1] + 1))):
        for _ in range(200):
            centre = np.array(shape) * rng.uniform(-0.03, 1.03, ndim)
            if ndim == 3:
                centre[0] = shape[0] / 2
            size = semi * rng.uniform(0.7, 1.15) * rng.uniform(0.92, 1.08, ndim)
            if all(np.linalg.norm((centre - c) / np.maximum(size, z)) > 1.05 for c, z in zip(cells, sizes)):
                cells.append(centre)
                sizes.append(size)
                break
    # a voxel belongs to the cell it is deepest in, as long as it is inside that one's ragged outline
    deep = np.stack([_radius(grid, c, a) / (1 + 0.14 * _smooth_noise(rng, shape, 6)) for c, a in zip(cells, sizes)])
    owner = deep.argmin(axis=0) + 1
    pm = np.where(deep.min(axis=0) <= 1, owner, 0)
    # a cell that is mostly covered by its neighbours is not one; the others are numbered on from 1
    kept = [i for i in range(len(cells)) if (pm == i + 1).sum() >= MIN_CELL_VOXELS[ndim]]
    pm = np.concatenate([[0], [kept.index(i) + 1 if i in kept else 0 for i in range(len(cells))]]).astype(np.uint16)[pm]
    cells, sizes = [cells[i] for i in kept], [sizes[i] for i in kept]
    out = {name: np.zeros(shape, np.uint16 if name in LABELLED or name == "pm" else np.uint8) for name in ("pm", "nucleus", "golgi", "mito", "granule")}
    out["pm"], lines = pm, {}
    reference = np.array(SPEC[ndim]["cell"], float)
    for label, (centre, size) in enumerate(zip(cells, sizes), start=1):
        inside, centrelines = _inside(ndim, group, rng, grid, pm == label, centre, size / reference)
        before = int(out["mito"].max())
        lines.update({key + before: value for key, value in centrelines.items()})
        for name, array in inside.items():
            if name in LABELLED:
                out[name][array > 0] = array[array > 0] + out[name].max()
            else:
                out[name] |= array
    return out, lines


def make_batch(root: Path, ndim: int, per_group: int = 2) -> None:
    spec = SPEC[ndim]
    for group, names in names_of(per_group).items():
        for name in names:
            folder = root / group / name
            folder.mkdir(parents=True, exist_ok=True)
            y_size, x_size = spec["voxel"][-2:]
            tifffile.imwrite(folder / "sample.tif", np.zeros(spec["shape"], np.uint8), imagej=True, resolution=(1 / x_size, 1 / y_size),
                             metadata={"unit": "micron", **({"spacing": spec["voxel"][0]} if ndim == 3 else {})})
            for structure, array in arrays_of(ndim, group, name).items():
                tifffile.imwrite(folder / f"sample_{structure}_{'label' if structure in LABELLED else 'mask'}.tif", array)


def make_fields(root: Path, ndim: int, per_group: int = len(FIELDS)) -> None:
    """``per_group`` files of tissue to a group, ``field_1`` on, as ``make_batch`` writes its objects."""
    spec = SPEC[ndim]
    for group in OBJECTS:
        for index, field in enumerate(f"field_{i + 1}" for i in range(per_group)):
            arrays = _field(ndim, group, index)[0]
            folder = root / group / field
            folder.mkdir(parents=True, exist_ok=True)
            y_size, x_size = spec["voxel"][-2:]
            tifffile.imwrite(folder / "sample.tif", np.zeros(arrays["pm"].shape, np.uint8), imagej=True, resolution=(1 / x_size, 1 / y_size),
                             metadata={"unit": "micron", **({"spacing": spec["voxel"][0]} if ndim == 3 else {})})
            for structure, array in arrays.items():
                tifffile.imwrite(folder / f"sample_{structure}_{'label' if structure in LABELLED or structure == 'pm' else 'mask'}.tif", array)


def _contacts(labels: np.ndarray, voxel: np.ndarray) -> dict[tuple[int, int], float]:
    """Gap of every pair of instances closer than the contact distance: a distance transform of each, in its own padded box."""
    pad = np.ceil(CONTACT_MAX_UM / voxel).astype(int) + 1
    found = {}
    for label, where in enumerate(ndimage.find_objects(labels), start=1):
        if where is None:
            continue
        box = tuple(slice(max(s.start - p, 0), s.stop + p) for s, p in zip(where, pad))
        window = labels[box]
        to_this = ndimage.distance_transform_edt(window != label, sampling=voxel)
        for other in np.unique(window[(window > 0) & (window != label)]):
            gap = float(to_this[window == other].min())
            if gap <= CONTACT_MAX_UM + 1e-4:
                key = (min(label, int(other)), max(label, int(other)))
                found[key] = min(found.get(key, np.inf), gap)
    return found


# ---------------------------------------------------------------------------------------------------------------------
# What the report's numbers are, worked out again from the arrays. Each follows docs/metrics.md and uses numpy, scipy or ITK
# directly; nothing here calls the package's metrics.
# ---------------------------------------------------------------------------------------------------------------------

HISTOGRAM_BINS, INSTANCE_BINS = 128, 20      # the defaults of --histogram-bins and the per-instance histogram
FINE_PER_BIN = 32                            # the baseline is read from bins this many times finer than it is stored in
PLANE_ANGLES, VOLUME_BINS = 360, 32          # the grid the object's outline is counted on


def _itk_boundary(binary: np.ndarray, voxel: np.ndarray) -> float:
    """ITK's Crofton estimate of the surface area (3D) or perimeter (2D) of one object, in a box padded with background."""
    where = ndimage.find_objects(binary.astype(np.uint8))[0]
    box = np.pad(binary[where], 1).astype(np.uint8)
    image = sitk.GetImageFromArray(box)
    image.SetSpacing(tuple(float(v) for v in reversed(voxel)))
    statistics = sitk.LabelShapeStatisticsImageFilter()
    statistics.SetComputePerimeter(True)
    statistics.Execute(image)
    return statistics.GetPerimeter(1)


def _roundness(boundary: float, count: int, voxel: np.ndarray) -> float:
    """Sphericity (3D) or circularity (2D): the surface of the ball, or the perimeter of the disc, of the same size."""
    size = count * float(np.prod(voxel))
    equal = np.pi ** (1 / 3) * (6 * size) ** (2 / 3) if len(voxel) == 3 else 2 * np.sqrt(np.pi * size)
    return equal / boundary


def _aspect_ratio(binary: np.ndarray, voxel: np.ndarray) -> float:
    """Longest over shortest principal axis: the square root of the ratio of the covariance's eigenvalues, the covariance of the
    voxel centres plus the variance a voxel has itself (edge squared over twelve)."""
    points = np.argwhere(binary) * voxel
    moments = np.cov(points.T, bias=True).reshape(len(voxel), len(voxel)) + np.diag(voxel ** 2 / 12)
    values = np.linalg.eigvalsh(moments)
    return float("nan") if values[0] <= values[-1] * 1e-9 else float(np.sqrt(values[-1] / values[0]))


def _polar(offset: np.ndarray) -> dict[str, float]:
    """Distance, unit vector and angles of a point seen from the centre, named as the report names them."""
    dist = float(np.linalg.norm(offset))
    unit = offset / dist if dist > 0 else np.full(len(offset), np.nan)
    if len(offset) == 2:
        return {"polar_dist": dist, "polar_ny": unit[0], "polar_nx": unit[1], "polar_angle_deg": float(np.degrees(np.arctan2(unit[0], unit[1])))}
    return {"polar_dist": dist, "polar_nz": unit[0], "polar_ny": unit[1], "polar_nx": unit[2],
            "polar_az_deg": float(np.degrees(np.arctan2(unit[1], unit[2]))), "polar_el_deg": float(np.degrees(np.arcsin(np.clip(unit[0], -1, 1))))}


def _direction_grid(offsets: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """How many of the offsets lie in each direction, and how far out the furthest does, on an equal-share grid of directions:
    360 angles in a plane; in a volume 32 bins of the z component of the direction (each an equal share of the sphere) by 32 azimuths."""
    dist = np.linalg.norm(offsets, axis=1)
    offsets, dist = offsets[dist > 0], dist[dist > 0]
    unit = offsets / dist[:, None]
    if offsets.shape[1] == 2:
        bins = np.minimum(((np.arctan2(unit[:, 0], unit[:, 1]) + np.pi) / (2 * np.pi) * PLANE_ANGLES).astype(int), PLANE_ANGLES - 1)
        shape = (PLANE_ANGLES,)
    else:
        z = np.minimum(((unit[:, 0] + 1) / 2 * VOLUME_BINS).astype(int), VOLUME_BINS - 1)
        azimuth = np.minimum(((np.arctan2(unit[:, 1], unit[:, 2]) + np.pi) / (2 * np.pi) * VOLUME_BINS).astype(int), VOLUME_BINS - 1)
        bins, shape = z * VOLUME_BINS + azimuth, (VOLUME_BINS, VOLUME_BINS)
    counts = np.bincount(bins, minlength=int(np.prod(shape)))
    reach = np.zeros(int(np.prod(shape)))
    np.maximum.at(reach, bins, dist)
    return counts.reshape(shape), reach.reshape(shape)


def _mask_grid(offsets: np.ndarray, reach: np.ndarray) -> np.ndarray:
    """Where a mask's voxels lie by direction and depth: the direction on half as fine a grid as `_direction_grid` in a volume (16 by 16)
    and a fifth as fine in a plane (72 angles), the depth as the distance over the object's reach in the voxel's own fine direction
    bin, in 16 steps from 0 to 1."""
    dist = np.linalg.norm(offsets, axis=1)
    offsets, dist = offsets[dist > 0], dist[dist > 0]
    unit = offsets / dist[:, None]
    if offsets.shape[1] == 2:
        fine = np.minimum(((np.arctan2(unit[:, 0], unit[:, 1]) + np.pi) / (2 * np.pi) * PLANE_ANGLES).astype(int), PLANE_ANGLES - 1)
        far, coarse, shape = reach[fine], fine // (PLANE_ANGLES // 72), (72, 16)
    else:
        z = np.minimum(((unit[:, 0] + 1) / 2 * VOLUME_BINS).astype(int), VOLUME_BINS - 1)
        azimuth = np.minimum(((np.arctan2(unit[:, 1], unit[:, 2]) + np.pi) / (2 * np.pi) * VOLUME_BINS).astype(int), VOLUME_BINS - 1)
        far, coarse, shape = reach[z, azimuth], (z // 2) * 16 + azimuth // 2, (16, 16, 16)
    keep = far > 0
    depth = np.minimum((dist[keep] / far[keep] * 16).astype(int), 15)
    return np.bincount(coarse[keep] * 16 + depth, minlength=int(np.prod(shape))).reshape(shape)


def _angular_spread(points: np.ndarray, voxel: np.ndarray, centre: np.ndarray) -> float:
    """The standard deviation, in degrees, of the angle between the direction of each voxel from the centre and their mean direction."""
    offsets = points * voxel - centre
    radius = np.linalg.norm(offsets, axis=1)
    offsets, radius = offsets[radius > 0], radius[radius > 0]
    if len(offsets) < 3:
        return float("nan")
    unit = offsets / radius[:, None]
    mean = unit.mean(axis=0)
    mean = mean / np.linalg.norm(mean)
    return float(np.degrees(np.arccos(np.clip(unit @ mean, -1, 1))).std())


def _depth(mask: np.ndarray, at: np.ndarray, voxel: np.ndarray) -> float:
    """How deep a point sits inside a mask: half way between the mask's outermost voxels and the voxels just outside it, so the mean of
    the distances to the nearest of each. 0 where the point's voxel is not in the mask."""
    if not mask[tuple(np.clip(np.rint(at).astype(int), 0, np.array(mask.shape) - 1))]:
        return 0.0
    ring = np.ones((3,) * mask.ndim, bool)
    outside = np.argwhere(ndimage.binary_dilation(mask, ring) & ~mask) * voxel
    inside = np.argwhere(mask & ndimage.binary_dilation(~mask, ring)) * voxel
    return float((cKDTree(outside).query(at * voxel)[0] + cKDTree(inside).query(at * voxel)[0]) / 2)


def _histogram_within_rounding(got: np.ndarray, values: np.ndarray, upper: float, what: str) -> None:
    """``got`` is the histogram of ``values`` over ``0..upper`` in ``len(got)`` equal bins, a value past ``upper`` counted in the last. Distances of
    this batch lie on the lattice of the voxel size, so many sit exactly on a bin's edge and the float32 distance transform may put one on
    either side of it: a value within 1e-5 of an edge may count in either bin, and every other value in its own."""
    bins = len(got)
    def at_or_below(shift: float) -> np.ndarray:
        return np.cumsum(np.bincount(np.clip(((values + shift) / upper * bins).astype(int), 0, bins - 1), minlength=bins))
    fewest, most = at_or_below(1e-5), at_or_below(-1e-5)
    cumulative = np.cumsum(got)
    assert cumulative[-1] == len(values) and (fewest <= cumulative).all() and (cumulative <= most).all(), \
        f"{what}: histogram {got.tolist()}, which the arrays put between {np.diff(fewest, prepend=0).tolist()} and {np.diff(most, prepend=0).tolist()}"


def _pieces(points: np.ndarray, piece: float) -> list[tuple[float, float]]:
    """Arc and chord of each consecutive ``piece`` of a chain, from its start, walked along the segments; the remainder under a piece
    is left out, and a chain shorter than one piece is one piece."""
    arc = float(np.linalg.norm(np.diff(points, axis=0), axis=1).sum())
    if arc <= 0:
        return []
    if arc < piece:
        chord = float(np.linalg.norm(points[-1] - points[0]))
        return [(arc, chord)] if chord > 0 else []
    out, start, walked, target = [], points[0], 0.0, piece
    for a, b in zip(points[:-1], points[1:]):
        step = float(np.linalg.norm(b - a))
        while step > 0 and walked + step >= target - 1e-12:
            end = a + (b - a) * ((target - walked) / step)
            out.append((piece, float(np.linalg.norm(end - start))))
            start, target = end, target + piece
        walked += step
    return out


def _skeleton_facts(blob: bytes, ndim: int, resample: float, trim: float) -> dict:
    """What the drawn skeleton is, read from its segments: its vertices (µm, array order), cable length, branches (chains between
    tips and junctions), tips, its tortuosity (arc over chord of each chain, weighted by arc), its sum of angles metric (the turning of each chain
    resampled every ``resample`` µm, without the turning within ``trim`` of a tip, over the length) and the arc and chord of each 1 µm piece of a chain."""
    vertices, edges = decode_quantised(blob, 2)
    vertices = vertices[:, ::-1] if ndim == 3 else vertices[:, [1, 0]]       # drawn as x, y, z; the plane's z is 0
    degree = np.bincount(edges.ravel(), minlength=len(vertices))
    adjacent = [[] for _ in vertices]
    for a, b in edges:
        adjacent[a].append(int(b))
        adjacent[b].append(int(a))
    chains = set()
    for start in np.flatnonzero((degree != 2) & (degree > 0)):
        for first in adjacent[start]:
            path, previous = [int(start), first], int(start)
            while degree[path[-1]] == 2:
                step = [n for n in adjacent[path[-1]] if n != previous]
                previous = path[-1]
                path.append(step[0])
            chains.add(tuple(path) if path[0] < path[-1] else tuple(path[::-1]))
    arcs = np.array([np.linalg.norm(np.diff(vertices[list(c)], axis=0), axis=1).sum() for c in chains])
    chords = np.array([np.linalg.norm(vertices[c[-1]] - vertices[c[0]]) for c in chains])
    return {"vertices": vertices, "length": float(np.linalg.norm(vertices[edges[:, 0]] - vertices[edges[:, 1]], axis=1).sum()),
            "pieces": [p for c in chains for p in _pieces(vertices[list(c)], 1.0)],
            "branches": len(chains), "tips": vertices[degree == 1],
            "soam": sum(turning(vertices[list(c)], resample, trim if degree[c[0]] == 1 else 0.0, trim if degree[c[-1]] == 1 else 0.0)
                        for c in chains) / arcs.sum() if len(chains) and arcs.sum() > 0 else float("nan"),
            "tortuosity": float((arcs * arcs / np.maximum(chords, 1e-12)).sum() / arcs.sum()) if len(chains) else float("nan")}


class _Ledger:
    """Compares the report with the arrays and remembers which columns of which rows it has compared."""

    def __init__(self) -> None:
        self.seen: set[tuple[str, str]] = set()

    def close(self, kind: str, column: str, got, want, where: str, atol: float = 1e-6, rtol: float = 1e-6) -> None:
        got, want = np.asarray(got, float), np.asarray(want, float)
        assert got.shape == want.shape, f"{where}: {kind}.{column}: {got.shape} values for {want.shape}"
        bad = ~np.isclose(got, want, atol=atol, rtol=rtol, equal_nan=True)
        assert not bad.any(), f"{where}: {kind}.{column}: {int(bad.sum())} differ, first {got[bad][:3]} but the arrays say {want[bad][:3]}"
        self.seen.add((kind, column))

    def equal(self, kind: str, column: str, got, want, where: str) -> None:
        assert list(got) == list(want), f"{where}: {kind}.{column}: {list(got)[:5]} but the arrays say {list(want)[:5]}"
        self.seen.add((kind, column))

    def note(self, kind: str, *columns: str) -> None:
        self.seen.update((kind, c) for c in columns)


def _rod_made(arrays: dict[str, np.ndarray], lines: dict, label: int) -> bool:
    """Whether a mitochondrion is the rod it was made as: nothing took its voxels, it does not run out of the volume, and it does not fold back."""
    points, _, untouched = lines[label]
    inside = bool((points >= 0).all() and (points < np.array(arrays["mito"].shape)).all())
    path = np.linalg.norm(np.diff(points, axis=0), axis=1).sum()
    return inside and int((arrays["mito"] == label).sum()) >= 0.97 * untouched and np.linalg.norm(points[-1] - points[0]) >= 0.6 * path


def _check_object(L: _Ledger, ndim: int, name: str, arrays: dict[str, np.ndarray], lines: dict, geometry: pl.DataFrame, mine, of) -> None:
    """Everything of one object the report says beyond sizes, distances and contacts."""
    spec = SPEC[ndim]
    voxel, cell = np.array(spec["voxel"]), float(np.prod(spec["voxel"]))
    axes, size = "zyx"[-ndim:], "area" if ndim == 2 else "volume"
    boundary, roundness = ("perimeter", "circularity") if ndim == 2 else ("surface_area", "sphericity")
    pm = arrays["pm"] > 0
    structures = {"pm": pm, "nucleus": arrays["nucleus"] > 0, "golgi": arrays["golgi"] > 0}
    labelled = {t: arrays[t] for t in LABELLED}
    object_row = mine(of("object")).row(0, named=True)

    # The object: its centre, what the structures cover together, how many pairs touch, and the outline seen from the centre.
    centre = np.array(ndimage.center_of_mass(pm)) * voxel
    L.close("object", f"object_center_{axes[0]}", [object_row[f"object_center_{a}"] for a in axes], centre, name)
    L.note("object", *(f"object_center_{a}" for a in axes))
    covered = structures["nucleus"] | structures["golgi"] | (arrays["mito"] > 0) | (arrays["granule"] > 0)
    L.close("object", f"segmented_{size}", object_row[f"segmented_{size}"], covered.sum() * cell, name, atol=1e-9)
    L.equal("object", "contact_count", [object_row["contact_count"]], [mine(of("contact")).height], name)
    at_edge = "".join(a for i, a in enumerate(axes) if pm.take(0, axis=i).any() or pm.take(-1, axis=i).any())
    L.equal("object", "object_at_volume_edge", [object_row["object_at_volume_edge"]], [at_edge], name)
    for i, a in enumerate(axes):
        face = np.prod([v for j, v in enumerate(voxel) if j != i])
        L.close("object", f"object_volume_edge_area_{a}", object_row[f"object_volume_edge_area_{a}"], (pm.take(0, axis=i).sum() + pm.take(-1, axis=i).sum()) * face, name, atol=1e-9)
        # The synthetic inputs are whole volumes, so each one starts at the volume's origin.
        L.close("object", f"object_offset_{a}", object_row[f"object_offset_{a}"], 0.0, name, atol=0)
    counts, reach = _direction_grid((np.argwhere(pm) * voxel) - centre)
    L.equal("object", "polar_shape_counts", json.loads(object_row["polar_shape_counts"]), counts.tolist(), name)
    L.close("object", "polar_shape_reach", np.array(json.loads(object_row["polar_shape_reach"])), reach, name, atol=6e-4)

    # Each structure that is one thing: its whole size, shape, and where it lies.
    entities = mine(of("entity"))
    for structure, binary in structures.items():
        row = entities.filter(pl.col("entity_name") == structure).row(0, named=True)
        at = f"{name}/{structure}"
        count = int(binary.sum())
        if not count:                       # a structure the object has none of, in a cell cut by the volume's edge
            continue
        edge = _itk_boundary(binary, voxel)
        L.close("entity", size, row[size], count * cell, at, atol=1e-9)
        L.close("entity", boundary, row[boundary], edge, at)
        L.close("entity", roundness, row[roundness], _roundness(edge, count, voxel), at)
        L.close("entity", "aspect_ratio_major_minor", row["aspect_ratio_major_minor"], _aspect_ratio(binary, voxel), at)
        where = np.array(ndimage.center_of_mass(binary))
        polar = _polar(where * voxel - centre)
        for column, want in polar.items():
            L.close("entity", column, row[column], want, at)
        L.close("entity", "polar_depth", row["polar_depth"], _depth(pm, where, voxel), at, atol=1e-5)
        # Where its voxels lie by direction and depth: a voxel at a bin's edge may fall either side of it, so the counts may move by
        # a few voxels between neighbouring bins, never in their total.
        grid, want = np.array(json.loads(row["polar_mask_counts"])), _mask_grid(np.argwhere(binary) * voxel - centre, reach)
        L.equal("entity", "polar_mask_counts", [int(grid.sum())], [int(want.sum())], at)
        L.close("entity", "polar_mask_counts", [np.abs(grid - want).sum() / max(1, want.sum())], [0.0], at, atol=5e-3)
    for structure, labels in labelled.items():
        row = entities.filter(pl.col("entity_name") == structure).row(0, named=True)
        L.equal("entity", "instance_count", [row["instance_count"]], [len(np.unique(labels)) - 1], f"{name}/{structure}")
    for structure in (*structures, *labelled):
        row = entities.filter(pl.col("entity_name") == structure).row(0, named=True)
        assert row["entity_kind"] == ("label" if structure in LABELLED else "mask"), f"{name}/{structure}: kind {row['entity_kind']}"
    L.note("entity", "entity_name", "entity_kind", f"total_{size}")

    # Each instance: its shape, where it lies, how crowded it is, and how its voxels are spread around the object.
    for structure, labels in labelled.items():
        ids = [int(i) for i in np.unique(labels) if i]
        rows = mine(of("instance")).filter(pl.col("instance_entity") == structure).sort("instance_label")
        at = f"{name}/{structure}"
        edges = [_itk_boundary(labels == i, voxel) for i in ids]
        counts_of = np.array(ndimage.sum(labels > 0, labels, ids)).astype(int)
        L.close("instance", f"instance_{boundary}", rows[f"instance_{boundary}"], edges, at)
        L.close("instance", f"instance_{roundness}", rows[f"instance_{roundness}"],
                [_roundness(e, c, voxel) for e, c in zip(edges, counts_of)], at)
        L.close("instance", "instance_aspect_ratio_major_minor", rows["instance_aspect_ratio_major_minor"],
                [_aspect_ratio(labels == i, voxel) for i in ids], at)
        centroids = np.array(ndimage.center_of_mass(labels > 0, labels, ids)) * voxel
        for column in _polar(centroids[0] - centre):
            L.close("instance", f"instance_{column}", rows[f"instance_{column}"], [_polar(c - centre)[column] for c in centroids], at)
        apart = np.linalg.norm(centroids[:, None] - centroids[None], axis=2) + np.diag(np.full(len(ids), np.inf))
        L.close("instance", "instance_distance_to_closest_same_type", rows["instance_distance_to_closest_same_type"],
                np.minimum(apart.min(axis=1), REACH_UM), at)
        L.note("instance", "instance_entity", "instance_label")
        if "instance_polar_spread_deg" in rows.columns and rows["instance_polar_spread_deg"].null_count() < rows.height:
            L.close("instance", "instance_polar_spread_deg", rows["instance_polar_spread_deg"],
                    [_angular_spread(np.argwhere(labels == i), voxel, centre) for i in ids], at, atol=1e-4)

    # Distances beyond what the nearest-distance check above already holds: where it is cut off, and how the voxels spread over it.
    away = {t: ndimage.distance_transform_edt(arrays[t] == 0, sampling=voxel) for t in ("nucleus", "golgi", *LABELLED)}
    away["pm"] = ndimage.distance_transform_edt(pm, sampling=voxel)
    for structure, labels in labelled.items():
        ids = [int(i) for i in np.unique(labels) if i]
        for target in ("pm", "nucleus", "golgi", *(t for t in LABELLED if t != structure)):
            rows = mine(of("distance")).filter((pl.col("distance_entity") == structure) & (pl.col("distance_target") == target)).sort("distance_label")
            at = f"{name}/{structure} to {target}"
            nearest = np.array([float(ndimage.minimum(away[target], labels, i)) for i in ids])
            safe = np.abs(nearest - REACH_UM) > 1e-4           # a distance within rounding of the reach may fall either side
            L.equal("distance", "distance_beyond_reach", np.array(rows["distance_beyond_reach"])[safe], (nearest >= REACH_UM)[safe], at)
            L.note("distance", "distance_entity", "distance_label", "distance_target", "distance")
            if "distance_hist_counts" not in rows.columns or rows["distance_hist_counts"].null_count() == rows.height:
                continue
            capped = np.minimum(away[target], REACH_UM)
            L.close("distance", "distance_mean", rows["distance_mean"], [float(capped[labels == i].mean()) for i in ids], at, atol=1e-4)
            L.close("distance", "distance_hist_min", rows["distance_hist_min"], np.zeros(len(ids)), at)
            L.close("distance", "distance_hist_max", rows["distance_hist_max"], np.full(len(ids), REACH_UM), at)
            for label, counts_json in zip(ids, rows["distance_hist_counts"]):
                _histogram_within_rounding(np.array(json.loads(counts_json)), capped[labels == label], REACH_UM, f"{at} {label}")
            L.note("distance", "distance_hist_counts")

    # The skeletons, read from the segments drawn beside the report. The report's columns must say what is drawn, and what is drawn
    # must be a rod's centreline: no rod is shorter than the path it was made around, nor much longer than that and a radius at each end
    # (a path through voxels runs a little long). Rods that lost nothing to the cell or to each other are held to it.
    for structure in LABELLED:
        rows = mine(of("instance")).filter(pl.col("instance_entity") == structure).sort("instance_label")
        if "instance_branches" not in rows.columns or rows["instance_branches"].null_count() == rows.height:
            continue
        at = f"{name}/{structure}"
        if rows["instance_branches"].is_nan().all():            # not named in --skeletons: nothing traced, nothing drawn
            assert all(not b for b in geometry.filter(pl.col("entity_name") == structure)["skeleton"]), f"{at}: a skeleton drawn, none traced"
            assert rows["instance_length"].is_nan().all() and rows["instance_tortuosity"].is_nan().all() \
                and rows["instance_tortuosity_local"].is_nan().all() \
                and rows["instance_soam"].is_nan().all(), f"{at}: skeleton columns without a skeleton"
            L.note("instance", "instance_branches", "instance_length", "instance_tortuosity", "instance_tortuosity_local", "instance_soam")
            continue
        tips_of = {}
        for row in rows.iter_rows(named=True):
            label = row["instance_label"]
            blob = geometry.filter((pl.col("entity_name") == structure) & (pl.col("label_id") == label))["skeleton"][0]
            if not blob:
                assert not row["instance_branches"] and not row["instance_length"], f"{at} {label}: skeleton numbers in the report, none drawn"
                continue
            # The trace's radius is not drawn, so the tips' trim is bracketed: none at all, and that of the radius the rod was painted
            # with, which the trace's median radius, measured inside the rod, does not exceed.
            resample = SOAM_STEP_VOXELS * float(voxel.max())
            trim = SOAM_TIP_RADII * lines[label][1] * float(voxel.max()) if structure == "mito" and label in lines else 0.0
            drawn = _skeleton_facts(blob, ndim, resample, 0.0)
            trimmed = _skeleton_facts(blob, ndim, resample, trim)["soam"]
            tips_of[label] = drawn["tips"]
            assert row["instance_branches"] == drawn["branches"], f"{at} {label}: {row['instance_branches']} branches in the report, {drawn['branches']} drawn"
            # The skeleton is stored as it is measured, so what the report says is read off the drawn one (stored quantised, hence the tolerance).
            assert abs(row["instance_length"] - drawn["length"]) <= 2e-3 + 1e-3 * drawn["length"], \
                f"{at} {label}: length {row['instance_length']} in the report, {drawn['length']} along the drawn skeleton"
            assert abs(row["instance_tortuosity"] - drawn["tortuosity"]) <= 2e-3 * drawn["tortuosity"] + 1e-6, \
                f"{at} {label}: tortuosity {row['instance_tortuosity']} in the report, {drawn['tortuosity']} on the drawn skeleton"
            assert trimmed - 1e-2 <= row["instance_soam"] <= drawn["soam"] + 1e-2, \
                f"{at} {label}: sum of angles metric {row['instance_soam']} in the report, {trimmed} to {drawn['soam']} on the drawn skeleton"
            if drawn["pieces"]:
                ratio = np.mean([a / c for a, c in drawn["pieces"]])
                assert abs(row["instance_tortuosity_local"] - ratio) <= 5e-3 * ratio, \
                    f"{at} {label}: local tortuosity {row['instance_tortuosity_local']} in the report, {ratio} over 1 µm pieces of the drawn skeleton"
            if structure == "mito":
                points, radius, untouched = lines[label]
                path = np.linalg.norm(np.diff(points * voxel, axis=0), axis=1).sum()
                chord = np.linalg.norm((points[-1] - points[0]) * voxel)
                assert row["instance_length"] > 0, f"{at} {label}: no skeleton length"
                if _rod_made(arrays, lines, label):
                    assert min(0.78 * path, path - 2 * radius * voxel.max()) <= row["instance_length"] <= 1.3 * (path + 2 * radius * voxel.max()), \
                        f"{at} {label}: skeleton {row['instance_length']:.3f} for a rod made around a path of {path:.3f}"
                    assert row["instance_branches"] == 1, f"{at} {label}: {row['instance_branches']} branches in a bent rod"
                    assert 0.8 * path / chord <= row["instance_tortuosity"] <= 1.1 * path / chord, \
                        f"{at} {label}: tortuosity {row['instance_tortuosity']:.3f} for a path of {path / chord:.3f}"
        L.note("instance", "instance_branches", "instance_length", "instance_tortuosity", "instance_tortuosity_local", "instance_soam")
        # The distance from a skeleton's tips to a target: the nearest of the target's voxels to the tip's voxel, up to the reach.
        for target in ("pm", "nucleus", "golgi", *(t for t in LABELLED if t != structure)):
            found = mine(of("distance")).filter((pl.col("distance_entity") == structure) & (pl.col("distance_target") == target)).sort("distance_label")
            if "distance_end_min" not in found.columns:
                continue
            capped = np.minimum(away[target], REACH_UM) if (arrays[target] > 0).any() else np.full(pm.shape, np.nan)   # no target, no distance
            ends = {int(label): (np.nan, np.nan) for label in found["distance_label"]}
            for label, tips in tips_of.items():
                if len(tips):
                    at_tips = capped[tuple(np.clip(np.rint(tips / voxel).astype(int), 0, np.array(pm.shape) - 1).T)]
                    ends[label] = (float(at_tips.min()), float(at_tips.max()))
            for column, index in (("distance_end_min", 0), ("distance_end_max", 1)):
                L.close("distance", column, found[column].fill_null(np.nan), [ends[int(i)][index] for i in found["distance_label"]],
                        f"{name}/{structure} to {target}", atol=1e-4)

    # The baseline: the distance to each structure from every voxel of the object but the structure itself.
    for target in ("pm", "nucleus", "golgi", *LABELLED):
        if not (arrays[target] > 0).any():              # a structure the object has none of has no baseline to it
            assert not mine(of("baseline")).filter(pl.col("baseline_target") == target).height, f"{name}: a baseline to {target}, of which it has none"
            continue
        row = mine(of("baseline")).filter(pl.col("baseline_target") == target).row(0, named=True)
        at = f"{name} baseline {target}"
        region = pm if target == "pm" else pm & (arrays[target] == 0)
        values = np.minimum(away[target][region], REACH_UM)
        fine = REACH_UM / (FINE_PER_BIN * HISTOGRAM_BINS)     # the baseline's mean and median are read from bins this wide
        L.equal("baseline", "baseline_voxels", [row["baseline_voxels"]], [int(region.sum())], at)
        L.close("baseline", "baseline_mean", row["baseline_mean"], values.mean(), at, atol=fine)
        low, high = np.percentile(values, [49.9, 50.1])      # the values lie in clusters, and the median may fall in the gap between two
        assert low - 1.5 * fine <= row["baseline_median"] <= high + 1.5 * fine, f"{at}: baseline median {row['baseline_median']}, the arrays say {low} to {high}"
        L.note("baseline", "baseline_median")
        L.close("baseline", "baseline_hist_min", row["baseline_hist_min"], 0.0, at)
        L.close("baseline", "baseline_hist_max", row["baseline_hist_max"], REACH_UM, at)
        _histogram_within_rounding(np.array(json.loads(row["baseline_hist_counts"])), values, REACH_UM, at)
        L.note("baseline", "baseline_target", "baseline_hist_counts", "baseline_excluded")


def _check_geometry_file(file: pl.DataFrame, ndim: int, name: str, mine, of) -> None:
    """The geometry file beside the report agrees with it: the values it carries are the report's, its contacts are the report's, and the
    vertex and element counts it states are the ones its payloads hold."""
    size = "area" if ndim == 2 else "volume"
    carried = [size, *(("perimeter", "circularity") if ndim == 2 else ("surface_area", "sphericity")), "aspect_ratio_major_minor", "branches", "length",
               "tortuosity", "distance_to_closest_same_type", "polar_dist", "polar_nz", "polar_ny", "polar_nx", "polar_az_deg", "polar_el_deg",
               "polar_angle_deg", "polar_spread_deg"]
    instances = file.filter(pl.col("row_type") == "instance").sort("entity_name", "label_id")
    reported = mine(of("instance")).sort("instance_entity", "instance_label")
    assert instances["entity_name"].to_list() == reported["instance_entity"].to_list(), f"{name}: instances in the geometry file"
    assert instances["label_id"].to_list() == reported["instance_label"].to_list(), f"{name}: instance labels in the geometry file"
    for column in carried:
        if column in instances.columns and f"instance_{column}" in reported.columns:
            got, want = instances[column].cast(pl.Float64).fill_null(np.nan).to_numpy(), reported[f"instance_{column}"].cast(pl.Float64).fill_null(np.nan).to_numpy()
            assert np.allclose(got, want, rtol=1e-6, atol=1e-9, equal_nan=True), f"{name}: {column} in the geometry file differs from the report"
    contacts = {(e, a, b, round(g, 6)) for e, a, b, g in zip(*(mine(of("contact"))[c] for c in ("contact_entity", "contact_label_a", "contact_label_b", "contact_gap")))}
    stored = file.filter(pl.col("row_type") == "contact")
    assert {(e, a, b, round(g, 6)) for e, a, b, g in zip(stored["entity_a"], stored["label_a"], stored["label_b"], stored["gap"])} == contacts, \
        f"{name}: contacts in the geometry file differ from the report's"
    for count, (payload, which) in {"surface_vertices": ("surface", 0), "surface_elements": ("surface", 1), "skeleton_vertices": ("skeleton", 0),
                                     "skeleton_edges": ("skeleton", 1), "outline_vertices": ("outline", 0), "outline_edges": ("outline", 1)}.items():
        for stated, blob, kind in zip(file[count], file[payload], file["surface_kind"]):
            if payload == "surface" and kind != "mesh":     # an ellipsoid or a tube is a few numbers, not vertices
                continue
            held = payload_counts(blob)[which] if blob else None
            assert stated == held, f"{name}: {count} says {stated}, the {payload} holds {held}"


def _expected_objects(ndim: int, ids: list[str]) -> list[str]:
    """The ids of the objects of the batch the report was measured from: one per file, or, for the files of tissue, one per cell. The
    batch is told by the files the report names (``object_a`` on, ``field_1`` on), and every object of those files must be there."""
    if not any("-field_" in i for i in ids):
        per_group = len(ids) // len(OBJECTS)
        return sorted(f"{group}-{name}" for group, names in names_of(per_group).items() for name in names)
    files = max(int(i.split("-field_")[1].split("_")[0]) for i in ids)
    return sorted(f"{group}-field_{index + 1}_{label}" for group in OBJECTS for index in range(files)
                  for label in np.unique(_field(ndim, group, index)[0]["pm"]) if label)


def _object_arrays(ndim: int, object_id: str) -> tuple[dict[str, np.ndarray], dict, tuple[int, ...]]:
    """The arrays, the mitochondria's centrelines and the shape of the volume of one object. A cell of a file of tissue is the file's arrays
    inside its own label, which is how the report measures it."""
    group, rest = object_id.split("-", 1)
    if not rest.startswith("field_"):
        arrays, lines = _build(ndim, group, LETTERS.index(rest.removeprefix("object_")))
        return arrays, lines, tuple(SPEC[ndim]["shape"])
    field, label = rest.rsplit("_", 1)
    arrays, lines = _field(ndim, group, int(field.removeprefix("field_")) - 1)
    inside = arrays["pm"] == int(label)
    return {name: inside.astype(np.uint8) if name == "pm" else np.where(inside, array, 0).astype(array.dtype)
            for name, array in arrays.items()}, lines, tuple(SPEC[ndim]["field"]["shape"])


def check(report: Path, ndim: int) -> _Ledger:
    """Assert that ``report``, measured from this batch with ``--object-mask pm --skeletons mito --reach 1 --contact-max 0.5`` and
    geometry, says what the arrays say; ``--distance-histograms`` and ``--polarity-spread`` add the columns that go with them. Returns
    which columns of which rows were compared."""

    ledger = _Ledger()
    spec, rows = SPEC[ndim], pl.read_parquet(report)
    voxel, cell = np.array(spec["voxel"]), float(np.prod(spec["voxel"]))
    axes, size = "zyx"[-ndim:], "area" if ndim == 2 else "volume"
    of = lambda kind: rows.filter(pl.col("row_type") == kind)
    objects = of("object").sort("object_id")
    expected = _expected_objects(ndim, objects["object_id"].to_list())
    assert objects["object_id"].to_list() == expected, objects["object_id"].to_list()
    for name in expected:
        group = name.split("-")[0]
        arrays, lines, shape = _object_arrays(ndim, name)
        mine = lambda frame: frame.filter(pl.col("object_id") == name)
        obj = mine(objects).row(0, named=True)
        assert obj["imported_path_short"] == group, f"{name}: group {obj['imported_path_short']}"
        assert [obj[f"size_{a}"] for a in axes] == list(shape), f"{name}: shape"
        assert np.allclose([obj[f"pixel_size_{a}"] for a in axes], voxel, rtol=1e-5), f"{name}: voxel size"
        assert obj["spatial_dims"] == ndim, f"{name}: dimensions"
        assert obj["object_mask_name"] == "pm", f"{name}: object mask {obj['object_mask_name']}"
        assert obj["object_file"] == (name.rsplit("_", 1)[0] if "-field_" in name else name), f"{name}: file {obj['object_file']}"
        assert (report.parent / obj["mesh_geometry_file"]).is_file(), f"{name}: no geometry file"
        assert abs(obj[f"object_{size}"] - arrays["pm"].sum() * cell) < 1e-9, f"{name}: object {size}"

        entities = mine(of("entity"))
        for structure, array in arrays.items():
            total = entities.filter(pl.col("entity_name") == structure)[f"total_{size}"][0]
            assert abs(total - (array > 0).sum() * cell) < 1e-9, f"{name}/{structure}: total {size}"

        away = {t: ndimage.distance_transform_edt(arrays[t] == 0, sampling=voxel) for t in ("nucleus", "golgi", *LABELLED)}
        away["pm"] = ndimage.distance_transform_edt(arrays["pm"] > 0, sampling=voxel)          # depth inside the cell
        for structure in LABELLED:
            labels = arrays[structure]
            ids = [int(i) for i in np.unique(labels) if i]
            instances = mine(of("instance")).filter(pl.col("instance_entity") == structure).sort("instance_label")
            assert instances["instance_label"].to_list() == ids, f"{name}/{structure}: instances"
            counts = ndimage.sum(labels > 0, labels, ids)
            assert np.allclose(instances[f"instance_{size}"].to_numpy(), np.array(counts) * cell), f"{name}/{structure}: {size}"
            centres = np.array(ndimage.center_of_mass(labels > 0, labels, ids)) * voxel
            got = np.stack([instances[f"instance_centroid_{a}"].to_numpy() for a in axes], axis=1)
            assert np.allclose(got, centres, atol=1e-6), f"{name}/{structure}: centroids"

            # Distance to every other structure: exact below the reach, the reach where it is farther.
            for target in ("pm", "nucleus", "golgi", *(t for t in LABELLED if t != structure)):
                found = mine(of("distance")).filter((pl.col("distance_entity") == structure)
                                                    & (pl.col("distance_target") == target)).sort("distance_label")
                want = [min(float(ndimage.minimum(away[target], labels, i)), REACH_UM) for i in ids]
                assert found["distance_label"].to_list() == ids, f"{name}/{structure} to {target}: instances"
                assert np.allclose(found["distance"].to_numpy(), want, atol=1e-5), f"{name}/{structure}: distance to {target}"

            # Contacts: every pair the brute force finds, each at its gap, and no other (a pair within rounding of the
            # contact distance may go either way).
            truth = _contacts(labels, voxel)
            seen = mine(of("contact")).filter(pl.col("contact_entity") == structure)
            got_pairs = {(a, b): g for a, b, g in zip(seen["contact_label_a"], seen["contact_label_b"], seen["contact_gap"])}
            clear = {k for k, g in truth.items() if g < CONTACT_MAX_UM - 1e-4}
            assert clear <= got_pairs.keys() <= truth.keys(), f"{name}/{structure}: contact pairs differ by {set(got_pairs) ^ set(truth)}"
            assert all(abs(got_pairs[k] - truth[k]) < 1e-5 for k in got_pairs), f"{name}/{structure}: contact gaps"

        ledger.note("object", "object_id", "row_type", "obs_level", "imported_path_short", "spatial_dims", f"object_{size}", "object_file",
                    "object_mask_name", "mesh_geometry_file",
                    *(f"size_{a}" for a in axes), *(f"pixel_size_{a}" for a in axes))
        ledger.note("entity", "object_id", "row_type", "obs_level")
        ledger.note("instance", "object_id", "row_type", "obs_level", f"instance_{size}", *(f"instance_centroid_{a}" for a in axes))
        ledger.note("distance", "object_id", "row_type", "obs_level")
        ledger.note("contact", "object_id", "row_type", "obs_level", "contact_entity", "contact_label_a", "contact_label_b", "contact_gap")
        ledger.note("baseline", "object_id", "row_type", "obs_level")

        # Skeletons on the mitochondria: at least three quarters of the centreline the rod was made around, which is a capsule's medial
        # axis; a skeleton comes up a little short of it at the rounded ends.
        rods = mine(of("instance")).filter((pl.col("instance_entity") == "mito") & (pl.col(f"instance_{size}") > 200 * cell))
        for label, length, branches in zip(rods["instance_label"], rods["instance_length"], rods["instance_branches"]):
            if not _rod_made(arrays, lines, int(label)):
                continue
            centreline = float(np.linalg.norm(np.diff(lines[int(label)][0] * voxel, axis=0), axis=1).sum())
            assert branches >= 1 and length >= 0.75 * centreline, f"{name}: skeleton of mito {label}: {branches}, {length} along {centreline}"

        # Geometry beside the report, a drawable row for nearly every instance.
        drawn = "outline" if ndim == 2 else "surface"
        whole_file = pl.read_parquet(report.parent / obj["mesh_geometry_file"])
        geometry = whole_file.filter(pl.col("row_type") == "instance")
        _check_geometry_file(whole_file, ndim, name, mine, of)
        _check_object(ledger, ndim, name, arrays, lines, geometry, mine, of)
        for structure in LABELLED:
            have = geometry.filter(pl.col("entity_name") == structure)
            assert have.height == len(np.unique(arrays[structure])) - 1, f"{name}/{structure}: geometry rows"
            assert have[drawn].null_count() <= 0.1 * have.height, f"{name}/{structure}: undrawable instances"

        # Every drawn surface stands for its voxels: a mesh, an ellipsoid or a tube, by the same test.
        if ndim == 3:
            masks = pl.read_parquet(report.parent / obj["mesh_geometry_file"]).filter(pl.col("row_type") == "file")
            for row in [*geometry.iter_rows(named=True), *masks.iter_rows(named=True)]:
                if not row["surface"]:
                    continue
                structure, label = row["entity_name"], row["label_id"]
                binary = arrays[structure] > 0 if label is None else arrays[structure] == label
                assert surface_fits(row["surface_kind"], row["surface"], binary, (0, 0, 0), voxel), \
                    f"{name}/{structure} {label}: the {row['surface_kind']} does not match its voxels"
    return ledger


if __name__ == "__main__":
    command, dimension, target, count = (sys.argv[1:5] + [None] * 4)[:4]
    if command not in ("make", "check", "fields") or dimension not in ("2d", "3d") or not target:
        raise SystemExit(__doc__)
    ndim = int(dimension[0])
    if command == "make":
        make_batch(Path(target), ndim, int(count or 2))
        print(f"wrote {target}/{{control,treated}}/object_* ({dimension})")
    elif command == "fields":
        make_fields(Path(target), ndim, int(count or len(FIELDS)))
        print(f"wrote {target}/{{control,treated}}/field_* ({dimension}), three to seven cells to a file")
    else:
        check(Path(target), ndim)
        print(f"{target}: every number matches the arrays ({dimension})")
