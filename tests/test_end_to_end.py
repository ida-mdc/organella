"""The command line on the two synthetic batches (``tests/synthetic.py``): every number in the report against the arrays
the batch was made from. CI's install job runs the same check on the installed wheel."""
import polars as pl
import pytest
from click.testing import CliRunner
from polars.testing import assert_frame_equal

import synthetic
import json
from organella.cli import main
from organella.report.file import read_report


@pytest.mark.parametrize("dimension", ["2d", "3d"])
def test_synthetic_batch_matches_its_arrays_and_every_column_is_compared(synthetic_reports, dimension):
    """Every number the check compares is worked out again from the arrays (tests/synthetic.py), and every column of the report that holds
    a value is one of them: a column added to the report without a check on it fails here."""
    compared = synthetic.check(synthetic_reports[dimension], int(dimension[0])).seen
    rows = pl.read_parquet(synthetic_reports[dimension])
    unchecked = {(kind, column) for kind in rows["row_type"].unique() for column in rows.columns
                 if rows.filter(pl.col("row_type") == kind)[column].null_count() < rows.filter(pl.col("row_type") == kind).height
                 and (kind, column) not in compared}
    assert not unchecked, f"in the report, and not compared with the arrays: {sorted(unchecked)}"


def test_plane_in_pixels_volume_in_voxels(synthetic_reports):

    said = {d: json.loads(read_report(synthetic_reports[d])[1]["organella_column_descriptions"]) for d in ("2d", "3d")}
    assert "image" in said["2d"]["instance_centroid_y"] and "pixel" in said["2d"]["distance"]
    assert "volume" in said["3d"]["instance_centroid_y"] and "voxel" in said["3d"]["distance"]


def test_report_ignores_thread_count(synthetic_reports, tmp_path):
    """The same batch measured on one thread and on four: the same numbers."""
    batch = synthetic_reports["3d"].parent / "batch"
    frames = []
    for threads in ("1", "4"):
        out = tmp_path / f"threads{threads}.parquet"
        result = CliRunner().invoke(main, ["process", str(batch), "-p", "control", "-p", "treated", "-o", str(out), "--object-mask", "pm",
                                           "--skeletons", "mito", "--reach", "1", "--contact-max", "0.5", "--threads", threads])
        assert result.exit_code == 0, result.output
        frames.append(read_report(out)[0].drop("mesh_geometry_file", strict=False).sort("object_id", maintain_order=True))
    assert_frame_equal(frames[0], frames[1], check_exact=False, rel_tol=1e-9)
