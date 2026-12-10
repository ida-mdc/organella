"""Reading the box around one instance, for metrics that need the instance whole."""
from __future__ import annotations

import logging

import dask
import dask.array as da
import numpy as np
import polars as pl
from dask.delayed import Delayed

from organella.progress import Counter

log = logging.getLogger(__name__)


def box(data: da.Array, low: np.ndarray, high: np.ndarray, pad: np.ndarray | int = 0, step: int = 1) -> da.Array:
    """The voxels of ``low``..``high`` (inclusive) widened by ``pad`` voxels per axis and clipped to the array,
    every ``step``-th along each axis."""
    pad = np.broadcast_to(pad, low.shape)
    lo, hi = np.maximum(low - pad, 0), np.minimum(high + pad + 1, data.shape)
    return data[tuple(slice(int(a), int(b), step) for a, b in zip(lo, hi, strict=True))]


def compute_in_batches(lazies: list[Delayed], batch: int, what: str = "instances") -> list[pl.DataFrame]:
    """Compute in batches, so the windows a batch reads are not all alive together. The log counts what it has done."""
    counter, frames = Counter(log, what, len(lazies)), []
    for start in range(0, len(lazies), batch):
        frames += dask.compute(*lazies[start:start + batch])
        counter.reached(len(frames))
    return frames


def over_instances(data: da.Array, stats: pl.DataFrame, task, batch: int) -> list:
    """``task(data, low, high, label)``, a lazy result, for every instance in ``stats`` (``id`` and a bounding box
    ``lo0``..``hi0``..), computed ``batch`` at a time. Results come back in row order.

    A batch's tasks are made when it is about to be computed, so the graphs of a million instances are never held at once."""
    ndim = sum(c.startswith("lo") for c in stats.columns)
    low = stats.select(f"lo{i}" for i in range(ndim)).to_numpy()
    high = stats.select(f"hi{i}" for i in range(ndim)).to_numpy()
    ids = stats["id"].to_list()
    counter, results = Counter(log, "instances", stats.height), []
    for start in range(0, stats.height, batch):
        rows = range(start, min(start + batch, stats.height))
        results += dask.compute(*[task(data, low[r], high[r], int(ids[r])) for r in rows])
        counter.reached(len(results))
    return results
