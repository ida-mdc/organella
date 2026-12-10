from pathlib import Path

import click

from organella.cli import main
from organella.cli.group import COMMANDS


def commands() -> dict:
    return {name: main.get_command(None, name) for name in main.list_commands(None)}

ROOT = Path(__file__).resolve().parents[2]


def test_every_option_is_documented():
    docs = (ROOT / "docs" / "parameters.md").read_text() + (ROOT / "README.md").read_text()
    missing = [option for name in ("process", "cells") for param in commands()[name].params
               if isinstance(param, click.Option) for option in param.opts + param.secondary_opts
               if option.startswith("--") and option not in docs]
    assert not missing, f"documented in neither docs/parameters.md nor the README: {missing}"


def test_readme_lists_every_command():
    readme = (ROOT / "README.md").read_text()
    listed = {line.split("`organella ")[1].split("`")[0].split()[0] for line in readme.splitlines() if line.startswith("| `organella ")}
    assert listed == set(commands()), (listed ^ set(commands()))


def test_command_first_line_fits_list():
    long = {name: command.help.split("\n\n")[0] for name, command in commands().items() if len(command.help.split("\n\n")[0]) > 66}
    assert not long, f"the first paragraph of these helps is cut in `organella --help`: {long}"


def test_help_lists_each_command_as_its_own_first_line():
    assert {name: summary for name, (_, summary) in COMMANDS.items()} == {name: c.help.split("\n\n")[0].replace("\n", " ") for name, c in commands().items()}
