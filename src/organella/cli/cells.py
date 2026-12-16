"""``organella cells``: find the cells of a store and write one object folder whose cell mask labels each of them."""
from __future__ import annotations

from pathlib import Path

import click

from organella.cells.cut import CutSpec, cut_cells
from organella.cli.group import UserError, main


@main.command("cells")
@click.argument("store")
@click.argument("out_dir", type=click.Path(file_okay=False, path_type=Path))
@click.option("--source", metavar="ARRAY", help="The raw image array, e.g. em/fibsem-uint16. Optional and not read: it is only written into each cell's manifest. Voxel size and shape come from the --entity arrays.")
@click.option("--entity", "entities", multiple=True, required=True, metavar="NAME=ARRAY",
              help="A structure to measure in every cell, as NAME=ARRAY, e.g. mito=labels/mito_seg. Repeat it for each structure; give the array without the scale level.")
@click.option("--instances", metavar="NAMES", help="Which of the --entity names are label images, with one value per instance, e.g. mito,er.")
@click.option("--masks", "mask_names", metavar="NAMES", help="Which of the --entity names are one region each, e.g. nucleus.")
@click.option("--membrane", default="", metavar="ARRAY", help="The plasma membrane array, e.g. labels/pm_seg. Marks where one cell ends and the next begins; a thin surface is enough.")
@click.option("--seed", default="", metavar="ARRAY", help="An array with one blob inside each cell, e.g. labels/nucleus_seg. Every cell grows from one of them.")
@click.option("--outside", metavar="ARRAY", help="The space between and around the cells, e.g. labels/ecs_seg. Optional; it stops cells from growing into it.")
@click.option("--scale", required=True, metavar="LEVEL", help="The resolution level every cell is measured at, e.g. s3. Higher levels are coarser and faster.")
@click.option("--mask-scale", metavar="LEVEL", help="The level the cells are found at, e.g. s4. It is read whole into memory, so choose one that fits; the cells are then measured at --scale. Default: --scale.")
@click.option("--name", "object_name", default="cell", show_default=True, help="The name of the cell mask that is written for each cell.")
@click.option("--min-seed-um3", hidden=True, type=float, default=40.0, show_default=True, help="Blobs smaller than this, in µm³, are not taken as a cell.")
@click.option("--max-membrane-um", hidden=True, type=click.FloatRange(min=0), default=0.0, show_default=True,
              help="Voxels farther than this from any membrane, in µm, are left out of a cell. Off by default because it cuts into the middle of a cell the volume cuts off.")
@click.option("--prefix", default="cell", show_default=True, help="The name of the object folder written. Its cells are reported as <prefix>_1, <prefix>_2, and so on.")
@click.option("--wall-voxels", hidden=True, type=click.IntRange(min=0), default=3, show_default=True, help="How much the membrane is thickened before cells are separated, in voxels at --mask-scale, so that gaps in it do not let cells run together.")
@click.option("--whole-volume", is_flag=True, help="Do not cut cells apart: the whole volume is one object. For a volume whose membrane does not close round its cells, so that any cut would be made up. --membrane and --seed are not needed.")
@click.option("--drop-edge", hidden=True, is_flag=True, help="Leave out cells that touch the edge of the volume. By default they are kept and marked in their manifest.")
def cells_command(store, out_dir, source, entities, instances, mask_names, membrane, seed, outside, scale, mask_scale, object_name,
                  min_seed_um3, max_membrane_um, prefix, wall_voxels, whole_volume, drop_edge) -> None:
    """Label every cell of a chunked volume, in one object folder.

    STORE is an N5 or Zarr store, local or on S3. The membrane and extracellular space bound each cell,
    a nucleus seeds it, and touching cells are cut by a watershed.
    """
    named = {}
    for item in entities:
        key, separator, array = item.partition("=")
        if not separator or not key.strip() or not array.strip():
            raise click.ClickException(f"--entity needs NAME=ARRAY, got {item!r}")
        named[key.strip()] = array.strip()
    spec = CutSpec(entities=named, membrane=membrane, seed=seed, scale=scale, instances=instances, mask_names=mask_names,
                   outside=outside, source=source, mask_scale=mask_scale, object_name=object_name, prefix=prefix,
                   min_seed_um3=min_seed_um3, wall_voxels=wall_voxels, max_membrane_um=max_membrane_um or None,   # 0 is no limit
                   drop_edge=drop_edge, whole_volume=whole_volume)
    try:
        cut_cells(store, out_dir, spec, say=click.echo)
    except (ValueError, FileNotFoundError) as error:
        raise UserError(str(error)) from error
