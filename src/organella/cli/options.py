"""The options commands share, as groups, and the builders that turn parsed options into the things a run is made of."""
from __future__ import annotations

from pathlib import Path
from typing import Callable

import click

from organella.model.core.settings import Settings, SkeletonParams, parse_geometry_as
from organella.model.core import normalised
from organella.cli.group import UserError
from organella.view.report.colours import colours_from_file
from organella.model.sources import open_source
from organella.model.sources.arrays import DEFAULT_CACHE_BYTES
from organella.model.sources.survey import survey
from organella.model.sources.label_map import read_label_map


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
        raise UserError(f"--voxel-size-um: expected positive numbers like 0.1,0.02,0.02 (Z,Y,X) or 0.02,0.02 (Y,X), got {value!r}.")
    return numbers


def check_groups(root: Path, groups: tuple[str, ...]) -> None:
    """Every ``-p`` folder must exist under ``root``; the message lists the folders that do."""
    for group in groups:
        if not (root / group).is_dir():
            found = sorted(c.name for c in root.iterdir() if c.is_dir()) if root.is_dir() else []
            raise UserError(f"No folder '{group}' under {root}" + (f" (found: {', '.join(found)})." if found else "."))


def _geometry_as(_ctx, _param, value: str) -> dict[str, str]:
    try:
        return parse_geometry_as(value)
    except ValueError as error:
        raise click.BadParameter(str(error)) from error


def check_structures(root: Path, groups: tuple[str, ...], **named: frozenset[str]) -> None:
    """Each option in ``named`` (``skeletons``, ``baseline_exclude``) may only name a structure some object has.

    Names are read from the file headers of a folder; a store or manifest is not checked here."""
    if not root.is_dir() or not any(named.values()):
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
    click.option("-p", "--paths", "groups", multiple=True, help="Subfolder to import as a group, repeatable."),
    click.option("--object-mask", help="Mask that bounds each object; everything else is clipped to it."),
    click.option("--voxel-size-um", callback=parse_voxel_size, help="Voxel size in µm: Z,Y,X, or Y,X for a plane. Read from the files when left out."),
    click.option("--entities", callback=_names, help="Structures (entities) to measure: NAME,NAME. The object mask is always included."),
    click.option("--label-map", type=click.Path(exists=True, dir_okay=False, path_type=Path),
                 help='JSON of {"1": "liver"}: split one volume whose ids each mean a different structure; only named ids become structures.'),
    click.option("--label-map-entity", help="Which structure --label-map splits; needed only when more than one structure is labelled."),
    click.option("--cache-gb", default=DEFAULT_CACHE_BYTES / 2**30, show_default=True,
                 help="Memory for decoded chunks of a Zarr or N5 store, shared by the sample's arrays."),
)

distance_options = _group(
    click.option("--reach-um", default=Settings.reach_um, show_default=True, help="Distances are exact up to this far."),
)

measure_options = _group(
    click.option("--chunk-edge", default=Settings.chunk_edge, show_default=True,
                 help="Voxels along an edge of the cubes the volume is read in; must exceed the reach in voxels."),
    click.option("--no-clip", is_flag=True, help="Measure outside the object mask too. Clipped to it by default."),
    click.option("--no-contacts", is_flag=True, help="Do not look for instances of one structure that touch."),
    click.option("--contact-max-um", default=Settings.contact_max_um, show_default=True,
                 help="The largest gap between two instances of one structure that still counts as a contact."),
    click.option("--skeletons", callback=_names, help="Structures to trace a skeleton of, for branches, length and tortuosity: NAME,NAME. The costliest option."),
    click.option("--max-skeleton-voxels", default=Settings.max_skeleton_voxels, show_default=True, help="Instances above this many voxels are not traced."),
    click.option("--skeleton-scale", default=SkeletonParams.scale, show_default=True, help="Reach around a traced path, in local radii."),
    click.option("--skeleton-const-voxels", default=SkeletonParams.const_voxels, show_default=True, help="Reach added to it, in voxels of the coarsest axis."),
    click.option("--skeleton-prune", default=SkeletonParams.prune, show_default=True, help="Cut terminal branches shorter than this many radii; 0 keeps all."),
)

statistics_options = _group(
    click.option("--no-instances", is_flag=True, help="Per-structure rows only: no instance, distance or baseline rows."),
    click.option("--polarity-spread", is_flag=True, help="Measure how widely each instance's voxels spread around its direction from the object centre."),
    click.option("--distance-histograms", is_flag=True, help="Per instance and target, a histogram of its voxels' distances, not only the nearest."),
    click.option("--baseline-exclude", callback=_names, help="Structures left out of the region every distance is read against, e.g. nucleus: NAME,NAME."),
)

geometry_options = _group(
    click.option("--geometry-as", default="", callback=_geometry_as,
                 help="How a surface is stored: NAME=KIND,... with KIND one of mesh, ellipsoid, tube; * stands for the rest; "
                      "+skeleton also traces one. Unnamed: decided from the shape."),
    click.option("--mesh-smooth-sigma", default="0.7", show_default=True, callback=_sigma,
                 help="Smoothing before marching cubes: one number in voxels of the finest axis, or Z,Y,X; 0 is none."),
    click.option("--mesh-step-size", default=Settings.mesh_step_size, show_default=True, help="Marching-cubes step; 1 is full resolution."),
    click.option("--mesh-target-reduction", default=Settings.mesh_target_reduction, show_default=True,
                 type=click.FloatRange(0, 1, max_open=True), help="Fraction of faces removed by decimation, from 0 up to but not including 1."),
    click.option("--mesh-level", type=float, help="Iso-surface level on the signed distance field. [default: 0]"),
    click.option("--mesh-max-vertices", default=Settings.mesh_max_vertices, show_default=True, help="Most vertices per surface; 0 is no cap."),
    click.option("--multires-min-vertices", default=Settings.multires_min_vertices, show_default=True,
                 help="Meshes with this many vertices or more are also written as levels of detail the viewer loads by range; 0 writes none."),
    click.option("--multires-fragment-vertices", default=Settings.multires_fragment_vertices, show_default=True,
                 help="Vertices a fragment of those levels aims at."),
    click.option("--reuse-geometry", is_flag=True, help="Keep a geometry file from an earlier run if it was made with the same settings."),
)

report_options = _group(
    click.option("--object-noun", help="What one measured thing is called in the report, e.g. cell, or nucleus/nuclei."),
    click.option("--description", default="", help="What this data is and who it credits; the report page shows it above the first section."),
    click.option("--colours", "--colors", "colours", type=click.Path(exists=True, dir_okay=False, path_type=Path),
                 help='JSON of {"mito": "#d62728"}: structures drawn in that colour in every chart.'),
)


def read_colours(path: Path | None) -> dict[str, str]:
    """The colours of a ``--colours`` file; none without one. A bad file is a usage error."""
    try:
        return colours_from_file(path) if path else {}
    except ValueError as error:
        raise click.ClickException(str(error)) from error


def source_from(path: Path, o: dict):
    """The samples a command reads, from its source options."""
    if path.is_dir():
        check_groups(path, o["groups"])
    return open_source(
        path, groups=o["groups"], object_mask=o["object_mask"], voxel_size_um=o["voxel_size_um"],
        cache_bytes=int(o["cache_gb"] * 2**30), entities=o["entities"],
        label_map=read_label_map(o["label_map"]) if o["label_map"] else None, label_map_entity=o["label_map_entity"],
        chunk_edge=o["chunk_edge"],
    )


def settings_from(o: dict, *, geometry: bool) -> Settings:
    """The run's ``Settings`` from the parsed options.

    Every setting is passed by name here. Renaming a setting or an option is therefore an error at this line, and not a
    default quietly taking over. The ``mesh`` command has no distance or statistics options, because it measures only what
    the geometry needs. Those settings keep their defaults there."""
    defaults = Settings()
    return Settings(
        reach_um=o.get("reach_um", defaults.reach_um),
        instances=not o["no_instances"] if "no_instances" in o else defaults.instances,
        contacts=not o["no_contacts"],
        polarity_spread=o.get("polarity_spread", defaults.polarity_spread),
        distance_histograms=o.get("distance_histograms", defaults.distance_histograms),
        baseline_exclude=o.get("baseline_exclude", defaults.baseline_exclude),
        contact_max_um=o["contact_max_um"],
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
