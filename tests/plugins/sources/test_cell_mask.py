"""A cell mask rebuilt from its coarse block reads like the array it stands for, a face of it included."""
from pathlib import Path

import numpy as np

from organella.plugins.sources.cell_mask import open_cell_mask


def test_a_face_reads_like_the_same_face_of_the_full_mask(tmp_path: Path) -> None:
    rng = np.random.default_rng(0)
    coarse = rng.integers(0, 4, (3, 4, 5), dtype=np.uint8)
    picks = [np.repeat(np.arange(n), 2) for n in coarse.shape]
    np.savez(tmp_path / "mask.npz", coarse=coarse, **{f"pick{a}": p for a, p in enumerate(picks)})
    full = coarse[np.ix_(*picks)]
    lazy = open_cell_mask(tmp_path / "mask.npz", chunks=3)
    np.testing.assert_array_equal(lazy.compute(), full)
    for axis in range(3):
        for end in (0, -1):
            face = (slice(None),) * axis + (end,)
            np.testing.assert_array_equal(lazy[face].compute(), full[face])
