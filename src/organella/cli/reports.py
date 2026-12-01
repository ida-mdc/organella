"""``organella merge`` and ``organella edit``: join reports, and amend one in place (colours, description, upgrade)."""
from __future__ import annotations

from pathlib import Path

import click

from organella.cli.colours import read_colours
from organella.cli.group import UserError, main
from organella.report.upgrade import upgrade as upgrade_report
from organella.report.file import merge_reports, recolour, set_description


@main.command("merge")
@click.argument("reports", nargs=-1, required=True, type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("-o", "--output", required=True, type=click.Path(dir_okay=False, path_type=Path), help="The merged report file to write.")
def merge_command(reports: tuple[Path, ...], output: Path) -> None:
    """Join reports of objects measured in separate runs.

    An object may be in only one of the reports. The output may not be one of them.
    """
    if any(output.resolve() == report.resolve() for report in reports):
        raise UserError(f"{output} is also an input: write the merged report to another file.")
    try:
        merged = merge_reports(reports, output)
    except ValueError as error:
        raise UserError(str(error)) from error
    click.echo(f"{merged} object(s) from {len(reports)} report(s) written to {output}")


@main.command("edit")
@click.argument("report", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--description", help="Text shown at the top of the report: what the data is, who made it, how to cite it.")
@click.option("--upgrade", is_flag=True, help="Bring a report made before 0.4 up to date: its columns lose the unit in their name (volume_um3 is volume) and its footer says the unit is um. Rewrites the report, and the geometry beside it, in place.")
@click.option("--colours", "--colors", "colours", type=click.Path(exists=True, dir_okay=False, path_type=Path),
              help='JSON like {"mito": "#d62728"} that fixes a colour per structure; every chart and the 3D view then draw it that way.')
def edit_command(report: Path, description: str | None, colours: Path | None, upgrade: bool) -> None:
    """Change the description or the colours of a finished report.

    The same two options as `process`, without measuring again.
    """
    if description is None and colours is None and not upgrade:
        raise UserError("Give --upgrade, --description or --colours.")
    if upgrade:
        click.echo(upgrade_report(report))
    if description is not None:
        set_description(report, description)
        click.echo(f"description written to {report}")
    if colours is not None:
        click.echo(f"{recolour(report, read_colours(colours))} structure(s) coloured in {report}")
