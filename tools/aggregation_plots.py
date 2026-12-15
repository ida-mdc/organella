"""Plots of how each metric is aggregated from chunks, on a small 2D volume cut into 2 x 3 chunks.

    uv run --with matplotlib python tools/aggregation_plots.py [output folder]

Each figure has three panels: the labels with the chunk grid; what every chunk reports (the metric's own ``Aggregation``, run on one
chunk); and what the reports add up to, next to the metric measured with the whole volume as one chunk. The chunks are tiny on
purpose: the labels cross borders and a corner, which in a real volume happens at every chunk.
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

from organella.arrays.aggregation import computed_partials, whole  # noqa: E402
from organella.arrays.per_label import COUNTS_AND_SUMS  # noqa: E402
from organella.plugins.metrics import contacts, polarity, surface  # noqa: E402

CHUNK = (20, 20)
SPACING = (1.0, 1.0)
REACH = 6.0
COLOURS = ["#4e79a7", "#f28e2b", "#59a14f", "#e15759", "#b07aa1", "#76b7b2"]      # one per chunk
NAMES = {1: "inside one chunk", 2: "across one border", 3: "a strand across three chunks", 4: "on a corner of four", 5: "near the corner one"}


def scenario() -> np.ndarray:
    """40 x 60 voxels: five labels, each a different way of meeting the chunk borders."""
    y, x = np.indices((40, 60))
    labels = np.zeros((40, 60), np.uint16)
    labels[(y - 8) ** 2 + (x - 8) ** 2 <= 16] = 1
    labels[(y - 10) ** 2 + (x - 20) ** 2 <= 36] = 2
    labels[28:31, 4:57] = 3
    labels[(y - 20) ** 2 + (x - 40) ** 2 <= 25] = 4
    labels[(y - 12) ** 2 + (x - 50) ** 2 <= 16] = 5
    return labels


def chunk_number(read) -> int:
    return read.index[0] * 3 + read.index[1]


def draw_volume(ax, labels: np.ndarray, title: str, read=None) -> None:
    ax.imshow(np.where(labels > 0, 0.3 + 0.1 * labels, 0.0), cmap="gray_r", vmin=0, vmax=1.0, interpolation="nearest")
    for k in range(1, 2):
        ax.axhline(k * CHUNK[0] - 0.5, color="k", lw=1)
    for k in range(1, 3):
        ax.axvline(k * CHUNK[1] - 0.5, color="k", lw=1)
    for label in np.unique(labels)[1:]:
        y, x = np.argwhere(labels == label).mean(axis=0)
        ax.text(x, y, str(label), ha="center", va="center", color="w", fontsize=10, fontweight="bold")
    for c in range(6):
        ax.text((c % 3) * CHUNK[1] + 0.5, (c // 3) * CHUNK[0] + 1.5, f"chunk {c}", color=COLOURS[c], fontsize=8, va="top", fontweight="bold")
    if read is not None:
        ax.add_patch(plt.Rectangle((read.origin[1] - read.halo[1] - 0.5, read.origin[0] - read.halo[0] - 0.5), CHUNK[1] + 2 * read.halo[1],
                                   CHUNK[0] + 2 * read.halo[0], fill=False, ls="--", ec=COLOURS[chunk_number(read)], lw=2))
    ax.set_title(title, fontsize=10)
    ax.set_xticks([])
    ax.set_yticks([])


def by_chunk(ax, table: dict[int, dict[int, float]], title: str, unit: str) -> None:
    """One bar per label, split by the chunk that reported each part."""
    for i, label in enumerate(sorted(table)):
        left = 0.0
        for chunk, value in sorted(table[label].items()):
            ax.barh(i, value, left=left, color=COLOURS[chunk], edgecolor="w")
            left += value
        ax.text(left, i, f" {left:g}", va="center", fontsize=8)
    ax.set_yticks(range(len(table)), [f"{label}: {NAMES[label]}" for label in sorted(table)], fontsize=8)
    ax.invert_yaxis()
    ax.set_xlabel(unit)
    ax.set_title(title, fontsize=10)
    ax.legend(handles=[plt.Rectangle((0, 0), 1, 1, color=COLOURS[c]) for c in range(6)], labels=[f"chunk {c}" for c in range(6)],
              fontsize=6, ncol=3, loc="lower right")


def compared(ax, labels, merged, reference, title: str, unit: str) -> None:
    index = np.arange(len(labels))
    ax.bar(index - 0.2, merged, 0.4, color="#4e79a7", label="chunks added up")
    ax.bar(index + 0.2, reference, 0.4, color="#bab0ac", label="whole volume as one chunk")
    ax.set_xticks(index, [str(label) for label in labels])
    ax.set_xlabel("label")
    ax.set_ylabel(unit)
    ax.set_title(title, fontsize=10)
    ax.legend(fontsize=7)


def figure(name: str):
    fig, axes = plt.subplots(1, 3, figsize=(15, 4.6), gridspec_kw={"width_ratios": [1.2, 1.3, 1]})
    fig.suptitle(name, fontsize=12, fontweight="bold")
    return fig, axes


def save(fig, out: Path, name: str) -> None:
    fig.tight_layout()
    fig.savefig(out / f"{name}.png", dpi=110)
    plt.close(fig)


def text_table(ax, rows: list[tuple[str, str]], title: str, colours: list[str | None] | None = None) -> None:
    ax.axis("off")
    ax.set_title(title, fontsize=10)
    for i, (left, right) in enumerate(rows):
        colour = (colours or [None] * len(rows))[i] or "k"
        ax.text(0.0, 0.95 - i * 0.11, left, color=colour, fontweight="bold", fontsize=10, transform=ax.transAxes)
        ax.text(0.22, 0.95 - i * 0.11, right, fontsize=9, transform=ax.transAxes)


# ---- one function per metric ---------------------------------------------------------------------------------------------------------

def stats(labels: np.ndarray, out: Path) -> None:
    parts = computed_partials(COUNTS_AND_SUMS, da.from_array(labels, chunks=CHUNK))
    fig, (a, b, c) = figure("Size and centroid: counts and coordinate sums add up; the centroid is taken once, from the sums")
    draw_volume(a, labels, "labels and chunks")
    counts: dict[int, dict[int, float]] = {}
    for read, frame in parts:
        for row in frame.iter_rows(named=True):
            counts.setdefault(row["id"], {})[chunk_number(read)] = row["count"]
    by_chunk(b, counts, "voxels reported by each chunk", "voxels")
    draw_volume(c, labels, "centroid of each chunk's part (rings), of the sum (cross)")
    for read, frame in parts:
        for row in frame.iter_rows(named=True):
            c.plot(row["s1"] / row["count"], row["s0"] / row["count"], "o", mfc="none", mec=COLOURS[chunk_number(read)], ms=9, mew=2)
    for row in COUNTS_AND_SUMS.finish(COUNTS_AND_SUMS.merge([f for _, f in parts])).iter_rows(named=True):
        c.plot(row["c1"], row["c0"], "x", color="k", ms=12, mew=3)
    save(fig, out, "stats")


def perimeter(labels: np.ndarray, out: Path) -> None:
    array = da.from_array(labels, chunks=CHUNK)
    parts = computed_partials(surface.BOUNDARY, array, SPACING, False, halo=1)
    fig, (a, b, c) = figure("Perimeter: a sum over 2 x 2 windows, each anchored in one chunk, so the chunk sums add up exactly")
    draw_volume(a, labels, "labels, chunks, and chunk 1 with its halo of one voxel", read=parts[1][0])
    table: dict[int, dict[int, float]] = {}
    for read, (found, boundary, _) in parts:
        for label, value in zip(found, boundary, strict=True):
            table.setdefault(int(label), {})[chunk_number(read)] = round(float(value), 2)
    by_chunk(b, table, "perimeter reported by each chunk", "length")
    merged = surface.BOUNDARY.finish(surface.BOUNDARY.merge([p for _, p in parts]), SPACING, False)
    reference = whole(surface.BOUNDARY, labels, SPACING, False, halo=1)
    compared(c, merged["label"].to_list(), merged["boundary"].to_list(), reference["boundary"].to_list(), "added up vs the whole volume", "length")
    save(fig, out, "surface")


def touching(labels: np.ndarray, out: Path) -> None:
    halo = int(np.ceil(REACH))
    parts = computed_partials(contacts.PAIRS, da.from_array(labels, chunks=CHUNK), SPACING, REACH, halo=halo)
    fig, (a, b, c) = figure(f"Contacts: each chunk is read with a halo of the reach ({REACH:g}); a pair is kept at its closest gap")
    draw_volume(a, labels, "labels, chunks, and chunk 1 with its halo", read=parts[1][0])
    rows = [(f"chunk {chunk_number(read)}", ", ".join(f"{r['a']}-{r['b']}: {r['gap']:.2f}" for r in frame.sort("a", "b").iter_rows(named=True)) or "none")
            for read, frame in parts]
    text_table(b, rows, "pairs found by each chunk (label-label: gap)", [COLOURS[i] for i in range(6)])
    merged = contacts.PAIRS.merge([f for _, f in parts]).sort("a", "b")
    reference = whole(contacts.PAIRS, labels, SPACING, REACH, halo=halo).sort("a", "b")
    rows = [("pair", "chunks added up  |  whole volume")] + [
        (f"{m['a']}-{m['b']}", f"{m['gap']:.3f}  |  {w['gap']:.3f}") for m, w in zip(merged.iter_rows(named=True), reference.iter_rows(named=True), strict=True)]
    text_table(c, rows, "merged at the closest gap")
    save(fig, out, "contacts")


def spread(labels: np.ndarray, out: Path) -> None:
    edge, centre = np.array(SPACING), np.array([np.argwhere(labels > 0)[:, i].mean() for i in range(2)])
    array = da.from_array(labels, chunks=CHUNK)

    def two_passes(chunks):
        data = da.from_array(labels, chunks=chunks)
        first = polarity.directions(data, edge, centre)
        return first, polarity.angles(data, edge, centre, polarity.mean_directions(first))

    first, second = two_passes(CHUNK)
    first_whole, second_whole = two_passes(labels.shape)
    fig, (a, b, c) = figure("Polarity spread: two passes of sums per label (directions, then angles round their mean); no instance is read whole")
    draw_volume(a, labels, "labels and chunks; + is the object centre")
    a.plot(centre[1], centre[0], "k+", ms=14, mew=3)
    table: dict[int, dict[int, float]] = {}
    for read, frame in computed_partials(polarity.ANGLES, array, edge, centre, polarity.mean_directions(first)):
        for row in frame.iter_rows(named=True):
            table.setdefault(row["label"], {})[chunk_number(read)] = round(row["s0"], 2)
    by_chunk(b, table, "pass 2: sum of the angles to the mean direction, by chunk", "radians, summed over voxels")
    merged, reference = polarity.spread_of(first, second), polarity.spread_of(first_whole, second_whole)
    compared(c, merged["label"].to_list(), merged["spread"].to_list(), reference["spread"].to_list(), "added up vs the whole volume", "degrees")
    save(fig, out, "polarity")


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/aggregation")
    out.mkdir(parents=True, exist_ok=True)
    labels = scenario()
    for metric in (stats, perimeter, touching, spread):
        metric(labels, out)
        print("wrote", metric.__name__)


if __name__ == "__main__":
    main()
