"""Plots of how each metric is aggregated from chunks, on the synthetic 2D cell of ``tests/synthetic.py`` cut into 3 x 3 chunks.

    uv run --with matplotlib python tools/aggregation_plots.py [output folder]

Each figure has three panels: the structure with the chunk grid; what the chunks report (the metric's own ``Aggregation``, run on one
chunk at a time), shown for the instances that cross a chunk border; and every instance's value from the chunks added up against the
same metric measured with the whole volume as one chunk. The chunks are small on purpose, so that most of the mitochondria cross a border.
"""
from __future__ import annotations

import sys
from pathlib import Path

import dask.array as da
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tests"))
import synthetic  # noqa: E402

from organella.arrays.aggregation import computed_partials, whole  # noqa: E402
from organella.plugins.metrics import contacts, depth, polarity, sizes, surface  # noqa: E402

CHUNK = (64, 64)
SPACING = tuple(synthetic.SPEC[2]["voxel"])
REACH_UM = 0.25
COLOURS = list(plt.get_cmap("tab10").colors[:9])      # one per chunk
SHOWN = 8                                                # instances drawn in the middle panel: those in the most chunks


def chunk_number(read) -> int:
    return read.index[0] * 3 + read.index[1]


def draw_structure(ax, arrays: dict[str, np.ndarray], title: str) -> None:
    """The cell, its nucleus, and the mitochondria in a colour each, with the chunk grid and its numbers."""
    ax.imshow(np.where(arrays["pm"] > 0, 0.92, 1.0) - 0.12 * (arrays["nucleus"] > 0), cmap="gray", vmin=0, vmax=1, interpolation="nearest")
    mito = arrays["mito"]
    colour = np.random.default_rng(3).random((mito.max() + 1, 3)) * 0.8
    rgba = np.zeros(mito.shape + (4,))
    rgba[mito > 0, :3] = colour[mito[mito > 0]]
    rgba[mito > 0, 3] = 1
    ax.imshow(rgba, interpolation="nearest")
    for k in range(1, 3):
        ax.axhline(k * CHUNK[0] - 0.5, color="k", lw=1.5)
        ax.axvline(k * CHUNK[1] - 0.5, color="k", lw=1.5)
    for c in range(9):
        ax.text((c % 3) * CHUNK[1] + 2, (c // 3) * CHUNK[0] + 3, str(c), color=COLOURS[c], fontsize=11, fontweight="bold", va="top")
    ax.set_title(title, fontsize=10)
    ax.set_xticks([])
    ax.set_yticks([])


def figure(name: str):
    fig, axes = plt.subplots(1, 3, figsize=(16, 5), gridspec_kw={"width_ratios": [1, 1.2, 1]})
    fig.suptitle(name, fontsize=12, fontweight="bold")
    return fig, axes


def save(fig, out: Path, name: str) -> None:
    fig.tight_layout()
    fig.savefig(out / f"{name}.png", dpi=110)
    plt.close(fig)


def by_chunk(ax, table: dict[int, dict[int, float]], title: str, unit: str) -> None:
    """One bar per instance, split by the chunk that reported each part; the ``SHOWN`` instances that are in the most chunks."""
    shown = sorted(table, key=lambda label: (-len(table[label]), label))[:SHOWN]
    for i, label in enumerate(shown):
        left = 0.0
        for chunk, value in sorted(table[label].items()):
            ax.barh(i, value, left=left, color=COLOURS[chunk], edgecolor="w")
            left += value
        ax.text(left, i, f" {left:.3g}", va="center", fontsize=8)
    ax.set_yticks(range(len(shown)), [f"label {label} ({len(table[label])} chunks)" for label in shown], fontsize=8)
    ax.invert_yaxis()
    ax.set_xlabel(unit)
    ax.set_title(title, fontsize=10)
    ax.legend(handles=[plt.Rectangle((0, 0), 1, 1, color=COLOURS[c]) for c in range(9)], labels=[f"chunk {c}" for c in range(9)],
              fontsize=6, ncol=3, loc="lower right")


def against_whole(ax, merged: np.ndarray, reference: np.ndarray, title: str, unit: str) -> None:
    ax.plot(reference, merged, "o", color="#4e79a7", ms=5)
    top = float(np.nanmax(np.r_[reference, merged]))
    ax.plot([0, top], [0, top], "k--", lw=1)
    ax.set_xlabel(f"whole volume as one chunk ({unit})")
    ax.set_ylabel(f"chunks added up ({unit})")
    ax.set_title(f"{title}\nlargest difference {np.nanmax(np.abs(merged - reference)):.2g}", fontsize=10)
    ax.set_aspect("equal")


# ---- one function per metric ---------------------------------------------------------------------------------------------------------

def size_and_centroid(arrays: dict[str, np.ndarray], out: Path) -> None:
    labels = arrays["mito"]
    parts = computed_partials(sizes.STATS, da.from_array(labels, chunks=CHUNK))
    fig, (a, b, c) = figure("Size and centroid: counts and coordinate sums are added; the centroid is taken once, from the sums")
    draw_structure(a, arrays, "mitochondria (a colour each) and the chunks")
    table: dict[int, dict[int, float]] = {}
    for read, frame in parts:
        for row in frame.iter_rows(named=True):
            table.setdefault(row["id"], {})[chunk_number(read)] = row["count"]
    by_chunk(b, table, "voxels reported by each chunk", "voxels")
    merged = sizes.STATS.finish(sizes.STATS.merge([f for _, f in parts])).sort("id")
    reference = whole(sizes.STATS, labels).sort("id")
    against_whole(c, merged["count"].to_numpy().astype(float), reference["count"].to_numpy().astype(float), "voxel count", "voxels")
    save(fig, out, "size")


def perimeter(arrays: dict[str, np.ndarray], out: Path) -> None:
    labels = arrays["mito"]
    parts = computed_partials(surface.BOUNDARY, da.from_array(labels, chunks=CHUNK), SPACING, False, halo=1)
    fig, (a, b, c) = figure("Perimeter: a sum over 2 x 2 windows, each anchored in one chunk, so the sums of the chunks add up exactly")
    draw_structure(a, arrays, "mitochondria and the chunks")
    table: dict[int, dict[int, float]] = {}
    for read, (found, boundary, _) in parts:
        for label, value in zip(found, boundary, strict=True):
            table.setdefault(int(label), {})[chunk_number(read)] = float(value)
    by_chunk(b, table, "perimeter reported by each chunk", "µm")
    merged = surface.BOUNDARY.finish(surface.BOUNDARY.merge([p for _, p in parts]), SPACING, False).sort("label")
    reference = whole(surface.BOUNDARY, labels, SPACING, False, halo=1).sort("label")
    against_whole(c, merged["boundary"].to_numpy(), reference["boundary"].to_numpy(), "perimeter", "µm")
    save(fig, out, "perimeter")


def touching(arrays: dict[str, np.ndarray], out: Path) -> None:
    labels = arrays["mito"]
    halo = int(np.ceil(REACH_UM / min(SPACING)))
    parts = computed_partials(contacts.PAIRS, da.from_array(labels, chunks=CHUNK), SPACING, REACH_UM, halo=halo)
    fig, (a, b, c) = figure(f"Contacts: each chunk is read with a halo of the reach ({halo} voxels); a pair is kept at its closest gap")
    draw_structure(a, arrays, "dashed: the read of chunk 4")
    read = parts[4][0]
    a.add_patch(plt.Rectangle((read.origin[1] - halo - 0.5, read.origin[0] - halo - 0.5), CHUNK[1] + 2 * halo, CHUNK[0] + 2 * halo,
                              fill=False, ls="--", ec=COLOURS[4], lw=2))
    gaps: dict[tuple[int, int], dict[int, float]] = {}
    for read, frame in parts:
        for row in frame.iter_rows(named=True):
            gaps.setdefault((row["a"], row["b"]), {})[chunk_number(read)] = row["gap"]
    shown = sorted(gaps, key=lambda pair: (-len(gaps[pair]), pair))[:SHOWN]
    b.axis("off")
    b.set_title("pairs found by the most chunks: the gap each found, and the closest", fontsize=10)
    for i, pair in enumerate(shown):
        b.text(0.0, 0.93 - i * 0.11, f"{pair[0]}-{pair[1]}", fontweight="bold", fontsize=10, transform=b.transAxes)
        b.text(0.12, 0.93 - i * 0.11, "   ".join(f"chunk {k}: {g:.3f}" for k, g in sorted(gaps[pair].items())) + f"   ->  {min(gaps[pair].values()):.3f}",
               fontsize=9, transform=b.transAxes)
    merged = contacts.PAIRS.merge([f for _, f in parts]).sort("a", "b")
    reference = whole(contacts.PAIRS, labels, SPACING, REACH_UM, halo=halo).sort("a", "b")
    assert merged["a"].to_list() == reference["a"].to_list() and merged["b"].to_list() == reference["b"].to_list()
    against_whole(c, merged["gap"].to_numpy(), reference["gap"].to_numpy(), f"gap of each of {merged.height} pairs", "µm")
    save(fig, out, "contacts")


def spread(arrays: dict[str, np.ndarray], out: Path) -> None:
    labels, edge = arrays["mito"], np.array(SPACING)
    centre = np.argwhere(arrays["pm"] > 0).mean(axis=0)

    def two_passes(chunks):
        data = da.from_array(labels, chunks=chunks)
        first = polarity.directions(data, edge, centre)
        return data, first, polarity.angles(data, edge, centre, polarity.mean_directions(first))

    data, first, second = two_passes(CHUNK)
    _, first_whole, second_whole = two_passes(labels.shape)
    fig, (a, b, c) = figure("Polarity spread: two passes of sums per label (the directions, then the angles round their mean)")
    draw_structure(a, arrays, "mitochondria and the chunks; + is the object centre")
    a.plot(centre[1], centre[0], "k+", ms=14, mew=3)
    table: dict[int, dict[int, float]] = {}
    for read, frame in computed_partials(polarity.ANGLES, data, edge, centre, polarity.mean_directions(first)):
        for row in frame.iter_rows(named=True):
            table.setdefault(row["label"], {})[chunk_number(read)] = row["s0"]
    by_chunk(b, table, "pass 2: sum of the angles to the mean direction, by chunk", "radians, summed over voxels")
    merged, reference = polarity.spread_of(first, second), polarity.spread_of(first_whole, second_whole)
    against_whole(c, merged["spread"].to_numpy(), reference["spread"].to_numpy(), "spread of each instance", "degrees")
    save(fig, out, "polarity")


def depth_of_the_object(arrays: dict[str, np.ndarray], out: Path) -> None:
    mask = arrays["pm"].astype(bool)
    fig, (a, b, c) = figure("Depth: the voxels at the surface of the object mask, found by each chunk with a halo of one voxel")
    draw_structure(a, arrays, "the object mask and the chunks")
    counts = {}
    for inside in (False, True):
        parts = computed_partials(depth.SURFACE_VOXELS, da.from_array(mask, chunks=CHUNK), inside, halo=1)
        for read, points in parts:
            b.scatter(points[:, 1], points[:, 0], s=3, color=COLOURS[chunk_number(read)])
        counts["inside" if inside else "outside"] = (sum(len(p) for _, p in parts), len(whole(depth.SURFACE_VOXELS, mask, inside, halo=1)),
                                                      [len(p) for _, p in parts])
    b.set_xlim(0, mask.shape[1])
    b.set_ylim(mask.shape[0], 0)
    b.set_aspect("equal")
    b.set_title("surface voxels (both sides), coloured by the chunk that found them", fontsize=10)
    width = 0.4
    for k, (name, (found, reference, per_chunk)) in enumerate(counts.items()):
        c.bar(np.arange(9) + (k - 0.5) * width, per_chunk, width, color=COLOURS, alpha=1 - 0.45 * k, edgecolor="k")
        c.text(0.02, 0.95 - 0.07 * k, f"{name}: {found} found by the chunks, {reference} by the whole volume", transform=c.transAxes, fontsize=9)
    c.set_xticks(range(9), [str(i) for i in range(9)])
    c.set_xlabel("chunk")
    c.set_ylabel("surface voxels found (left bar: outside, right bar: inside)")
    c.set_title("voxels found by each chunk", fontsize=10)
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
