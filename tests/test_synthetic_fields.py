"""The files of tissue in ``tests/synthetic.py``: several cells to a file, as a volume of tissue holds them."""
import numpy as np
import pytest

import synthetic


def _touching(labels: np.ndarray) -> set[tuple[int, int]]:
    """Pairs of cells with a voxel face in common."""
    pairs = set()
    for axis in range(labels.ndim):
        a, b = np.moveaxis(labels, axis, 0)[:-1], np.moveaxis(labels, axis, 0)[1:]
        both = (a != b) & (a > 0) & (b > 0)
        pairs |= {tuple(sorted(p)) for p in zip(a[both].tolist(), b[both].tolist())}
    return pairs


def _cut_by_edge(labels: np.ndarray) -> set[int]:
    faces = [np.take(labels, i, axis=a) for a in range(labels.ndim) for i in (0, -1)]
    return set(np.unique(np.concatenate([f.ravel() for f in faces]))) - {0}


@pytest.mark.parametrize("ndim", [2, 3])
def test_a_field_is_cells_that_touch_and_are_cut_by_the_edge(ndim):
    rows, columns = synthetic.SPEC[ndim]["field"]["grid"]
    fields = [synthetic._field(ndim, group, index)["pm"] for group in synthetic.OBJECTS for index in range(len(synthetic.FIELDS))]
    for pm in fields:
        assert set(np.unique(pm)) - {0} == set(range(1, rows * columns + 1))
        assert _touching(pm)
    cut = [len(_cut_by_edge(pm)) for pm in fields]
    assert max(cut) > 0                       # cells are cut by the edge ...
    assert min(cut) < rows * columns          # ... and a file has cells that are whole


@pytest.mark.parametrize("ndim", [2, 3])
def test_every_mitochondrion_and_granule_of_a_file_is_one_label_in_one_cell(ndim):
    field = synthetic._field(ndim, "control", 0)
    for structure in synthetic.LABELLED:
        labels = field[structure]
        for label in np.unique(labels)[1:]:
            assert len(np.unique(field["pm"][labels == label])) == 1, f"{structure} {label} is in two cells (or in none)"
        assert labels.max() == len(np.unique(labels)) - 1                # numbered one after the other


@pytest.mark.parametrize("ndim", [2, 3])
def test_a_cell_of_a_field_holds_fewer_mitochondria_than_a_single_cell(ndim):
    field = synthetic._field(ndim, "control", 0)
    per_cell = field["mito"].max() / field["pm"].max()
    single = np.mean([synthetic.arrays_of(ndim, "control", name)["mito"].max() for name in synthetic.OBJECTS["control"]])
    assert per_cell < single
