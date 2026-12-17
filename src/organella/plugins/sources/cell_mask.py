"""A cell's mask (or a label map of several cells) at the working scale, rebuilt a chunk at a time from the coarse block it was cut from."""
from __future__ import annotations

from pathlib import Path

import dask.array as da
import numpy as np

from organella.core.settings import DEFAULT_CHUNK_EDGE


class _Upsampled:
    """What dask needs of an array: a shape, a dtype and slicing that returns numpy."""

    def __init__(self, coarse: np.ndarray, picks: tuple[np.ndarray, ...]) -> None:
        self._coarse, self._picks, self.dtype = coarse, picks, coarse.dtype
        self.shape, self.ndim = tuple(len(p) for p in picks), len(picks)

    def __getitem__(self, index):
        index = index if isinstance(index, tuple) else (index,)
        index = index + (slice(None),) * (self.ndim - len(index))
        found = self._coarse[np.ix_(*(np.atleast_1d(pick[where]) for pick, where in zip(self._picks, index, strict=True)))]
        # An axis given by a number is dropped, as numpy drops it.
        return found.reshape([n for n, where in zip(found.shape, index, strict=True) if not isinstance(where, (int, np.integer))])


def open_cell_mask(path: Path, chunks: int = DEFAULT_CHUNK_EDGE) -> da.Array:
    with np.load(path) as stored:
        coarse = stored["coarse"]
        picks = tuple(stored[f"pick{axis}"] for axis in range(coarse.ndim))
    return da.from_array(_Upsampled(coarse, picks), chunks=chunks, asarray=False)
