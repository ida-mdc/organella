"""The parts of the command line and the plug-in registry that the larger tests walk past: bad input, empty folders, broken plug-ins."""
import json
import logging

import click
import pytest
from click.testing import CliRunner

from organella.cli import main
from organella.cli.colours import colours_from_file, read_colours
from organella.plugins import registry


def test_a_colour_file_that_is_not_json_an_object_or_hex_is_refused(tmp_path):
    bad = tmp_path / "colours.json"
    bad.write_text("{not json")
    with pytest.raises(ValueError, match="is not JSON"):
        colours_from_file(bad)
    bad.write_text('["#fff"]')
    with pytest.raises(ValueError, match="should hold an object"):
        colours_from_file(bad)
    bad.write_text(json.dumps({"mito": "red"}))
    with pytest.raises(ValueError, match="'mito' is 'red'"):
        colours_from_file(bad)
    bad.write_text(json.dumps({"mito": "#d62728", "er": 5}))
    with pytest.raises(ValueError, match="'er' is 5"):
        colours_from_file(bad)


def test_the_command_line_turns_a_bad_colour_file_into_a_usage_error_and_no_file_into_no_colours(tmp_path):
    bad = tmp_path / "colours.json"
    bad.write_text("{")
    assert read_colours(None) == {}
    with pytest.raises(click.ClickException, match="is not JSON"):
        read_colours(bad)


def test_pyramids_improves_finished_geometry_and_says_so_for_each_object(object_folder, tmp_path):
    report = tmp_path / "r.parquet"
    result = CliRunner().invoke(main, ["process", str(object_folder.parent), "-o", str(report), "--object-mask", "cell", "--with-mesh",
                                       "--no-contacts", "--object-noun", "cell"])
    assert result.exit_code == 0, result.output
    result = CliRunner().invoke(main, ["pyramids", str(tmp_path / "r_meshes")])
    assert result.exit_code == 0, result.output
    assert "cell_a: " in result.output and "tileset(s) got merged levels" in result.output


def test_pyramids_check_lists_what_is_wrong_and_changes_nothing(object_folder, tmp_path):
    report = tmp_path / "r.parquet"
    CliRunner().invoke(main, ["process", str(object_folder.parent), "-o", str(report), "--object-mask", "cell", "--with-mesh",
                              "--no-contacts", "--object-noun", "cell"])
    before = sorted((p, p.read_bytes()) for p in (tmp_path / "r_meshes").rglob("*") if p.is_file())
    result = CliRunner().invoke(main, ["pyramids", "--check", str(tmp_path / "r_meshes")])
    assert result.exit_code == 0 and "0 problem(s)" in result.output
    assert before == sorted((p, p.read_bytes()) for p in (tmp_path / "r_meshes").rglob("*") if p.is_file())


def test_pyramids_names_the_problem_when_a_folder_holds_no_geometry(tmp_path):
    (tmp_path / "empty").mkdir()
    result = CliRunner().invoke(main, ["pyramids", str(tmp_path / "empty")])
    assert result.exit_code != 0 and "No geometry.parquet" in result.output


def test_a_plugin_that_fails_to_load_is_logged_and_the_rest_still_run(monkeypatch, caplog):
    class Broken:
        name = "broken"

        def load(self):
            raise ImportError("no such module")

    class Working:
        name = "working"

        def load(self):
            return lambda: ["a kind"]

    monkeypatch.setattr(registry.importlib.metadata, "entry_points", lambda group: [Broken(), Working()])
    with caplog.at_level(logging.ERROR):
        assert registry.registered("organella.metrics") == ["a kind"]
    assert "could not load organella.metrics plugin 'broken': no such module" in caplog.text


def test_an_unknown_metric_to_leave_out_and_a_path_no_source_reads_are_errors(tmp_path, monkeypatch):
    with pytest.raises(ValueError, match="no metric called nonsense"):
        registry.metrics(without=["nonsense"])
    (tmp_path / "x.txt").write_text("nothing")
    monkeypatch.setattr(registry, "source_kinds", lambda: [])       # the folder kind accepts anything, so it takes a world without kinds
    with pytest.raises(ValueError, match="no kind of source reads"):
        registry.open_source(tmp_path / "x.txt")
