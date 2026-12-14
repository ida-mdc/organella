"""``organella pyramids``: improve the levels of detail of geometry already written, without measuring again."""
from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

import click

from organella.cli.group import UserError, main
from organella.geometry import archive
from organella.geometry.multires import DIRNAME, improve_pyramids, tileset_problems


@main.command("pyramids")
@click.argument("folders", nargs=-1, required=True, type=click.Path(exists=True, file_okay=False, path_type=Path))
@click.option("-j", "--jobs", default=1, show_default=True, help="How many objects are worked on at once.")
@click.option("--remake", is_flag=True, help="Make the merged levels of every tileset again, as they are made now, also where they pass the check.")
@click.option("--check", is_flag=True, help="Only say what is wrong with the levels of each tileset, and change nothing. Exits 1 if anything is.")
def pyramids_command(folders: tuple[Path, ...], jobs: int, remake: bool, check: bool) -> None:
    """Improve the levels of detail of finished geometry.

    FOLDERS hold objects (a folder with a geometry.parquet), or folders of them, such as a report's ``_meshes`` folder. A structure of many
    small instances gets coarser levels in which they share a small number of vertices, so it can be drawn far away at a fraction of the cost.
    Every level gets the error it is measured to have, so that a coarse level is used as soon as it looks right. Nothing is measured again.
    The coarse levels that were made wrong (a level with under a twentieth of the vertices of the one below it, or with less error than it)
    are made again; the finest levels and the meshes are never touched.
    """
    objects = sorted({p.parent for folder in folders for p in [*folder.glob("geometry.parquet"), *folder.glob("*/geometry.parquet")]})
    if not objects:
        raise UserError("No geometry.parquet in these folders or in the folders directly under them.")
    if check:
        wrong = 0
        for folder in objects:
            for path in sorted((folder / DIRNAME).glob(f"*{archive.EXTENSION}")):
                for problem in tileset_problems(path):
                    wrong += 1
                    click.echo(f"{folder.name}/{path.stem}: {problem}")
        click.echo(f"{wrong} problem(s) in the levels of {len(objects)} object(s)")
        raise SystemExit(1 if wrong else 0)
    with ProcessPoolExecutor(max(1, jobs)) as pool:
        for folder, (merged, measured) in zip(objects, pool.map(partial(improve_pyramids, remake=remake), objects), strict=True):
            click.echo(f"{folder.name}: {merged} tileset(s) got merged levels or had them made again, {measured} got measured errors")
