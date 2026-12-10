"""How the committed real-data fixtures (tests/data/README.md) are measured, and how a report is compared with a stored one.

The stored reports come from tests/data/make_expected.py, with the same options and comparison used here."""
import json
import re
from pathlib import Path

import numpy as np
import polars as pl

DATA = Path(__file__).parent / "data"

# What each fixture is measured with. ``ids`` maps the folder name the old code used as object id to the
# ``<group>-<folder>`` id the current code gives to a sample inside a group.
RUNS = {
    "3d": dict(folder="platelet3d", groups=["train", "eval"], ids={"crop_a": "train-crop_a", "crop_b": "eval-crop_b"},
               options=["--skeletons", "vessel,mito", "--voxel-size", "0.04,0.01,0.01", "--distance-histograms"]),
    "2d": dict(folder="platelet2d", groups=["z20", "z35"], ids={"slice20_02": "z20-slice20_02", "slice35_05": "z35-slice35_05"},
               options=["--skeletons", "canalicular_vessel", "--voxel-size", "0.01,0.01"]),
}
COMMON = ["--with-mesh", "--object-mask", "cell", "--reach", "0.3", "--contact-max", "0.5", "--polarity-spread"]

# Columns that differ from run to run by construction: the absolute path of the geometry file (a temporary folder).
IGNORED = ("mesh_geometry_file",)
# Geometry columns that hold packed vertex arrays: only their length is compared.
PAYLOADS = ("surface", "skeleton", "outline", "multires")


def arguments(name: str, report: Path, threads: int | None = None) -> list[str]:
    run = RUNS[name]
    groups = [a for g in run["groups"] for a in ("-p", g)]
    return ["process", str(DATA / run["folder"]), *groups, "-o", str(report), *run["options"], *COMMON,
            *(["--threads", str(threads)] if threads else [])]


def canonical(report: Path, name: str) -> tuple[pl.DataFrame, pl.DataFrame]:
    """The report and the scalar part of every object's geometry, ids in the ``<group>-<folder>`` form, ordered by id
    (rows keep their order inside an object), without the columns that depend on the run."""
    ids = RUNS[name]["ids"]
    rows = pl.read_parquet(report).with_columns(pl.col("object_id").replace(ids)).drop(*IGNORED)
    rows = rows.sort("object_id", maintain_order=True)
    parts = []
    for folder in sorted(Path(str(report.with_suffix("")) + "_meshes").iterdir()):
        geometry = pl.read_parquet(folder / "geometry.parquet").with_columns(pl.col("object_id").replace(ids))
        lengths = [pl.Series(c + "_bytes", [len(b) if b is not None else 0 for b in geometry[c].to_list()], pl.Int64) for c in PAYLOADS]
        parts.append(geometry.with_columns(lengths).drop(*PAYLOADS))
    geometry = pl.concat(parts).sort("object_id", maintain_order=True)
    return rows, geometry


def _same(want: pl.Series, got: pl.Series, where: str) -> list[str]:
    if want.dtype != got.dtype:
        return [f"{where}: type {want.dtype} -> {got.dtype}"]
    if want.dtype.is_numeric():
        a, b = want.cast(pl.Float64).to_numpy(), got.cast(pl.Float64).to_numpy()
        # The multires payload is JSON text of a dozen full-precision floats, so a last digit that rounds differently on another CPU or numpy
        # build prints one character more or less: its length may differ by a byte per number, not by more.
        atol = 12 if where.endswith(".multires_bytes") else 1e-9
        bad = ~np.isclose(a, b, rtol=1e-6, atol=atol, equal_nan=True)
        return [f"{where}: {int(bad.sum())} numbers differ, first {a[bad][:3]} -> {b[bad][:3]}"] if bad.any() else []
    problems = []
    for i, (x, y) in enumerate(zip(want.to_list(), got.to_list())):
        if x == y:
            continue
        try:  # nested lists written as JSON text (polar_shape_*, histograms): numbers compare with a tolerance
            same = x is not None and y is not None and np.allclose(np.array(json.loads(x), float), np.array(json.loads(y), float), rtol=1e-6, atol=1e-9)
        except (ValueError, TypeError):
            same = False
        if not same:
            problems.append(f"{where}[{i}]: {str(x)[:60]!r} -> {str(y)[:60]!r}")
    return problems


def differences(want: pl.DataFrame, got: pl.DataFrame, what: str) -> list[str]:
    """Every way ``got`` differs from ``want``: shape, columns in order, types, then each column's values."""
    if want.columns != got.columns:
        return [f"{what}: columns {sorted(set(want.columns) ^ set(got.columns))} or their order differ"]
    if want.height != got.height:
        return [f"{what}: {want.height} rows -> {got.height}"]
    kinds = lambda d: sorted(d["row_type"].value_counts().iter_rows()) if "row_type" in d.columns else None
    if kinds(want) != kinds(got):
        return [f"{what}: row types {kinds(want)} -> {kinds(got)}"]
    return [p for c in want.columns for p in _same(want[c], got[c], f"{what}.{c}")]


def expected(name: str) -> tuple[pl.DataFrame, pl.DataFrame]:
    return pl.read_parquet(DATA / f"expected_{name}.parquet"), pl.read_parquet(DATA / f"expected_{name}_geometry.parquet")


def option_names(help_text: str) -> list[str]:
    """The long option names a ``--help`` page lists, sorted."""
    return sorted(set(re.findall(r"(?:^|[\s\[,])(--[a-z][a-z0-9-]*)", help_text, re.M)))
