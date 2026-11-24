from pathlib import Path

import click

from organella.cli import main

ROOT = Path(__file__).parent.parent


def test_every_option_of_process_and_cells_is_in_the_docs():
    docs = (ROOT / "docs" / "parameters.md").read_text() + (ROOT / "README.md").read_text()
    missing = [option for name in ("process", "cells") for param in main.commands[name].params
               if isinstance(param, click.Option) for option in param.opts + param.secondary_opts
               if option.startswith("--") and option not in docs]
    assert not missing, f"documented in neither docs/parameters.md nor the README: {missing}"


def test_the_commands_the_readme_lists_exist_and_every_command_is_listed():
    readme = (ROOT / "README.md").read_text()
    listed = {line.split("`organella ")[1].split("`")[0].split()[0] for line in readme.splitlines() if line.startswith("| `organella ")}
    assert listed == set(main.commands), (listed ^ set(main.commands))


def test_every_command_has_a_first_line_that_fits_the_command_list():
    long = {name: command.help.split("\n\n")[0] for name, command in main.commands.items() if len(command.help.split("\n\n")[0]) > 66}
    assert not long, f"the first paragraph of these helps is cut in `organella --help`: {long}"
