import json

import polars as pl
import pytest
from click.testing import CliRunner

from organella.cli import main
from organella.view.report.file import read_report


def run(*args):
    return CliRunner().invoke(main, [str(a) for a in args], catch_exceptions=False)


@pytest.fixture(scope="module")
def processed(object_folder, tmp_path_factory):
    out = tmp_path_factory.mktemp("cmd") / "report.parquet"
    result = run("process", object_folder.parent, "-o", out, "--object-mask", "cell", "--reach-um", "0.4", "--object-noun", "cell",
                 "--skeletons", "mito", "--with-mesh", "--geometry-as", "mito=ellipsoid")
    assert result.exit_code == 0, result.output
    return out


def test_process_writes_the_report_and_with_mesh_the_geometry_beside_it(processed):
    rows, footer = read_report(processed)
    assert footer["organella_object_noun"] == "cell" and rows.filter(pl.col("row_type") == "object").height == 1
    object_row = rows.filter(pl.col("row_type") == "object").row(0, named=True)
    geometry = processed.with_name("report_meshes") / "cell_a" / "geometry.parquet"
    assert geometry.is_file() and object_row["mesh_geometry_file"].endswith("report_meshes/cell_a/geometry.parquet")
    assert pl.read_parquet(geometry).filter(pl.col("row_type") == "instance")["surface_kind"].unique().to_list() == ["ellipsoid"]


def test_mesh_writes_the_geometry_alone(object_folder, tmp_path):
    result = run("mesh", object_folder.parent, "-o", tmp_path / "g", "--object-mask", "cell", "--no-contacts")
    assert result.exit_code == 0, result.output
    assert (tmp_path / "g" / "cell_a" / "geometry.parquet").is_file() and not list(tmp_path.glob("*.parquet"))


def test_process_exits_non_zero_and_says_which_object_failed(tmp_path, object_folder, caplog):
    broken = tmp_path / "batch" / "x_broken"
    broken.mkdir(parents=True)
    import numpy as np, tifffile
    tifffile.imwrite(broken / "x_cell_mask.tif", np.ones((4, 4, 4), np.uint8))
    result = CliRunner().invoke(main, ["process", str(broken.parent), "-o", str(tmp_path / "r.parquet")])
    assert result.exit_code == 1 and "failed x_broken" in result.output and "Traceback" not in result.output
    assert "Traceback" not in caplog.text
    CliRunner().invoke(main, ["-v", "process", str(broken.parent), "-o", str(tmp_path / "r.parquet")])
    assert "Traceback" in caplog.text


def test_process_prints_where_the_report_is_and_how_many_objects_it_holds(object_folder, tmp_path):
    out = tmp_path / "s.parquet"
    result = run("process", object_folder.parent, "-o", out, "--object-mask", "cell", "--reach-um", "0.4")
    assert f"Report written to {out}: 1 object, " in result.output


def test_version_is_printed():
    import organella
    assert organella.__version__ in run("--version").output


def test_page_writes_the_standalone_page_and_prints_where(tmp_path):
    result = run("page", tmp_path / "p.html")
    assert result.exit_code == 0 and (tmp_path / "p.html").read_text().startswith("<!DOCTYPE html>")
    assert result.output.strip() == str((tmp_path / "p.html").resolve())


def test_colours_and_describe_amend_a_report_without_measuring(processed, tmp_path):
    copy = tmp_path / "copy.parquet"
    copy.write_bytes(processed.read_bytes())
    palette = tmp_path / "palette.json"
    palette.write_text(json.dumps({"mito": "#d62728"}))
    assert "1 structure(s) coloured" in run("colours", copy, palette).output
    assert "description written" in run("describe", copy, "Credits.").output
    rows, footer = read_report(copy)
    assert footer["organella_description"] == "Credits." and rows.filter(pl.col("entity_name") == "mito")["entity_colour"][0] == "#d62728"


def test_a_geometry_choice_that_is_not_one_is_refused_with_the_kinds_there_are(object_folder, tmp_path):
    result = CliRunner().invoke(main, ["process", str(object_folder.parent), "-o", str(tmp_path / "r.parquet"), "--geometry-as", "mito=blob"])
    assert result.exit_code != 0 and "no kind called 'blob'" in result.output


def test_dry_run_lists_what_would_be_analysed_from_headers_and_exits_zero(object_folder):
    result = run("dry-run", object_folder.parent)
    assert result.exit_code == 0
    for text in ("cell_a", "sample.tif", "labels  mito", "masks   cell, wall", "mask:cell", "1/1", "Pick the mask that bounds each object"):
        assert text in result.output, text
    assert "cell*" in run("dry-run", object_folder.parent, "--object-mask", "cell").output


def test_dry_run_exits_one_for_an_object_that_cannot_be_analysed_and_says_why(tmp_path, object_folder):
    import numpy as np, tifffile
    odd = tmp_path / "batch" / "odd"
    odd.mkdir(parents=True)
    tifffile.imwrite(odd / "o_a_mask.tif", np.ones((4, 4, 4), np.uint8))
    tifffile.imwrite(odd / "o_b_label.tif", np.ones((5, 4, 4), np.uint8))
    result = CliRunner().invoke(main, ["dry-run", str(odd.parent), "--object-mask", "zzz", "--voxel-size-um", "0.1,0.1,0.1"])
    assert result.exit_code == 1 and "structures differ in shape" in result.output and "no object mask named 'zzz'" in result.output
    assert "2 problem(s) found" in result.output


def test_dry_run_of_an_empty_folder_exits_one(tmp_path):
    (tmp_path / "nothing").mkdir()
    result = CliRunner().invoke(main, ["dry-run", str(tmp_path / "nothing")])
    assert result.exit_code == 1 and "No object folders found" in result.output


def test_threads_caps_the_workers_dask_uses_for_the_run(object_folder, tmp_path, monkeypatch):
    import dask
    seen = []
    real = dask.config.set
    monkeypatch.setattr("organella.cli.process.dask.config.set", lambda *a, **k: (seen.append(k), real(*a, **k))[1])
    assert run("process", object_folder.parent, "-o", tmp_path / "t.parquet", "--object-mask", "cell", "--threads", "2", "--reach-um", "0.4").exit_code == 0
    assert {"num_workers": 2} in seen


def refused(*args, says):
    """The command is a click error: exit code 2, the message on one or two lines, no traceback."""
    result = CliRunner().invoke(main, [str(a) for a in args])
    assert result.exit_code == 2 and says in result.output and "Traceback" not in result.output, result.output
    assert len(result.output.strip().splitlines()) <= 2 or "Usage:" in result.output
    return result


def test_a_voxel_size_that_is_not_numbers_is_refused(object_folder, tmp_path):
    refused("dry-run", object_folder.parent, "--voxel-size-um", "0.1,abc,0.1", says="--voxel-size-um: expected positive numbers")
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--voxel-size-um", "0,0.1,0.1", says="got '0,0.1,0.1'")


def test_a_smoothing_sigma_that_is_not_numbers_is_refused(object_folder, tmp_path):
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--mesh-smooth-sigma", "abc", says="--mesh-smooth-sigma: expected a number")


def test_a_group_folder_that_does_not_exist_is_refused_with_the_folders_there_are(tmp_path, object_folder):
    refused("dry-run", object_folder.parent.parent, "-p", "nothere", says=f"No folder 'nothere' under {object_folder.parent.parent} (found: ")
    refused("process", object_folder.parent.parent, "-o", tmp_path / "r.parquet", "-p", "nothere", says="No folder 'nothere'")


def test_dry_run_names_an_unreadable_image_and_says_to_move_it_out(tmp_path, object_folder):
    import shutil
    batch = tmp_path / "batch"
    shutil.copytree(object_folder, batch / "cell_a")
    (batch / "cell_a" / "notes.tif").write_bytes(b"")
    result = CliRunner().invoke(main, ["dry-run", str(batch)])
    assert result.exit_code == 1 and "Traceback" not in result.output
    assert "ERROR   notes.tif: cannot read its header" in result.output and "move it out of the folder" in result.output


def test_a_scheduler_that_cannot_be_reached_is_refused(object_folder, tmp_path, monkeypatch):
    import distributed

    def unreachable(address, **_):
        raise OSError(f"Timed out trying to connect to {address} after 30 s")
    monkeypatch.setattr(distributed, "Client", unreachable)
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--scheduler", "tcp://localhost:1", says="cannot reach a scheduler at tcp://localhost:1")


def test_merge_refuses_an_object_in_two_reports_and_an_output_that_is_an_input(processed, tmp_path):
    result = refused("merge", processed, processed, "-o", tmp_path / "m.parquet", says="cell_a is in both")
    assert "an object may be in only one report" in result.output
    copy = tmp_path / "copy.parquet"
    copy.write_bytes(processed.read_bytes())
    refused("merge", copy, "-o", copy, says="is also an input")
    assert copy.read_bytes() == processed.read_bytes()


def test_skeletons_and_baseline_exclude_must_name_a_structure_the_objects_have(object_folder, tmp_path):
    result = refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--skeletons", "nothere", says="--skeletons: no object has a structure named nothere")
    assert "Structures: cell, mito, wall" in result.output
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--baseline-exclude", "nothere", says="--baseline-exclude: no object has")


def test_a_mesh_target_reduction_outside_zero_to_one_is_refused(object_folder, tmp_path):
    for value in ("5", "-1"):
        assert CliRunner().invoke(main, ["process", str(object_folder.parent), "-o", str(tmp_path / "r.parquet"), "--mesh-target-reduction", value]).exit_code == 2


def test_a_label_map_without_an_entity_counts_only_the_labelled_structures(tmp_path):
    import numpy as np, tifffile
    folder = tmp_path / "batch" / "x"
    folder.mkdir(parents=True)
    labels = np.zeros((4, 4, 4), np.uint8)
    labels[0], labels[1] = 1, 2
    for name in ("a_label", "b_label"):
        tifffile.imwrite(folder / f"x_{name}.tif", labels, resolution=(10, 10), metadata={"spacing": 0.1, "unit": "um"})
    tifffile.imwrite(folder / "x_m_mask.tif", (labels > 0).astype(np.uint8))
    (tmp_path / "map.json").write_text('{"1": "liver"}')
    result = CliRunner().invoke(main, ["process", str(folder.parent), "-o", str(tmp_path / "r.parquet"), "--voxel-size-um", "0.1,0.1,0.1",
                                       "--label-map", str(tmp_path / "map.json")])
    assert "there are 2 labelled structures (x_a, x_b)" in result.output and "Traceback" not in result.output


def test_cells_of_a_store_that_does_not_exist_says_so(tmp_path):
    refused("cells", tmp_path / "store.n5", tmp_path / "out", "--source", "em/x", "--entity", "m=labels/m", "--membrane", "labels/pm",
            "--seed", "labels/n", "--scale", "s0", says="No N5 or Zarr store at")
