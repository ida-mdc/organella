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
        return self._coarse[np.ix_(*(pick[where] for pick, where in zip(self._picks, index, strict=True)))]


def open_cell_mask(path: Path, chunks: int = DEFAULT_CHUNK_EDGE) -> da.Array:
    with np.load(path) as stored:
        coarse = stored["coarse"]
        picks = tuple(stored[f"pick{axis}"] for axis in range(coarse.ndim))
    return da.from_array(_Upsampled(coarse, picks), chunks=chunks, asarray=False)
