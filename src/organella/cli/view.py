"""``organella view`` and ``organella page``: serve a report in the page, or write the page as one file."""
from __future__ import annotations

from pathlib import Path

import click

from organella.cli.group import main
from organella.viewer.build import build
from organella.viewer.server import serve


@main.command("view")
@click.argument("report", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--port", default=8052, show_default=True, help="The port the local server listens on.")
@click.option("--no-browser", is_flag=True, help="Print the address instead of opening a browser.")
@click.option("--version2", is_flag=True, help="Open the atlas, the newer page that reads a report as a short illustrated paper about its data.")
def view_command(report: Path, port: int, no_browser: bool, version2: bool) -> None:
    """Serve a report, its geometry and the page, and open it."""
    serve(report, port, open_browser=not no_browser, atlas=version2)


@main.command("page")
@click.argument("output", type=click.Path(dir_okay=False, path_type=Path), default="organella_report.html")
def page_command(output: Path) -> None:
    """Write the standalone report page and print where.

    The page is one file that opens a report dropped on it. OUTPUT is the file to write (default organella_report.html).
    """
    output.write_text(build(), encoding="utf-8")
    click.echo(output.resolve())
