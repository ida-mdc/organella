"""The files of tissue in ``tests/synthetic.py``: several cells to a file, as a volume of tissue holds them."""
import numpy as np
import pytest
from click.testing import CliRunner

import synthetic
from organella.cli import main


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
    fields = [synthetic._field(ndim, group, index)[0]["pm"] for group in synthetic.OBJECTS for index in range(len(synthetic.FIELDS))]
    counts = [len(np.unique(pm)) - 1 for pm in fields]
    assert min(counts) >= 3 and len(set(counts)) > 1        # a few cells to a file, and not the same number in each
    for pm in fields:
        assert _touching(pm)
    cut = [len(_cut_by_edge(pm)) for pm in fields]
    assert max(cut) > 0                                     # cells are cut by the edge ...
    assert any(c < n for c, n in zip(cut, counts))          # ... and a file has cells that are whole


@pytest.mark.parametrize("ndim", [2, 3])
def test_every_mitochondrion_and_granule_of_a_file_is_one_label_in_one_cell(ndim):
    field = synthetic._field(ndim, "control", 0)[0]
    for structure in synthetic.LABELLED:
        labels = field[structure]
        for label in np.unique(labels)[1:]:
            assert len(np.unique(field["pm"][labels == label])) == 1, f"{structure} {label} is in two cells (or in none)"
        assert labels.max() == len(np.unique(labels)) - 1                # numbered one after the other


@pytest.mark.parametrize("ndim", [2, 3])
def test_a_cell_of_a_field_holds_fewer_mitochondria_than_a_single_cell(ndim):
    field = synthetic._field(ndim, "control", 0)[0]
    per_cell = field["mito"].max() / field["pm"].max()
    single = np.mean([synthetic.arrays_of(ndim, "control", name)["mito"].max() for name in synthetic.OBJECTS["control"]])
    assert per_cell < single


def test_the_report_of_files_of_tissue_matches_their_arrays_cell_by_cell(tmp_path):
    """The batch of two-dimensional fields, measured as a label map of cells: every number of every cell is worked out again from the arrays."""
    synthetic.make_fields(tmp_path / "batch", 2)
    out = tmp_path / "fields.parquet"
    result = CliRunner().invoke(main, ["process", str(tmp_path / "batch"), "-p", "control", "-p", "treated", "-o", str(out), "--object-mask", "pm",
                                       "--skeletons", "mito", "--with-mesh", "--reach", "1", "--contact-max", "0.5",
                                       "--geometry-as", "mito=mesh,granule=mesh", "--threads", "2"])
    assert result.exit_code == 0, result.output
    synthetic.check(out, 2)
