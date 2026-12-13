"""The options commands share, as groups, and the builders that turn parsed options into the things a run is made of."""
from __future__ import annotations

from pathlib import Path
from typing import Callable

import click

from organella.core.settings import Settings, SkeletonParams, parse_geometry_as
from organella.core import normalised
from organella.cli.group import UserError
from organella.cli.colours import read_colours  # noqa: F401  (commands import it from here)
from organella.plugins.registry import open_source
from organella.plugins.sources.readers import DEFAULT_CACHE_BYTES
from organella.plugins.sources.survey import survey
from organella.plugins.sources.label_map import read_label_map


def _names(_ctx, _param, value: str | None) -> frozenset[str]:
    """``NAME,NAME`` as normalised names."""
    return frozenset(normalised(n) for n in value.split(",") if n.strip()) if value else frozenset()


def _sigma(_ctx, _param, value: str) -> float | tuple[float, ...]:
    """``0.7`` or ``Z,Y,X``."""
    try:
        numbers = tuple(float(v) for v in value.split(","))
    except ValueError:
        numbers = ()
    if len(numbers) not in (1, 3) or any(n < 0 for n in numbers):
        raise UserError(f"--mesh-smooth-sigma: expected a number like 0.7 or Z,Y,X like 1,0.7,0.7 (not negative), got {value!r}.")
    return numbers[0] if len(numbers) == 1 else numbers


def parse_voxel_size(_ctx, _param, value: str | None) -> tuple[float, ...] | None:
    """``Z,Y,X`` (or ``Y,X``) in µm."""
    if not value:
        return None
    try:
        numbers = tuple(float(v) for v in value.split(","))
    except ValueError:
        numbers = ()
    if len(numbers) not in (2, 3) or any(not n > 0 for n in numbers):
        raise UserError(f"--voxel-size: expected positive numbers like 0.1,0.02,0.02 (Z,Y,X) or 0.02,0.02 (Y,X), got {value!r}.")
    return numbers


def check_groups(root: Path, groups: tuple[str, ...]) -> None:
    """Every ``-p`` folder must exist under ``root``; the message lists the folders that do."""
    for group in groups:
        if not (root / group).is_dir():
            found = sorted(c.name for c in root.iterdir() if c.is_dir()) if root.is_dir() else []
            raise UserError(f"No folder '{group}' under {root}" + (f" (found: {', '.join(found)})." if found else "."))


def _group_paths(_ctx, _param, value: tuple[str, ...]) -> tuple[str, ...]:
    """``-p control/`` is the group ``control``: a trailing separator would end up in every object id."""
    return tuple(stripped for stripped in (v.rstrip("/\\") for v in value) if stripped)


def _geometry_as(_ctx, _param, value: str) -> dict[str, str]:
    try:
        return parse_geometry_as(value)
    except ValueError as error:
        raise click.BadParameter(str(error)) from error


def check_structures(root: Path, groups: tuple[str, ...], **named: frozenset[str]) -> None:
    """Each option in ``named`` (``skeletons``, ``baseline_exclude``) may only name a structure some object has.

    Names are read from the file headers of a folder; a store or manifest, or a folder of cells that are manifests, is not checked here."""
    if not root.is_dir() or not any(named.values()) or any(root.glob("*/source.json")):
        return
    check_groups(root, groups)
    known = {normalised(n) for entry in survey(root, groups) for n in entry.entities}
    for option, names in named.items():
        if names - known:
            raise UserError(f"--{option.replace('_', '-')}: no object has a structure named {', '.join(sorted(names - known))}. "
                            f"Structures: {', '.join(sorted(known)) or 'none'}.")


def _group(*options: Callable) -> Callable:
    def apply(command: Callable) -> Callable:
        for option in reversed(options):
            command = option(command)
        return command
    return apply


source_options = _group(
    click.option("-p", "--paths", "groups", multiple=True, callback=_group_paths, help="A subfolder of INPUT that is one group of objects, e.g. control. Repeat it for each group; the report's charts compare the groups."),
    click.option("--object-mask", help="The structure that outlines each object, e.g. pm for a cell. Everything else is clipped to it, distances to it read as depth, and polarity is measured from its centre."),
    click.option("--voxel-size", callback=parse_voxel_size, help="Voxel size (Z,Y,X, or Y,X for a plane), in --unit, for images that do not store it. The files' own value is used when left out."),
    click.option("--unit", help="What --voxel-size is measured in, as plain text: um (the default), nm, mm. The whole report is in it: lengths, areas as its square, volumes as its cube. A size read from image files is always um; a manifest or store may declare another."),
    click.option("--entities", callback=_names, help="Measure only these structures, e.g. mito,er. The object mask is always included."),
    click.option("--label-map", type=click.Path(exists=True, dir_okay=False, path_type=Path),
                 help='JSON like {"1": "liver"} for one label image whose ids are different structures: each named id becomes a structure of its own.'),
    click.option("--label-map-entity", hidden=True, help="The structure --label-map splits, when the folder has more than one label image."),
    click.option("--cache-gb", default=DEFAULT_CACHE_BYTES / 2**30, show_default=True,
                 help="Memory kept for chunks of a Zarr or N5 store already read, in GB. More means fewer repeated reads."),
)

distance_options = _group(
    click.option("--reach", type=float, help="How far to look for the nearest instance of another structure, in the report's unit. An instance farther away is recorded as exactly this far, and the object is read in blocks that overlap by this much. Without it distances are exact however far they are, and the whole object is one block: that needs memory for the whole volume."),
)

measure_options = _group(
    click.option("--chunk-edge", default=Settings.chunk_edge, show_default=True,
                 help="Edge length, in voxels, of the blocks a Zarr or N5 volume is processed in. Must exceed the reach in voxels; larger blocks use more memory per thread."),
    click.option("--min-voxels", type=click.IntRange(min=0), default=Settings.min_voxels, show_default=True,
                 help="Treat labels with fewer voxels than this as background: they get no row and count for nothing, not even as a "
                      "target of distances. Removes the specks a segmentation leaves, whose size and shape values mean little. 0 keeps every label."),
    click.option("--min-volume", type=click.FloatRange(min=0), default=Settings.min_volume, show_default=True,
                 help="Like --min-voxels, but in the report's unit cubed (squared for 2D data), so one value means the same size at any voxel size. "
                      "With both, a label has to pass both."),
    click.option("--no-clip", hidden=True, is_flag=True, help="Also measure what lies outside the object mask. By default everything is clipped to it."),
    click.option("--no-contacts", hidden=True, is_flag=True, help="Skip finding instances of one structure that touch each other."),
    click.option("--contact-max", type=float,
                 help="Required unless --no-contacts. Two instances of one structure count as touching when the gap between them is at most this, in the report's unit. "
                      "Gaps up to it are recorded, and the report page groups instances by any gap below it."),
    click.option("--skeletons", callback=_names, help="Structures whose instances are reduced to a centre line, e.g. mito,er. Gives branch count, cable length and tortuosity, and the line drawn in 3D. Slow, so off unless asked for."),
    click.option("--max-skeleton-voxels", hidden=True, default=Settings.max_skeleton_voxels, show_default=True, help="Instances with more voxels than this are not skeletonised, which keeps one huge instance from dominating the run time."),
    click.option("--skeleton-scale", hidden=True, default=SkeletonParams.scale, show_default=True, help="Width of the band around a traced path that counts as covered, in multiples of the instance's local radius: a thick part covers a wide band, a thin one a narrow band. Whatever is left uncovered starts the next side branch, so larger gives fewer side branches."),
    click.option("--skeleton-const-voxels", hidden=True, default=SkeletonParams.const_voxels, show_default=True, help="Fixed distance, in voxels, added to that band. It matters for thin parts, where scale times radius is only a voxel or two. Larger gives fewer short side branches."),
    click.option("--skeleton-prune", hidden=True, default=SkeletonParams.prune, show_default=True, help="Remove side branches shorter than this many radii, which are usually bumps on the surface; 0 keeps all."),
)

statistics_options = _group(
    click.option("--no-instances", is_flag=True, help="Measure whole structures only: no per-instance, distance or baseline rows. Much faster for large label images."),
    click.option("--polarity-spread", hidden=True, is_flag=True, help="Also record how widely each instance's voxels spread in direction as seen from the object centre, not only the direction of its centre."),
    click.option("--distance-histograms", is_flag=True, help="For each instance and target structure, store the distribution of all its voxels' distances to that structure instead of only the nearest, to show where along an instance it is close."),
    click.option("--baseline-exclude", callback=_names, help="Structures excluded from the baseline, the distance read at every point of the object that instances are compared with. Name structures an instance cannot sit in, e.g. nucleus."),
)

geometry_options = _group(
    click.option("--geometry-as", default="", callback=_geometry_as,
                 help="How each structure is drawn in 3D: NAME=KIND with KIND mesh, ellipsoid or tube, e.g. vesicle=ellipsoid,mito=tube. "
                      "Add +skeleton to also trace one; * stands for every structure not named. Those not named get an ellipsoid or tube where it matches the voxels, else a mesh; a named kind is drawn as asked. Measurements are the same."),
    click.option("--mesh-smooth-sigma", default="0.7", show_default=True, callback=_sigma,
                 help="Gaussian blur applied before a surface is extracted, as the standard deviation in voxels of the finest axis (or Z,Y,X). It rounds off voxel steps; too much erases thin structures. 0 is none."),
    click.option("--mesh-step-size", hidden=True, default=Settings.mesh_step_size, show_default=True, help="Extract surfaces from every n-th voxel; 1 uses them all. Larger is faster and coarser."),
    click.option("--mesh-target-reduction", default=Settings.mesh_target_reduction, show_default=True,
                 type=click.FloatRange(0, 1, max_open=True), help="Share of triangles removed after extraction to keep files small, from 0 up to but not including 1: 0.8 removes four in five."),
    click.option("--mesh-level", hidden=True, type=float, help="Where the surface sits relative to the edge of the segmentation, in µm: 0 is on the edge, positive moves it inwards, negative outwards. [default: 0]"),
    click.option("--mesh-max-vertices", hidden=True, default=Settings.mesh_max_vertices, show_default=True, help="Upper limit on the vertices of one surface; 0 is no limit."),
    click.option("--multires-min-vertices", default=Settings.multires_min_vertices, show_default=True,
                 help="Surfaces with at least this many vertices also get coarser copies, so the viewer draws the coarse one from far away and loads detail as you zoom in; 0 writes none."),
    click.option("--multires-fragment-vertices", hidden=True, default=Settings.multires_fragment_vertices, show_default=True,
                 help="About how many vertices each piece of those coarser copies has; the viewer loads them piece by piece."),
    click.option("--reuse-geometry", is_flag=True, help="Skip rebuilding an object's geometry when an earlier run already made it with the same settings."),
)

report_options = _group(
    click.option("--object-noun", help="The word the report uses for one measured thing, e.g. cell; give an irregular plural as nucleus/nuclei."),
    click.option("--description", default="", help="Text shown at the top of the report: what the data is, who made it, how to cite it."),
    click.option("--colours", "--colors", "colours", type=click.Path(exists=True, dir_okay=False, path_type=Path),
                 help='JSON like {"mito": "#d62728"} that fixes a colour per structure; every chart and the 3D view then draw it that way.'),
)


def voxel_size_of(o: dict) -> tuple[float, ...] | None:
    """``--voxel-size``. With ``--unit`` alone the run is in that unit and every sample must say its size in it (a manifest can; files are read in um)."""
    return o["voxel_size"]


def source_from(path: Path, o: dict):
    """The samples a command reads, from its source options."""
    if path.is_dir():
        check_groups(path, o["groups"])
    return open_source(
        path, groups=o["groups"], object_mask=o["object_mask"], voxel_size=voxel_size_of(o), unit=o["unit"] or "um",
        cache_bytes=int(o["cache_gb"] * 2**30), entities=o["entities"],
        label_map=read_label_map(o["label_map"]) if o["label_map"] else None, label_map_entity=o["label_map_entity"],
        chunk_edge=o["chunk_edge"],
    )


def contact_max_given(o: dict) -> float | None:
    """The contact distance the command line gave; None for none."""
    return o.get("contact_max")


def settings_from(o: dict, *, geometry: bool) -> Settings:
    """The run's ``Settings`` from the parsed options.

    Every setting is passed by name. ``mesh`` has no distance or statistics options; those settings keep their defaults."""
    defaults = Settings()
    return Settings(
        unit=o["unit"] or defaults.unit,
        reach=o.get("reach"),
        instances=not o["no_instances"] if "no_instances" in o else defaults.instances,
        contacts=not o["no_contacts"],
        min_voxels=o["min_voxels"],
        min_volume=o["min_volume"],
        polarity_spread=o.get("polarity_spread", defaults.polarity_spread),
        distance_histograms=o.get("distance_histograms", defaults.distance_histograms),
        baseline_exclude=o.get("baseline_exclude", defaults.baseline_exclude),
        contact_max=contact_max_given(o),
        skeletons=o["skeletons"],
        max_skeleton_voxels=o["max_skeleton_voxels"],
        skeleton_scale=o["skeleton_scale"],
        skeleton_const_voxels=o["skeleton_const_voxels"],
        skeleton_prune=o["skeleton_prune"],
        geometry_as=o["geometry_as"],
        keep_skeletons=geometry,
        mesh_smooth_sigma=o["mesh_smooth_sigma"],
        mesh_step_size=o["mesh_step_size"],
        mesh_target_reduction=o["mesh_target_reduction"],
        mesh_level=o["mesh_level"],
        mesh_max_vertices=o["mesh_max_vertices"],
        multires_min_vertices=o["multires_min_vertices"],
        multires_fragment_vertices=o["multires_fragment_vertices"],
        clip_to_object_mask=not o["no_clip"],
        chunk_edge=o["chunk_edge"],
    )
