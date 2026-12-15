"""Plots of how each metric is computed per chunk and put together, on the synthetic 2D cell of ``tests/synthetic.py`` cut into 3 x 3 chunks.

    uv run --with matplotlib python tools/aggregation_plots.py [output folder]

Each figure follows one subject (an instance, a pair of instances, or the object mask) through its metric. One panel for each chunk that holds
part of it shows what that chunk reads (its own voxels solid, the halo dashed, what it does not own grey) and the report it gives, computed
by the metric's own ``Aggregation`` on that chunk alone. The last panel is the merge: the reports combined as the metric combines them,
and the same metric measured with the whole volume as one chunk.
"""
from __future__ import annotations

import sys
from pathlib import Path

import dask.array as da
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import polars as pl  # noqa: E402
from scipy.spatial import cKDTree  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tests"))
import synthetic  # noqa: E402

from organella.arrays.aggregation import computed_partials, whole  # noqa: E402
from organella.plugins.metrics import contacts, depth, polarity, sizes, surface  # noqa: E402

CHUNK = (64, 64)
SPACING = tuple(synthetic.SPEC[2]["voxel"])
REACH_UM = 0.25
COLOURS = list(plt.get_cmap("tab10").colors[:9])      # one per chunk
GREY = "#c8c8c8"
PER_ROW = 4


def chunk_number(read) -> int:
    return read.index[0] * 3 + read.index[1]


def panels(count: int, name: str):
    """A grid of ``count`` square panels, ``PER_ROW`` to a row; the figure's title is ``name``."""
    rows = -(-count // PER_ROW)
    fig, axes = plt.subplots(rows, min(count, PER_ROW), figsize=(4.6 * min(count, PER_ROW), 4.9 * rows), squeeze=False)
    fig.suptitle(name, fontsize=12, fontweight="bold")
    flat = list(axes.ravel())
    for extra in flat[count:]:
        extra.axis("off")
    return fig, flat[:count]


def frame(ax, window: tuple[slice, slice], title: str) -> None:
    ax.set_xlim(window[1].start - 0.5, window[1].stop - 0.5)
    ax.set_ylim(window[0].stop - 0.5, window[0].start - 0.5)
    ax.set_aspect("equal")
    ax.set_xticks([])
    ax.set_yticks([])
    ax.set_title(title, fontsize=9, loc="left")


def paint(ax, mask: np.ndarray, colour, alpha: float = 1.0) -> None:
    rgba = np.zeros(mask.shape + (4,))
    rgba[mask] = (*matplotlib.colors.to_rgb(colour), alpha)
    ax.imshow(rgba, interpolation="nearest")


def outline_of_chunk(ax, read, halo: int, colour) -> None:
    """The chunk's own voxels as a solid rectangle and, with a halo, the voxels it reads as a dashed one."""
    top, left = read.origin
    ax.add_patch(plt.Rectangle((left - 0.5, top - 0.5), CHUNK[1], CHUNK[0], fill=False, ec=colour, lw=2.5))
    if halo:
        ax.add_patch(plt.Rectangle((left - halo - 0.5, top - halo - 0.5), CHUNK[1] + 2 * halo, CHUNK[0] + 2 * halo, fill=False, ec=colour, lw=1.5, ls="--"))


def core_of(read) -> tuple[slice, slice]:
    return tuple(slice(int(o), int(o) + c) for o, c in zip(read.origin, CHUNK))      # type: ignore[return-value]


def in_core(mask: np.ndarray, read) -> np.ndarray:
    out = np.zeros_like(mask)
    out[core_of(read)] = mask[core_of(read)]
    return out


def crop_of(mask: np.ndarray, pad: int = 8) -> tuple[slice, slice]:
    where = np.argwhere(mask)
    low, high = np.maximum(where.min(axis=0) - pad, 0), np.minimum(where.max(axis=0) + pad + 1, mask.shape)
    side = max(high - low)
    low = np.minimum(low, np.array(mask.shape) - side).clip(0)
    return slice(int(low[0]), int(low[0] + side)), slice(int(low[1]), int(low[1] + side))


def draw_grid(ax, window: tuple[slice, slice]) -> None:
    for k in (1, 2):
        ax.axhline(k * CHUNK[0] - 0.5, color="k", lw=0.8, alpha=0.5)
        ax.axvline(k * CHUNK[1] - 0.5, color="k", lw=0.8, alpha=0.5)


def background(ax, arrays: dict[str, np.ndarray]) -> None:
    paint(ax, arrays["pm"] > 0, "#f0f0f0")
    paint(ax, arrays["mito"] > 0, "#dcdcdc")


def note(ax, text: str, colour="k", where: tuple[float, float] = (0.02, 0.02), size: float = 9) -> None:
    ax.text(*where, text, transform=ax.transAxes, fontsize=size, color=colour, va="bottom", family="monospace",
            bbox=dict(fc="white", ec=colour, alpha=0.9, pad=2))


def save(fig, out: Path, name: str) -> None:
    fig.tight_layout()
    fig.savefig(out / f"{name}.png", dpi=110)
    plt.close(fig)


def shared_out(mito: np.ndarray, at_least: float = 0.12) -> list[int]:
    """The mitochondria with the most chunks that each hold a real share of them (at least ``at_least`` of the voxels), the biggest first."""
    found = []
    for label in np.unique(mito)[1:]:
        where = np.argwhere(mito == label)
        counts = np.bincount([int(y) // CHUNK[0] * 3 + int(x) // CHUNK[1] for y, x in where], minlength=9)
        found.append((int((counts >= at_least * len(where)).sum()), len(where), int(label)))
    return [label for _, _, label in sorted(found, reverse=True)]


def most_split(arrays: dict[str, np.ndarray]) -> int:
    """The mitochondrion shared most evenly between chunks."""
    return shared_out(arrays["mito"])[0]


# ---- size and centroid ---------------------------------------------------------------------------------------------------------------

def size_and_centroid(arrays: dict[str, np.ndarray], out: Path) -> None:
    label, labels = most_split(arrays), arrays["mito"]
    parts = [(r, f.filter(f["id"] == label)) for r, f in computed_partials(sizes.STATS, da.from_array(labels, chunks=CHUNK))]
    parts = [(r, f.row(0, named=True)) for r, f in parts if f.height]
    window = crop_of(labels == label)
    fig, axes = panels(len(parts) + 1, f"Size and centroid of instance {label}: each chunk counts its voxels and sums their coordinates; the totals are the sums")
    for ax, (read, row) in zip(axes, parts):
        background(ax, arrays)
        mine = in_core(labels == label, read)
        paint(ax, labels == label, GREY)
        paint(ax, mine, COLOURS[chunk_number(read)])
        outline_of_chunk(ax, read, 0, COLOURS[chunk_number(read)])
        ax.plot(row["s1"] / row["count"], row["s0"] / row["count"], "k+", ms=14, mew=2.5)
        frame(ax, window, f"chunk {chunk_number(read)} reads its own voxels")
        note(ax, f"count    = {row['count']}\nsum rows = {row['s0']:.0f}\nsum cols = {row['s1']:.0f}\n+ = sum / count", COLOURS[chunk_number(read)])
    ax = axes[-1]
    background(ax, arrays)
    for read, _ in parts:
        paint(ax, in_core(labels == label, read), COLOURS[chunk_number(read)])
    merged = sizes.STATS.finish(sizes.STATS.merge([f for _, f in computed_partials(sizes.STATS, da.from_array(labels, chunks=CHUNK))])).filter(
        id=label).row(0, named=True)
    reference = whole(sizes.STATS, labels).filter(id=label).row(0, named=True)
    ax.plot(merged["c1"], merged["c0"], "k+", ms=16, mew=3)
    frame(ax, window, "merged: counts and sums are added")
    total = sum(r["count"] for _, r in parts)
    note(ax, f"count = {' + '.join(str(r['count']) for _, r in parts)} = {total}\nsum rows = {sum(r['s0'] for _, r in parts):.0f}\n"
             f"sum cols = {sum(r['s1'] for _, r in parts):.0f}\ncentroid = sums / count\n  = ({merged['c0']:.2f}, {merged['c1']:.2f})\n"
             f"whole volume: {reference['count']}, ({reference['c0']:.2f}, {reference['c1']:.2f})")
    save(fig, out, "size")


# ---- perimeter -----------------------------------------------------------------------------------------------------------------------

def perimeter(arrays: dict[str, np.ndarray], out: Path) -> None:
    label, labels = most_split(arrays), arrays["mito"]
    parts = [(r, (b[found == label][0], n[found == label][0])) for r, (found, b, n) in
             computed_partials(surface.BOUNDARY, da.from_array(labels, chunks=CHUNK), SPACING, False, halo=1) if (found == label).any()]
    window = crop_of(labels == label)
    fig, axes = panels(len(parts) + 1, f"Perimeter of instance {label}: a sum over 2 x 2 windows; a window belongs to the chunk of its first pixel")
    for ax, (read, (value, voxels)) in zip(axes, parts):
        background(ax, arrays)
        mask = labels == label
        edge = mask & ~(np.roll(mask, 1, 0) & np.roll(mask, -1, 0) & np.roll(mask, 1, 1) & np.roll(mask, -1, 1))
        paint(ax, mask, GREY)
        paint(ax, in_core(mask, read), COLOURS[chunk_number(read)], 0.35)
        paint(ax, in_core(edge, read), COLOURS[chunk_number(read)])
        outline_of_chunk(ax, read, 1, COLOURS[chunk_number(read)])
        frame(ax, window, f"chunk {chunk_number(read)}: its windows, with 1 pixel of halo")
        note(ax, f"windows weighed in\nthis chunk: {value:.3f} µm\n(pixels inside: {voxels})", COLOURS[chunk_number(read)])
    ax = axes[-1]
    background(ax, arrays)
    for read, _ in parts:
        mask = labels == label
        edge = mask & ~(np.roll(mask, 1, 0) & np.roll(mask, -1, 0) & np.roll(mask, 1, 1) & np.roll(mask, -1, 1))
        paint(ax, in_core(edge, read), COLOURS[chunk_number(read)])
    reference = whole(surface.BOUNDARY, labels, SPACING, False, halo=1)
    merged = surface.BOUNDARY.finish(surface.BOUNDARY.merge([p for _, p in computed_partials(surface.BOUNDARY, da.from_array(labels, chunks=CHUNK), SPACING, False, halo=1)]),
                                     SPACING, False)
    total = merged.filter(label=label)["boundary"][0]
    one = surface.BOUNDARY.finish(reference, SPACING, False).filter(label=label)["boundary"][0]
    frame(ax, window, "merged: the weights are added")
    note(ax, f"{' + '.join(f'{v:.3f}' for _, (v, _) in parts)}\n= {total:.3f} µm\nwhole volume: {one:.3f} µm")
    save(fig, out, "perimeter")


# ---- contacts ------------------------------------------------------------------------------------------------------------------------

def touching(arrays: dict[str, np.ndarray], out: Path) -> None:
    labels = arrays["mito"]
    halo = int(np.ceil(REACH_UM / min(SPACING)))
    parts = computed_partials(contacts.PAIRS, da.from_array(labels, chunks=CHUNK), SPACING, REACH_UM, halo=halo)
    gaps: dict[tuple[int, int], dict[int, float]] = {}
    reads = {}
    for read, f in parts:
        reads[chunk_number(read)] = read
        for row in f.iter_rows(named=True):
            gaps.setdefault((row["a"], row["b"]), {})[chunk_number(read)] = row["gap"]
    a, b = max(gaps, key=lambda pair: (len(gaps[pair]), -min(gaps[pair].values())))
    mine = gaps[(a, b)]
    window = crop_of((labels == a) | (labels == b), pad=10)
    fig, axes = panels(len(mine) + 1, f"Contact between instances {a} and {b}: each chunk reads a halo of the reach and reports the gap it finds; the closest is kept")
    both = (labels == a) | (labels == b)
    for ax, (k, gap) in zip(axes, sorted(mine.items())):
        read = reads[k]
        background(ax, arrays)
        paint(ax, both, GREY)
        paint(ax, in_core(labels == a, read), COLOURS[k])
        paint(ax, in_core(labels == b, read), COLOURS[k], 0.45)
        outline_of_chunk(ax, read, halo, COLOURS[k])
        frame(ax, window, f"chunk {k} reads core + halo of {halo} pixels")
        note(ax, f"gap found: {gap:.3f} µm\n(from the pixels of {min(a, b)}\nin its own core)", COLOURS[k])
    ax = axes[-1]
    background(ax, arrays)
    paint(ax, labels == a, "#4e79a7")
    paint(ax, labels == b, "#f28e2b")
    pa, pb = np.argwhere(labels == a), np.argwhere(labels == b)
    d, at = cKDTree(pb * np.array(SPACING)).query(pa * np.array(SPACING))
    i = int(d.argmin())
    ax.plot([pa[i][1], pb[at[i]][1]], [pa[i][0], pb[at[i]][0]], "k-", lw=2)
    frame(ax, window, "merged: the smallest gap")
    reference = whole(contacts.PAIRS, labels, SPACING, REACH_UM, halo=halo).filter((pl.col("a") == a) & (pl.col("b") == b))
    note(ax, f"min({', '.join(f'{g:.3f}' for _, g in sorted(mine.items()))})\n= {min(mine.values()):.3f} µm\nwhole volume: {reference['gap'][0]:.3f} µm")
    save(fig, out, "contacts")


# ---- polarity spread -----------------------------------------------------------------------------------------------------------------

def spread(arrays: dict[str, np.ndarray], out: Path) -> None:
    labels, edge = arrays["mito"], np.array(SPACING)
    centre = np.argwhere(arrays["pm"] > 0).mean(axis=0)
    data = da.from_array(labels, chunks=CHUNK)
    candidates = shared_out(labels)[:6]
    everything = da.from_array(labels, chunks=labels.shape)
    all_first = polarity.directions(everything, edge, centre)
    widths = polarity.spread_of(all_first, polarity.angles(everything, edge, centre, polarity.mean_directions(all_first)))
    label = max(candidates, key=lambda c: float(widths.filter(label=c)["spread"][0]))
    first = [(r, f.filter(f["label"] == label)) for r, f in computed_partials(polarity.DIRECTIONS, data, edge, centre)]
    first = [(r, f.row(0, named=True)) for r, f in first if f.height]
    total = polarity.directions(data, edge, centre)
    mean = polarity.mean_directions(total)
    second = {chunk_number(r): f.filter(f["label"] == label).row(0, named=True) for r, f in
              computed_partials(polarity.ANGLES, data, edge, centre, mean) if f.filter(f["label"] == label).height}
    window = (slice(0, labels.shape[0]), slice(0, labels.shape[1]))
    fig, axes = panels(len(first) + 1, f"Polarity spread of instance {label}: pass 1 adds the unit vectors from the object centre, pass 2 the angles round their mean")
    scale = 60.0 / max(np.hypot(r["s0"], r["s1"]) for _, r in first)
    for ax, (read, row) in zip(axes, first):
        k = chunk_number(read)
        background(ax, arrays)
        paint(ax, labels == label, GREY)
        paint(ax, in_core(labels == label, read), COLOURS[k])
        outline_of_chunk(ax, read, 0, COLOURS[k])
        ax.plot(centre[1], centre[0], "k+", ms=12, mew=2.5)
        ax.annotate("", xy=(centre[1] + row["s1"] * scale, centre[0] + row["s0"] * scale), xytext=(centre[1], centre[0]),
                    arrowprops=dict(arrowstyle="-|>", color=COLOURS[k], lw=2.5))
        frame(ax, window, f"chunk {k}: its voxels' directions from +")
        note(ax, f"pass 1 (arrow): n = {row['n']}\n  sum of unit vectors\n  = ({row['s1']:.1f}, {row['s0']:.1f})\npass 2: sum angle = {second[k]['s0']:.3g}\n"
                 f"        sum angle² = {second[k]['s1']:.3g}", COLOURS[k], size=8)
    ax = axes[-1]
    background(ax, arrays)
    paint(ax, labels == label, "#555555")
    ax.plot(centre[1], centre[0], "k+", ms=12, mew=2.5)
    tip = np.array(centre, float)
    for read, row in first:
        step = np.array([row["s0"], row["s1"]]) * scale
        ax.annotate("", xy=(tip[1] + step[1], tip[0] + step[0]), xytext=(tip[1], tip[0]), arrowprops=dict(arrowstyle="-|>", color=COLOURS[chunk_number(read)], lw=2))
        tip += step
    ax.annotate("", xy=(tip[1], tip[0]), xytext=(centre[1], centre[0]), arrowprops=dict(arrowstyle="-|>", color="k", lw=3))
    n = sum(r["n"] for _, r in first)
    a1, a2 = sum(r["s0"] for r in second.values()), sum(r["s1"] for r in second.values())
    merged = polarity.spread_of(total, polarity.angles(data, edge, centre, mean)).filter(label=label)["spread"][0]
    one = da.from_array(labels, chunks=labels.shape)
    all_at_once = polarity.directions(one, edge, centre)
    reference = polarity.spread_of(all_at_once, polarity.angles(one, edge, centre, polarity.mean_directions(all_at_once))).filter(label=label)["spread"][0]
    frame(ax, window, "merged: the vectors add head to tail, the angle sums add")
    note(ax, f"mean direction = black arrow\nn = {n}; sum angle = {a1:.3g}\nsum angle² = {a2:.3g}\nspread = sqrt(sum angle²/n - (sum angle/n)²)\n"
             f"       = {merged:.3f}°  (whole volume: {reference:.3f}°)", size=8)
    save(fig, out, "polarity")


# ---- depth ---------------------------------------------------------------------------------------------------------------------------

def depth_of_the_object(arrays: dict[str, np.ndarray], out: Path) -> None:
    mask = arrays["pm"].astype(bool)
    parts = computed_partials(depth.SURFACE_VOXELS, da.from_array(mask, chunks=CHUNK), False, halo=1)
    parts = [(r, p) for r, p in parts if len(p)]
    window = (slice(0, mask.shape[0]), slice(0, mask.shape[1]))
    fig, axes = panels(len(parts) + 1, "Depth: the object's surface voxels. Each chunk reads a 1 voxel halo and lists the outside voxels that touch the mask in its own voxels")
    for ax, (read, points) in zip(axes, parts):
        k = chunk_number(read)
        paint(ax, mask, "#f0f0f0")
        outline_of_chunk(ax, read, 1, COLOURS[k])
        ax.scatter(points[:, 1], points[:, 0], s=6, color=COLOURS[k])
        frame(ax, window, f"chunk {k}")
        note(ax, f"reports {len(points)} voxels", COLOURS[k])
    ax = axes[-1]
    paint(ax, mask, "#f0f0f0")
    for read, points in parts:
        ax.scatter(points[:, 1], points[:, 0], s=6, color=COLOURS[chunk_number(read)])
    draw_grid(ax, window)
    frame(ax, window, "merged: the lists are joined")
    found = sum(len(p) for _, p in parts)
    note(ax, f"{' + '.join(str(len(p)) for _, p in parts)}\n= {found} voxels\nwhole volume: {len(whole(depth.SURFACE_VOXELS, mask, False, halo=1))}", size=8)
    save(fig, out, "depth")


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/aggregation")
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.png"):
        old.unlink()
    arrays = synthetic.arrays_of(2, "control", "object_a")
    for metric in (size_and_centroid, perimeter, touching, spread, depth_of_the_object):
        metric(arrays, out)
        print("wrote", metric.__name__)


if __name__ == "__main__":
    main()
