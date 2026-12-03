import json
import shutil

import numpy as np
import polars as pl
import pytest
import tifffile
from conftest import VOXEL_UM
from scipy import ndimage

from organella.core.settings import Settings
from organella.geometry.writer import GeometryWriter
from organella.plugins.registry import metrics
from organella.plugins.sources import FolderSource
from organella.report.sink import ParquetSink
from organella.run.process import process


@pytest.fixture(scope="module")
def report(report_path) -> pl.DataFrame:
    return pl.read_parquet(report_path)


def rows(report, row_type):
    return report.filter(pl.col("row_type") == row_type)


def test_voxel_size_is_read_from_the_file(report):
    row = rows(report, "object").row(0, named=True)
    assert (row["pixel_size_z"], row["pixel_size_y"], row["pixel_size_x"]) == pytest.approx(VOXEL_UM)


def test_instance_volumes_match_voxel_counts(report, arrays):
    got = rows(report, "instance").sort("instance_label")
    ids, counts = np.unique(arrays["mito"][arrays["mito"] > 0], return_counts=True)
    assert got["instance_label"].to_list() == ids.tolist()
    assert got["instance_volume"].to_numpy() == pytest.approx(counts * np.prod(VOXEL_UM))


def test_distances_match_transform_up_to_reach(report, arrays):
    reach = 0.4
    exact = ndimage.distance_transform_edt(arrays["wall"] == 0, sampling=VOXEL_UM)
    got = rows(report, "distance").filter(pl.col("distance_target") == "wall").sort("distance_label")
    expected = [min(exact[arrays["mito"] == i].min(), reach) for i in got["distance_label"]]
    assert got["distance"].to_numpy() == pytest.approx(expected, abs=1e-5)
    far = rows(report, "distance").filter(pl.col("distance") >= reach)
    assert far.height and far["distance_beyond_reach"].all()      # and a distance that hit the reach says so


def test_baseline_excludes_the_target(report, arrays):
    baseline = rows(report, "baseline").filter(pl.col("baseline_target") == "wall")
    inside_wall = int(((arrays["wall"] > 0) & (arrays["cell"] > 0)).sum())
    assert baseline["baseline_voxels"][0] == int(arrays["cell"].sum()) - inside_wall
    assert sum(json.loads(baseline["baseline_hist_counts"][0])) == baseline["baseline_voxels"][0]


def test_reach_wider_than_chunk_is_refused(object_folder, tmp_path):
    failures = process(FolderSource(object_folder.parent, object_mask="cell"), metrics(),
                       ParquetSink(tmp_path / "x.parquet"), Settings(reach=3.0, chunk_edge=24))
    assert "does not fit" in failures["cell_a"]


def test_no_column_has_null_type(report_path):
    """DuckDB-WASM cannot skip through a Null-typed column once a file has more than a few rows."""
    assert [c for c, t in pl.read_parquet_schema(report_path).items() if t == pl.Null] == []


def test_masks_alone_are_measured_with_geometry(tmp_path, object_folder):
    """No labelled structure means no instance, distance or contact rows: frames with columns and no rows."""

    parent = tmp_path / "batch"
    shutil.copytree(object_folder, parent / "cell_m")
    (parent / "cell_m" / "sample_mito_label.tif").unlink()
    report = tmp_path / "masks.parquet"
    failures = process(FolderSource(parent, object_mask="cell"), metrics(), ParquetSink(report), Settings(reach=0.4),
                       GeometryWriter(tmp_path / "meshes"))
    assert failures == {}
    rows = pl.read_parquet(report)
    assert set(rows["row_type"]) >= {"object", "entity"} and rows.filter(pl.col("row_type") == "object")["mesh_geometry_file"][0]


def test_unopenable_sample_fails_alone(tmp_path, object_folder):
    batch = tmp_path / "batch"
    (batch / "a_broken").mkdir(parents=True)
    tifffile.imwrite(batch / "a_broken" / "x_cell_mask.tif", np.ones((4, 4, 4), np.uint8))
    (batch / "z_good").symlink_to(object_folder)
    out = tmp_path / "r.parquet"
    failures = process(FolderSource(batch, object_mask="cell"), metrics(), ParquetSink(out), Settings(reach=0.4))
    assert list(failures) == ["a_broken"] and "voxel size" in failures["a_broken"]
    assert pl.read_parquet(out)["object_id"].unique().to_list() == ["z_good"]
    (tmp_path / "empty").mkdir()
    nothing = process(FolderSource(tmp_path / "empty"), metrics(), ParquetSink(tmp_path / "none.parquet"), Settings())
    assert nothing and not (tmp_path / "none.parquet").exists()      # nothing to measure is a failure too


def test_dead_mesh_workers_stop_the_run_instead_of_failing_every_sample():
    from organella.core.source import SampleRef
    from organella.geometry.workers import WorkersFailed

    def die():
        raise WorkersFailed("the meshing worker processes stopped")

    class Source:
        def samples(self):
            return [SampleRef("a", die), SampleRef("b", die)]

    with pytest.raises(WorkersFailed):
        process(Source(), [], None, Settings())


def test_a_misordered_metric_set_is_one_error_before_any_sample_is_opened():
    from organella.core.source import SampleRef
    opened = []

    class Source:
        def samples(self):
            return [SampleRef("a", lambda: opened.append("a"))]

    with pytest.raises(ValueError, match="needs"):
        process(Source(), list(reversed(metrics())), None, Settings())
    assert opened == []


def test_a_failed_samples_traceback_is_written_to_the_failure_log(tmp_path):
    from organella.core.source import SampleRef

    def broken():
        raise KeyError("no such thing")

    class Source:
        def samples(self):
            return [SampleRef("a", broken)]

    log = tmp_path / "run_failures.log"
    failures = process(Source(), metrics(), None, Settings(), failure_log=log)
    assert failures == {"a": "KeyError: 'no such thing'"}
    assert "== a" in log.read_text() and "in broken" in log.read_text()


def _joined(first, second):
    from organella.core import RowType
    from organella.run.measure import _added

    class Named:
        NAME = "second"

    return _added(first, second, RowType.INSTANCE, Named)


def _instances(labels, **columns):
    from organella.core.rows import instance_columns
    return instance_columns("mito", pl.Series(labels), **columns)


def test_columns_join_on_the_instance_keys():
    both = _joined(_instances([1, 2], a=[1.0, 2.0]), _instances([2, 1], b=[20.0, 10.0]))
    assert both["b"].to_list() == [10.0, 20.0]


def test_a_metric_cannot_write_rows_for_instances_that_are_not_there():
    with pytest.raises(ValueError, match="dropped"):
        _joined(_instances([1, 2], a=[1.0, 2.0]), _instances([1, 3], b=[1.0, 3.0]))


def test_a_metric_cannot_write_two_rows_for_one_instance():
    with pytest.raises(ValueError, match="more than one"):
        _joined(_instances([1, 2], a=[1.0, 2.0]), _instances([1, 1], b=[1.0, 2.0]))


def _plugin_metric(columns):
    from organella.core import RowType
    from organella.core.contracts import Result

    class Mine:
        NAME, NEEDS, PROVIDES, ROWS = "mine", (), (), (RowType.OBJECT,)
        COLUMNS = columns

    return Mine, Result({RowType.OBJECT: pl.DataFrame({"my_count": [1], "size_x": [2]})})


def test_a_metric_cannot_write_a_column_nobody_describes():
    from organella.run.measure import _check_result
    mine, result = _plugin_metric({})
    with pytest.raises(ValueError, match="my_count without saying what it means"):
        _check_result(mine, result)
    mine, result = _plugin_metric({"my_count": "How many of something."})
    _check_result(mine, result)      # size_x is a built-in column and needs no words of its own
