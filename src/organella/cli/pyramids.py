"""``organella pyramids``: improve the levels of detail of geometry already written, without measuring again."""
from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import click

from organella.cli.group import UserError, main
from organella.geometry.multires import improve_pyramids


@main.command("pyramids")
@click.argument("folders", nargs=-1, required=True, type=click.Path(exists=True, file_okay=False, path_type=Path))
@click.option("-j", "--jobs", default=1, show_default=True, help="How many objects are worked on at once.")
def pyramids_command(folders: tuple[Path, ...], jobs: int) -> None:
    """Improve the levels of detail of finished geometry.

    FOLDERS hold objects (a folder with a geometry.parquet), or folders of them, such as a report's ``_meshes`` folder. A structure of many
    small instances gets coarser levels in which they share a small number of vertices, so it can be drawn far away at a fraction of the cost.
    Every level gets the error it is measured to have, so that a coarse level is used as soon as it looks right. Nothing is measured again.
    """
    objects = sorted({p.parent for folder in folders for p in [*folder.glob("geometry.parquet"), *folder.glob("*/geometry.parquet")]})
    if not objects:
        raise UserError("No geometry.parquet in these folders or in the folders directly under them.")
    with ProcessPoolExecutor(max(1, jobs)) as pool:
        for folder, (merged, measured) in zip(objects, pool.map(improve_pyramids, objects), strict=True):
            click.echo(f"{folder.name}: {merged} tileset(s) got merged levels, {measured} got measured errors")
