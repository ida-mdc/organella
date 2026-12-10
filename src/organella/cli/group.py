"""The ``organella`` command group: it loads each command's module when the command is used, and turns a mistake in what the user passed into one line."""
from __future__ import annotations

import importlib
import logging

import click

from organella import __version__


class UserError(click.ClickException):
    """A mistake in what the user passed: one line, ``Error: ...``, exit code 2 like any usage error."""

    exit_code = 2


# Each command's module and one-line summary. A command's module is imported when the command is asked for, so `organella --help`,
# `view` and `page` start without loading the measuring code.
COMMANDS = {
    "cells": ("organella.cli.cells", "Cut the cells of a chunked volume apart, one object folder each."),
    "dry-run": ("organella.cli.dry_run", "Show what would be analysed (reads headers only)."),
    "edit": ("organella.cli.reports", "Change the description or the colours of a finished report."),
    "merge": ("organella.cli.reports", "Join reports of objects measured in separate runs."),
    "page": ("organella.cli.view", "Write the standalone report page and print where."),
    "process": ("organella.cli.process", "Measure a batch and write the report."),
    "pyramids": ("organella.cli.pyramids", "Improve the levels of detail of finished geometry."),
    "view": ("organella.cli.view", "Serve a report, its geometry and the page, and open it."),
}


class LazyGroup(click.Group):
    """A group whose commands are registered by their modules, each imported only when its command is used."""

    def list_commands(self, ctx):
        return sorted(COMMANDS)

    def get_command(self, ctx, name):
        if name in COMMANDS and name not in self.commands:
            importlib.import_module(COMMANDS[name][0])
        return self.commands.get(name)

    def format_commands(self, ctx, formatter):
        with formatter.section("Commands"):
            formatter.write_dl([(name, summary) for name, (_, summary) in sorted(COMMANDS.items())])


@click.group(cls=LazyGroup)
@click.version_option(__version__, prog_name="organella")
@click.option("-v", "--verbose", is_flag=True, envvar="ORGANELLA_VERBOSE", help="Print the full error trace for every object that failed.")
def main(verbose: bool) -> None:
    """Measure segmented objects and read the report."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    if verbose:
        logging.getLogger("organella").setLevel(logging.DEBUG)
