import json

import pytest

import numpy as np
import polars as pl
import pytest
import tifffile
from scipy import ndimage

from conftest import VOXEL_UM
from organella.run.process import process
from organella.core.settings import Settings
from organella.plugins.registry import measurements
from organella.run.sink import ParquetSink
from organella.plugins.sources import FolderSource
import shutil
from organella.run.geometry import GeometryWriter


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
    failures = process(FolderSource(object_folder.parent, object_mask="cell"), measurements(),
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
    failures = process(FolderSource(parent, object_mask="cell"), measurements(), ParquetSink(report), Settings(reach=0.4),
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
    failures = process(FolderSource(batch, object_mask="cell"), measurements(), ParquetSink(out), Settings(reach=0.4))
    assert list(failures) == ["a_broken"] and "voxel size" in failures["a_broken"]
    assert pl.read_parquet(out)["object_id"].unique().to_list() == ["z_good"]
    (tmp_path / "empty").mkdir()
    nothing = process(FolderSource(tmp_path / "empty"), measurements(), ParquetSink(tmp_path / "none.parquet"), Settings())
    assert nothing and not (tmp_path / "none.parquet").exists()      # nothing to measure is a failure too


def test_registry_lists_the_measurements_and_kinds_of_source(tmp_path):
    from organella.plugins.registry import measurements, open_source, source_kinds
    from organella.plugins.sources import FolderSource, StoreSource
    assert [m.NAME for m in measurements()] == ["statistics", "distances"] and [m.NAME for m in measurements(("statistics",))] == ["statistics"]
    with pytest.raises(ValueError, match="no measurement called nothing"):
        measurements(("nothing",))
    assert source_kinds()[-2:] == [StoreSource, FolderSource]
    assert isinstance(open_source(tmp_path), FolderSource)


def test_a_registered_measurement_is_taken_by_name(monkeypatch):
    from organella.plugins import registry

    class Mine:
        NAME = "mine"

        def measure(self, sample, settings, shared):
            return {}
    monkeypatch.setattr(registry, "registered", lambda group: [Mine] if group == registry.MEASUREMENTS_GROUP else [])
    assert [m.NAME for m in registry.measurements()] == ["statistics", "distances", "mine"]
