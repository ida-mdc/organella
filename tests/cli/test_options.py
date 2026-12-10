"""The option names of ``process`` and ``cells`` against the stored list, so that removing or renaming one, which breaks a user's script, fails here."""
import json
from pathlib import Path

import pytest

from organella.cli import main


@pytest.mark.parametrize("command", ["process", "cells"])
def test_command_options_are_unchanged(command):
    """Adding an option means adding it to cli_options.json; removing or renaming one is what this catches."""
    want = json.loads((Path(__file__).parent / "cli_options.json").read_text(encoding="utf-8"))[command]
    assert sorted(o for p in main.get_command(None, command).params for o in p.opts if o.startswith("--")) == want
