import json

import polars as pl
import pytest
from click.testing import CliRunner

from organella.cli import main
from organella.report.file import read_report
import numpy as np, tifffile
import organella
import dask
import shutil
import distributed


def run(*args):
    return CliRunner().invoke(main, [str(a) for a in args], catch_exceptions=False)


@pytest.fixture(scope="module")
def processed(object_folder, tmp_path_factory):
    out = tmp_path_factory.mktemp("cmd") / "report.parquet"
    result = run("process", object_folder.parent, "-o", out, "--object-mask", "cell", "--reach", "0.4", "--contact-max", "0.5", "--object-noun", "cell",
                 "--skeletons", "mito", "--with-mesh", "--geometry-as", "mito=ellipsoid")
    assert result.exit_code == 0, result.output
    return out


def test_process_writes_report_and_geometry(processed):
    rows, footer = read_report(processed)
    assert footer["organella_object_noun"] == "cell" and rows.filter(pl.col("row_type") == "object").height == 1
    object_row = rows.filter(pl.col("row_type") == "object").row(0, named=True)
    geometry = processed.with_name("report_meshes") / "cell_a" / "geometry.parquet"
    assert geometry.is_file() and object_row["mesh_geometry_file"].endswith("report_meshes/cell_a/geometry.parquet")
    assert pl.read_parquet(geometry).filter(pl.col("row_type") == "instance")["surface_kind"].unique().to_list() == ["ellipsoid"]


def test_mesh_writes_the_geometry_alone(object_folder, tmp_path):
    result = run("process", object_folder.parent, "-o", tmp_path / "g.parquet", "--geometry-only", "--object-mask", "cell", "--no-contacts")
    assert result.exit_code == 0, result.output
    assert (tmp_path / "g_meshes" / "cell_a" / "geometry.parquet").is_file() and not list(tmp_path.glob("*.parquet"))


def test_process_names_the_failed_object(tmp_path, object_folder, caplog):
    broken = tmp_path / "batch" / "x_broken"
    broken.mkdir(parents=True)
    tifffile.imwrite(broken / "x_cell_mask.tif", np.ones((4, 4, 4), np.uint8))
    result = CliRunner().invoke(main, ["process", str(broken.parent), "-o", str(tmp_path / "r.parquet"), "--reach", "1", "--contact-max", "0.5"])
    assert result.exit_code == 1 and "failed x_broken" in result.output and "Traceback" not in result.output
    assert "Traceback" not in caplog.text
    CliRunner().invoke(main, ["-v", "process", str(broken.parent), "-o", str(tmp_path / "r.parquet"), "--reach", "1", "--contact-max", "0.5"])
    assert "Traceback" in caplog.text


def test_process_prints_report_path_and_count(object_folder, tmp_path):
    out = tmp_path / "s.parquet"
    result = run("process", object_folder.parent, "-o", out, "--object-mask", "cell", "--reach", "0.4", "--contact-max", "0.5")
    assert f"Report written to {out}: 1 object, " in result.output


def test_version_is_printed():
    assert organella.__version__ in run("--version").output


def test_page_writes_standalone_file(tmp_path):
    result = run("page", tmp_path / "p.html")
    assert result.exit_code == 0 and (tmp_path / "p.html").read_text().startswith("<!DOCTYPE html>")
    assert result.output.strip() == str((tmp_path / "p.html").resolve())


def test_edit_amends_a_report(processed, tmp_path):
    copy = tmp_path / "copy.parquet"
    copy.write_bytes(processed.read_bytes())
    palette = tmp_path / "palette.json"
    palette.write_text(json.dumps({"mito": "#d62728"}))
    assert "1 structure(s) coloured" in run("edit", copy, "--colours", palette).output
    assert "description written" in run("edit", copy, "--description", "Credits.").output
    assert run("edit", copy).exit_code != 0
    rows, footer = read_report(copy)
    assert footer["organella_description"] == "Credits." and rows.filter(pl.col("entity_name") == "mito")["entity_colour"][0] == "#d62728"


def test_unknown_geometry_kind_is_refused(object_folder, tmp_path):
    result = CliRunner().invoke(main, ["process", str(object_folder.parent), "-o", str(tmp_path / "r.parquet"), "--geometry-as", "mito=blob"])
    assert result.exit_code != 0 and "no kind called 'blob'" in result.output


def test_dry_run_lists_objects(object_folder):
    result = run("dry-run", object_folder.parent)
    assert result.exit_code == 0
    for text in ("cell_a", "sample.tif", "labels  mito", "masks   cell, wall", "mask:cell", "1/1", "Pick the mask that bounds each object"):
        assert text in result.output, text
    assert "cell*" in run("dry-run", object_folder.parent, "--object-mask", "cell").output


def test_dry_run_fails_on_bad_object(tmp_path, object_folder):
    odd = tmp_path / "batch" / "odd"
    odd.mkdir(parents=True)
    tifffile.imwrite(odd / "o_a_mask.tif", np.ones((4, 4, 4), np.uint8))
    tifffile.imwrite(odd / "o_b_label.tif", np.ones((5, 4, 4), np.uint8))
    result = CliRunner().invoke(main, ["dry-run", str(odd.parent), "--object-mask", "zzz", "--voxel-size", "0.1,0.1,0.1"])
    assert result.exit_code == 1 and "structures differ in shape" in result.output and "no object mask named 'zzz'" in result.output
    assert "2 problem(s) found" in result.output


def test_dry_run_empty_folder_fails(tmp_path):
    (tmp_path / "nothing").mkdir()
    result = CliRunner().invoke(main, ["dry-run", str(tmp_path / "nothing")])
    assert result.exit_code == 1 and "No object folders found" in result.output


def test_threads_caps_dask_workers(object_folder, tmp_path, monkeypatch):
    seen = []
    real = dask.config.set
    monkeypatch.setattr("organella.cli.process.dask.config.set", lambda *a, **k: (seen.append(k), real(*a, **k))[1])
    assert run("process", object_folder.parent, "-o", tmp_path / "t.parquet", "--object-mask", "cell", "--threads", "2", "--reach", "0.4", "--contact-max", "0.5").exit_code == 0
    assert {"num_workers": 2} in seen


def refused(*args, says):
    """The command is a click error: exit code 2, the message on one or two lines, no traceback."""
    result = CliRunner().invoke(main, [str(a) for a in args])
    assert result.exit_code == 2 and says in result.output and "Traceback" not in result.output, result.output
    assert len(result.output.strip().splitlines()) <= 2 or "Usage:" in result.output
    return result


def test_voxel_size_must_be_numbers(object_folder, tmp_path):
    refused("dry-run", object_folder.parent, "--voxel-size", "0.1,abc,0.1", says="--voxel-size: expected positive numbers")
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--voxel-size", "0,0.1,0.1", says="got '0,0.1,0.1'")


def test_sigma_must_be_numbers(object_folder, tmp_path):
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--mesh-smooth-sigma", "abc", says="--mesh-smooth-sigma: expected a number")


def test_missing_group_folder_is_refused(tmp_path, object_folder):
    refused("dry-run", object_folder.parent.parent, "-p", "nothere", says=f"No folder 'nothere' under {object_folder.parent.parent} (found: ")
    refused("process", object_folder.parent.parent, "-o", tmp_path / "r.parquet", "-p", "nothere", says="No folder 'nothere'")


def test_dry_run_names_unreadable_image(tmp_path, object_folder):
    batch = tmp_path / "batch"
    shutil.copytree(object_folder, batch / "cell_a")
    (batch / "cell_a" / "notes.tif").write_bytes(b"")
    result = CliRunner().invoke(main, ["dry-run", str(batch)])
    assert result.exit_code == 1 and "Traceback" not in result.output
    assert "ERROR   notes.tif: cannot read its header" in result.output and "move it out of the folder" in result.output


def test_unreachable_scheduler_is_refused(object_folder, tmp_path, monkeypatch):

    def unreachable(address, **_):
        raise OSError(f"Timed out trying to connect to {address} after 30 s")
    monkeypatch.setattr(distributed, "Client", unreachable)
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--contact-max", "0.5", "--scheduler", "tcp://localhost:1", says="cannot reach a scheduler at tcp://localhost:1")


def test_merge_refuses_duplicate_and_input_output(processed, tmp_path):
    result = refused("merge", processed, processed, "-o", tmp_path / "m.parquet", says="cell_a is in both")
    assert "an object may be in only one report" in result.output
    copy = tmp_path / "copy.parquet"
    copy.write_bytes(processed.read_bytes())
    refused("merge", copy, "-o", copy, says="is also an input")
    assert copy.read_bytes() == processed.read_bytes()


def test_option_names_must_be_known_structures(object_folder, tmp_path):
    result = refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--skeletons", "nothere", says="--skeletons: no object has a structure named nothere")
    assert "Structures: cell, mito, wall" in result.output
    refused("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--baseline-exclude", "nothere", says="--baseline-exclude: no object has")


def test_mesh_reduction_must_be_in_zero_to_one(object_folder, tmp_path):
    for value in ("5", "-1"):
        assert CliRunner().invoke(main, ["process", str(object_folder.parent), "-o", str(tmp_path / "r.parquet"), "--mesh-target-reduction", value]).exit_code == 2


def test_label_map_without_entity_counts_labels(tmp_path):
    folder = tmp_path / "batch" / "x"
    folder.mkdir(parents=True)
    labels = np.zeros((4, 4, 4), np.uint8)
    labels[0], labels[1] = 1, 2
    for name in ("a_label", "b_label"):
        tifffile.imwrite(folder / f"x_{name}.tif", labels, resolution=(10, 10), metadata={"spacing": 0.1, "unit": "um"})
    tifffile.imwrite(folder / "x_m_mask.tif", (labels > 0).astype(np.uint8))
    (tmp_path / "map.json").write_text('{"1": "liver"}')
    result = CliRunner().invoke(main, ["process", str(folder.parent), "-o", str(tmp_path / "r.parquet"), "--voxel-size", "0.1,0.1,0.1", "--reach", "1", "--contact-max", "0.5",
                                       "--label-map", str(tmp_path / "map.json")])
    assert "there are 2 labelled structures (x_a, x_b)" in result.output and "Traceback" not in result.output


def test_cells_missing_store_says_so(tmp_path):
    refused("cells", tmp_path / "store.n5", tmp_path / "out", "--source", "em/x", "--entity", "m=labels/m", "--membrane", "labels/pm",
            "--seed", "labels/n", "--scale", "s0", says="No N5 or Zarr store at")


def test_unit_is_written_to_the_report_and_must_match_the_voxel_sizes(object_folder, tmp_path):
    out = tmp_path / "nm.parquet"
    assert run("process", object_folder.parent, "-o", out, "--object-mask", "cell", "--voxel-size", "100,100,100", "--unit", "nm", "--reach", "400", "--contact-max", "500").exit_code == 0
    assert read_report(out)[1]["organella_unit"] == "nm"
    # --unit alone says the run is in nm; the sizes read from the files are in um, and every cell says so
    result = run("process", object_folder.parent, "-o", tmp_path / "x.parquet", "--object-mask", "cell", "--unit", "nm", "--contact-max", "500")
    assert result.exit_code == 1 and "its voxel size is in um but the run is in nm" in result.output


def test_process_needs_a_contact_distance(object_folder, tmp_path):
    result = run("process", object_folder.parent, "-o", tmp_path / "r.parquet", "--object-mask", "cell")
    assert result.exit_code == 2 and "--contact-max is required" in result.output
    assert not (tmp_path / "r.parquet").exists()
    assert run("process", object_folder.parent, "-o", tmp_path / "n.parquet", "--object-mask", "cell", "--no-contacts").exit_code == 0


def test_contact_distance_is_not_needed_for_masks_alone(tmp_path):
    folder = tmp_path / "batch" / "x"
    folder.mkdir(parents=True)
    for name in ("a_mask", "b_mask"):
        tifffile.imwrite(folder / f"x_{name}.tif", np.ones((4, 4, 4), np.uint8))
    assert run("process", folder.parent, "-o", tmp_path / "r.parquet", "--object-mask", "x_a", "--voxel-size", "0.1,0.1,0.1").exit_code == 0


def test_dry_run_names_a_folder_with_two_files_for_one_structure(object_folder, tmp_path):
    import shutil
    folder = tmp_path / "batch" / "cell_x"
    shutil.copytree(object_folder, folder)
    cell = next(folder.glob("*cell*mask*"))
    shutil.copy(cell, cell.with_name(cell.name.replace("mask", "labels")))      # the structure now has a mask and a label file
    result = CliRunner().invoke(main, ["dry-run", str(tmp_path / "batch")])
    assert result.exit_code == 1 and "more than one file for 'cell'" in result.output and "cell_x" in result.output
    assert "Traceback" not in result.output


def test_geometry_only_and_no_instances_need_no_contact_max(object_folder, tmp_path):
    # contacts are pairs of instances: without instances there are none, and a geometry-only run has no report to put them in
    result = run("process", object_folder.parent, "-o", tmp_path / "g.parquet", "--geometry-only", "--object-mask", "cell")
    assert result.exit_code == 0, result.output
    result = run("process", object_folder.parent, "-o", tmp_path / "n.parquet", "--no-instances", "--object-mask", "cell", "--reach", "0.4")
    assert result.exit_code == 0, result.output
    assert "contact" not in read_report(tmp_path / "n.parquet")[0]["row_type"].unique().to_list()


def test_a_trailing_slash_in_a_group_path_is_not_part_of_the_object_id(object_folder, tmp_path):
    result = run("process", object_folder.parent.parent, "-p", f"{object_folder.parent.name}/", "-o", tmp_path / "r.parquet", "--object-mask", "cell", "--reach", "0.4", "--contact-max", "0.5")
    assert result.exit_code == 0, result.output
    assert read_report(tmp_path / "r.parquet")[0]["object_id"].unique().to_list() == [f"{object_folder.parent.name}-cell_a"]


def test_geometry_only_after_a_run_without_meshes_links_the_geometry_in_the_report(object_folder, tmp_path):
    out = tmp_path / "r.parquet"
    first = run("process", object_folder.parent, "-o", out, "--object-mask", "cell", "--reach", "0.4", "--contact-max", "0.5")
    assert first.exit_code == 0, first.output
    assert "mesh_geometry_file" not in read_report(out)[0].columns          # which is why the page offers no meshes
    again = run("process", object_folder.parent, "-o", out, "--geometry-only", "--object-mask", "cell", "--contact-max", "0.5")
    assert again.exit_code == 0 and "Linked the geometry of 1 objects" in again.output, again.output
    objects = read_report(out)[0].filter(pl.col("row_type") == "object")
    assert objects["mesh_geometry_file"].to_list() == ["r_meshes/cell_a/geometry.parquet"]
    assert (tmp_path / "r_meshes" / "cell_a" / "geometry.parquet").is_file()
