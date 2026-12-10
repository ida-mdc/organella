import json

import dask

import numpy as np
import pytest
import zarr
from click.testing import CliRunner

from organella.cli import main
from organella.report.file import read_report
from polars.testing import assert_frame_equal
import sys

distributed = pytest.importorskip("distributed")
from distributed import Client, LocalCluster  # after the skip: a missing distributed skips this file


def make_cell(tmp_path):
    root = zarr.open_group(tmp_path / "cell.zarr", mode="w")
    labels = np.zeros((16, 24, 24), np.uint16)
    labels[2:7, 3:9, 3:9] = 4
    labels[9:14, 12:19, 12:19] = 5
    array = root.create_array("labels/mito/s1", data=labels, chunks=(8, 12, 12))
    array.attrs["transform"] = {"axes": ["z", "y", "x"], "scale": [20.0, 10.0, 10.0], "units": ["nm", "nm", "nm"]}
    mask = root.create_array("labels/cell/s1", data=np.ones((16, 24, 24), np.uint16), chunks=(8, 12, 12))
    mask.attrs["transform"] = {"axes": ["z", "y", "x"], "scale": [20.0, 10.0, 10.0], "units": ["nm", "nm", "nm"]}
    folder = tmp_path / "cells" / "cell_a"
    folder.mkdir(parents=True)
    (folder / "source.json").write_text(json.dumps({
        "store": str(tmp_path / "cell.zarr"), "scale": "s1", "crop": ":,:,:",
        "entities": {"mito": {"array": "labels/mito", "kind": "label"}, "cell": "labels/cell"},
        "masks": ["cell"], "object_mask": "cell"}))
    return folder / "source.json"


def test_distributed_run_matches_threads(tmp_path):
    """The chunks go to worker processes, which read the store themselves; what comes back is the same report."""

    manifest = make_cell(tmp_path)
    options = ["--with-mesh", "--object-noun", "cell", "--chunk-edge", "12", "--reach", "0.05", "--contact-max", "0.5", "--mesh-workers", "0"]
    threads = CliRunner().invoke(main, ["process", str(manifest), "-o", str(tmp_path / "threads.parquet"), "--mesh-dir", str(tmp_path / "m1"), *options])
    assert threads.exit_code == 0, threads.output
    with LocalCluster(n_workers=2, threads_per_worker=1, dashboard_address=None) as cluster, Client(cluster):
        cluster_run = CliRunner().invoke(main, ["process", str(manifest), "-o", str(tmp_path / "cluster.parquet"), "--mesh-dir", str(tmp_path / "m2"),
                                                "--scheduler", cluster.scheduler_address, *options])
        assert cluster_run.exit_code == 0, cluster_run.output
        assert "running on 2 worker(s)" in cluster_run.output
    a, b = read_report(tmp_path / "threads.parquet")[0], read_report(tmp_path / "cluster.parquet")[0]
    columns = [c for c in a.columns if c in b.columns and c != "mesh_geometry_file"]
    keys = [c for c in ("object_id", "row_type", "entity_name", "instance_label", "contact_label_a", "contact_label_b", "distance_label",
                        "distance_target", "baseline_target") if c in columns]
    assert_frame_equal(a.select(columns).sort(keys), b.select(columns).sort(keys), check_exact=False, rel_tol=1e-9)
    assert (tmp_path / "m2" / "cell_a" / "geometry.parquet").is_file()


def test_scheduler_names_missing_distributed(monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "distributed", None)
    result = CliRunner().invoke(main, ["process", str(make_cell(tmp_path)), "-o", str(tmp_path / "x.parquet"), "--contact-max", "0.5", "--scheduler", "tcp://127.0.0.1:1"])
    assert result.exit_code != 0 and "uv sync --extra distributed" in result.output


@pytest.mark.parametrize("workers, memory, spread", [(3, "4GB", False), (2, "500MB", True)])
def test_cells_go_to_the_cluster_as_tasks_or_as_graphs_by_what_a_worker_can_hold(tmp_path, caplog, workers, memory, spread):
    """Two cells: each is a task where a worker can hold it, a graph over all the workers where one cannot. The report is the same either way."""

    import logging
    first = make_cell(tmp_path)
    second = first.parent.parent / "cell_b"
    second.mkdir()
    (second / "source.json").write_text(first.read_text())
    options = ["--with-mesh", "--object-noun", "cell", "--chunk-edge", "12", "--reach", "0.05", "--contact-max", "0.5"]
    threads = CliRunner().invoke(main, ["process", str(first.parent.parent), "-o", str(tmp_path / "threads.parquet"), "--mesh-dir", str(tmp_path / "m1"), *options, "--cells", "1"])
    assert threads.exit_code == 0, threads.output
    # The limit is only a number for the run to read (what a worker can hold). A worker process of numpy, scipy and pyarrow is itself a few
    # hundred MB, so with the limit this small dask would pause it at 80% before it took a task, and the run would wait for it for ever.
    no_pausing = {"distributed.worker.memory.pause": False, "distributed.worker.memory.terminate": False,
                  "distributed.worker.memory.target": False, "distributed.worker.memory.spill": False}
    with dask.config.set(no_pausing), LocalCluster(n_workers=workers, threads_per_worker=1, memory_limit=memory, dashboard_address=None) as cluster, Client(cluster), caplog.at_level(logging.INFO, logger="organella.run.process"):
        run = CliRunner().invoke(main, ["process", str(first.parent.parent), "-o", str(tmp_path / "cluster.parquet"), "--mesh-dir", str(tmp_path / "m2"),
                                        "--scheduler", cluster.scheduler_address, *options])
    assert run.exit_code == 0, run.output
    assert ("spread over the cluster" in caplog.text) is spread, caplog.text
    a, b = read_report(tmp_path / "threads.parquet")[0], read_report(tmp_path / "cluster.parquet")[0]
    columns = [c for c in a.columns if c in b.columns and c != "mesh_geometry_file"]
    keys = [c for c in ("object_id", "row_type", "entity_name", "instance_label", "contact_label_a", "contact_label_b", "distance_label",
                        "distance_target", "baseline_target") if c in columns]
    assert sorted(b["object_id"].unique()) == ["cell_a", "cell_b"]
    assert_frame_equal(a.select(columns).sort(keys), b.select(columns).sort(keys), check_exact=False, rel_tol=1e-9)
    assert all((tmp_path / "m2" / name / "geometry.parquet").is_file() for name in ("cell_a", "cell_b"))


def test_which_cells_are_spread_over_a_cluster():
    from organella.core.settings import Settings
    from organella.core.source import SampleRef
    from organella.run.process import spread_over_cluster
    store = SampleRef("a", lambda: None, workers_read=True)           # type: ignore[arg-type, return-value]
    tiff = SampleRef("b", lambda: None)                               # type: ignore[arg-type, return-value]
    with_reach, without = Settings(reach=1.0), Settings()
    decide = lambda ref, settings=with_reach, memory=None: spread_over_cluster(ref, settings, None, memory)
    assert not decide(store) and not decide(store, memory=10**15)     # fits a worker (or none is known yet): one task, which measured faster than a graph
    assert decide(store, memory=1)                                    # too big for a worker's memory: spread
    assert not decide(store, without, 1) and not decide(tiff, memory=1)   # no reach: no chunks to send; a TIFF cell would travel in the graph


def test_skeletons_may_name_a_structure_of_cells_that_are_manifests(tmp_path):
    """The names of a folder of TIFFs are read from their headers; a folder of manifests has none to read, and is not refused for it."""
    first = make_cell(tmp_path)
    run = CliRunner().invoke(main, ["process", str(first.parent.parent), "-o", str(tmp_path / "r.parquet"), "--object-noun", "cell", "--contact-max", "0.5",
                                    "--skeletons", "mito"])
    assert run.exit_code == 0, run.output
