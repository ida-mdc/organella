from __future__ import annotations

import logging

import click

from organella import __version__


class UserError(click.ClickException):
    """A mistake in what the user passed: one line, ``Error: ...``, exit code 2 like any usage error."""

    exit_code = 2


@click.group()
@click.version_option(__version__, prog_name="organella")
@click.option("-v", "--verbose", is_flag=True, envvar="ORGANELLA_VERBOSE", help="Print the full error trace for every object that failed.")
def main(verbose: bool) -> None:
    """Measure segmented objects and read the report."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    if verbose:
        logging.getLogger("organella").setLevel(logging.DEBUG)
