from __future__ import annotations

import logging

import click

from organella import __version__


@click.group()
@click.version_option(__version__, prog_name="organella")
@click.option("-v", "--verbose", is_flag=True, envvar="ORGANELLA_VERBOSE", help="Print a traceback for every failed object.")
def main(verbose: bool) -> None:
    """Measure segmented objects and read the report."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    if verbose:
        logging.getLogger("organella").setLevel(logging.DEBUG)
