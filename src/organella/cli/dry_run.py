"""``organella dry-run``: what a batch holds and whether each object can be analysed, from file headers alone."""
from __future__ import annotations

from pathlib import Path

import click

from organella.cli.group import main
from organella.cli.options import check_groups, parse_voxel_size
from organella.core import Kind
from organella.plugins.sources.survey import survey


def _list(names: list[str], mask: str | None) -> str:
    return ", ".join(n + ("*" if n == mask else "") for n in names) or "-"


@main.command("dry-run")
@click.argument("input", type=click.Path(exists=True, file_okay=False, path_type=Path))
@click.option("-p", "--paths", "groups", multiple=True, help="A subfolder of INPUT that is one group of objects. Repeat it for each group.")
@click.option("--object-mask", help="Check that every object has this mask. Without it, the masks found are listed so you can pick one.")
@click.option("--voxel-size", callback=parse_voxel_size, help="Voxel size (Z,Y,X, or Y,X for a plane), as you would give it to process; without it, objects whose files do not store one are reported.")
@click.option("--voxel-size-um", "voxel_size_old", callback=parse_voxel_size, hidden=True)
def dry_run_command(input: Path, groups, object_mask: str | None, voxel_size, voxel_size_old) -> None:
    """Show what would be analysed (reads headers only).

    Fast for a large batch. Exits 1 if any object cannot be analysed.
    """
    check_groups(input, groups)
    objects = survey(input, groups, object_mask, (voxel_size or voxel_size_old) is not None)
    if not objects:
        click.echo(f"No object folders found under {input}.")
        raise SystemExit(1)
    presence: dict[str, int] = {}
    problems = 0
    for entry in objects:
        click.echo(f"\n{entry.name}")
        click.echo(f"  source  {entry.source or '(none)'}   [{entry.voxels / 1e6:,.1f} Mvoxels]")
        for kind, title in ((Kind.LABEL, "labels"), (Kind.MASK, "masks")):
            click.echo(f"  {title:7s} {_list(entry.names(kind), object_mask)}")
        if entry.names(None):
            click.echo(f"  auto    {_list(entry.names(None), object_mask)}   [label or mask, decided from content]")
        for name, (kind, _, _) in entry.entities.items():
            key = f"{kind.value if kind else 'auto'}:{name}"
            presence[key] = presence.get(key, 0) + 1
        for warning in entry.warnings:
            click.echo(f"  warn    {warning}")
        for error in entry.errors:
            click.echo(f"  ERROR   {error}")
            problems += 1
    click.echo(f"\n===== {len(objects)} object folder(s) ====={'  (* = object mask)' if object_mask else ''}")
    for key, count in sorted(presence.items()):
        click.echo(f"  {key:24s} {count}/{len(objects)}{'' if count == len(objects) else '   <- missing in some objects'}")
    if not object_mask:
        masks = sorted(k.split(":", 1)[1] for k in presence if k.startswith(("mask:", "auto:")))
        click.echo(f"\nPick the mask that bounds each object and pass it as --object-mask: {', '.join(masks) or '(this batch has no mask structures)'}")
    if problems:
        click.echo(f"{problems} problem(s) found.")
        raise SystemExit(1)
