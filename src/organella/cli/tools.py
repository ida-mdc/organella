from __future__ import annotations

from pathlib import Path

import click

from organella.cli.group import UserError, main
from organella.cli.options import read_colours


@main.command("view")
@click.argument("report", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--port", default=8052, show_default=True, help="The port the local server listens on.")
@click.option("--no-browser", is_flag=True, help="Print the address instead of opening a browser.")
def view_command(report: Path, port: int, no_browser: bool) -> None:
    """Serve a report, its geometry and the page, and open it."""
    from organella.viewer.server import serve

    serve(report, port, open_browser=not no_browser)


@main.command("page")
@click.argument("output", type=click.Path(dir_okay=False, path_type=Path), default="organella_report.html")
def page_command(output: Path) -> None:
    """Write the standalone report page and print where.

    The page is one file that opens a report dropped on it. OUTPUT is the file to write (default organella_report.html).
    """
    from organella.viewer.build import build

    output.write_text(build())
    click.echo(output.resolve())


@main.command("colours")
@click.argument("report", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.argument("palette", type=click.Path(exists=True, dir_okay=False, path_type=Path))
def colours_command(report: Path, palette: Path) -> None:
    """Recolour the structures of a report.

    PALETTE is a JSON file of {"mito": "#d62728"}. Nothing is measured again.
    """
    from organella.model.report.file import recolour

    click.echo(f"{recolour(report, read_colours(palette))} structure(s) coloured in {report}")


@main.command("merge")
@click.argument("reports", nargs=-1, required=True, type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("-o", "--output", required=True, type=click.Path(dir_okay=False, path_type=Path), help="The merged report file to write.")
def merge_command(reports: tuple[Path, ...], output: Path) -> None:
    """Join reports of objects measured in separate runs.

    An object may be in only one of the reports. The output may not be one of them.
    """
    from organella.model.report.file import merge_reports

    if any(output.resolve() == report.resolve() for report in reports):
        raise UserError(f"{output} is also an input: write the merged report to another file.")
    try:
        merged = merge_reports(reports, output)
    except ValueError as error:
        raise UserError(str(error)) from error
    click.echo(f"{merged} object(s) from {len(reports)} report(s) written to {output}")


@main.command("describe")
@click.argument("report", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.argument("text")
def describe_command(report: Path, text: str) -> None:
    """Add a description to a report.

    TEXT is what the data is and who it credits; the page shows it above the first section.
    """
    from organella.model.report.file import set_description

    set_description(report, text)
    click.echo(f"description written to {report}")



@main.command("pyramids")
@click.argument("folders", nargs=-1, required=True, type=click.Path(exists=True, file_okay=False, path_type=Path))
@click.option("-j", "--jobs", default=1, show_default=True, help="How many objects are worked on at once.")
def pyramids_command(folders: tuple[Path, ...], jobs: int) -> None:
    """Improve the levels of detail of finished geometry.

    FOLDERS hold objects (a folder with a geometry.parquet), or folders of them, such as a report's ``_meshes`` folder. A structure of many
    small instances gets coarser levels in which they share a small number of vertices, so it can be drawn far away at a fraction of the cost.
    Every level gets the error it is measured to have, so that a coarse level is used as soon as it looks right. Nothing is measured again.
    """
    from concurrent.futures import ProcessPoolExecutor

    from organella.control.run.multires import improve_pyramids

    objects = sorted({p.parent for folder in folders for p in [*folder.glob("geometry.parquet"), *folder.glob("*/geometry.parquet")]})
    if not objects:
        raise UserError("No geometry.parquet in these folders or in the folders directly under them.")
    with ProcessPoolExecutor(max(1, jobs)) as pool:
        for folder, (merged, measured) in zip(objects, pool.map(improve_pyramids, objects)):
            click.echo(f"{folder.name}: {merged} tileset(s) got merged levels, {measured} got measured errors")
