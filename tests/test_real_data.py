"""The command line on real public data (tests/data/README.md) against reports the code before the readability
refactor wrote: a regression that only shows on real arrays, or in an option no synthetic test passes, changes a number here."""
import json

import pytest
from click.testing import CliRunner

import real_compare as rc
from organella.cli import main


def _measure(name, tmp_path, threads=None):
    result = CliRunner().invoke(main, rc.arguments(name, tmp_path / f"{name}.parquet", threads))
    assert result.exit_code == 0, result.output
    return rc.canonical(tmp_path / f"{name}.parquet", name)


@pytest.mark.parametrize("name", ["3d", "2d"])
def test_real_data_matches_expected_report(name, tmp_path):
    rows, geometry = _measure(name, tmp_path)
    want_rows, want_geometry = rc.expected(name)
    assert rc.differences(want_rows, rows, "report") == []
    assert rc.differences(want_geometry, geometry, "geometry") == []


def test_report_ignores_thread_count(tmp_path):
    for folder in ("one", "many"):
        (tmp_path / folder).mkdir()
    one, many = _measure("3d", tmp_path / "one", 1), _measure("3d", tmp_path / "many", 4)
    assert rc.differences(one[0], many[0], "report") == [] and rc.differences(one[1], many[1], "geometry") == []


@pytest.mark.parametrize("command", ["process", "cells"])
def test_command_options_are_unchanged(command):
    """The option names of `process` and `cells` against the list in cli_options.json, so that removing or renaming one, which breaks a user's script, fails here. Adding one means adding it to the list."""
    want = json.loads((rc.DATA / "cli_options.json").read_text())[command]
    assert sorted(o for p in main.get_command(None, command).params for o in p.opts if o.startswith("--")) == want
