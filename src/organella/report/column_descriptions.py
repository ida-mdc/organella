"""What each report column means, shown under a chart and in the column help. Words say "object"; a run that names
its object (a cell) has them read that way.

A report is one table with a ``row_type`` column: every row is an object, a structure, an instance, a distance, a contact or a baseline, and a column
is filled only on the rows it describes. ``SECTIONS`` has one group per kind of row; a column is described once, in the group of the row it is on."""
from __future__ import annotations

import re

from organella.core.rows import RowType

# (the row it is on, a title, what that row is, the columns). ``None`` is the columns every row has.
SECTIONS: list[tuple[RowType | None, str, str, dict[str, str]]] = [
    (None, 'Every row', 'The report table has these columns on every row.', {
        'object_id': (
            'Name of the object folder the structure volumes were read from. With groups, the group name is added at the beginning.'
        ),
        'obs_level': (
            'The observation level / how deep in the report this row sits: 0 is the whole object, 1 is one structure of it, 2 is one '
            'instance, distance, baseline or contact below that.'
        ),
        'row_type': (
            "What this row is: 'object' (obs_level 0), 'entity' (obs_level 1, one per structure), or one of "
            "'instance', 'distance', 'baseline' and 'contact'."
        ),
    }),
    (RowType.OBJECT, 'Object rows', '`row_type` object: one row per object folder.', {
        'contact_count': (
            'Number of instance pairs of one structure within the recorded gap threshold; on the object row.'
        ),
        'object_error': (
            'Why this object could not be measured. Every other column of its row is empty. Null for an object that was measured.'
        ),
        'imported_path_short': (
            'The experimental group this object was imported as, from the -p path it was found under.'
        ),
        'mesh_geometry_file': (
            "Where this object's meshes and skeletons were written, relative to the folder the geometry folder is in. Null when the object produced no geometry."
        ),
        'file_geometry_file': (
            "Where the surfaces of every object of this object's input were written, each where it lies in the volume, relative to the folder "
            "the geometry folder is in. Null for an input of one object, whose own geometry file is that, and when no geometry was written."
        ),
        'object_area': (
            'Area in µm² enclosed by the object mask.'
        ),
        'object_at_volume_edge': (
            'The axes along which the object reaches the edge of the volume it was measured in, as letters (e.g. "zx"); empty when it '
            'lies wholly inside. Of an object at the edge, only the part inside the volume is measured.'
        ),
        'object_volume_edge_area_x': (
            'How much of the object lies on the two faces of the volume across X, in µm² (µm in 2D): its voxels there times the area of '
            'one voxel face. 0 when it does not reach them; a few voxels mean it only grazes the edge.'
        ),
        'object_volume_edge_area_y': (
            'How much of the object lies on the two faces of the volume across Y, in µm² (µm in 2D): its voxels there times the area of '
            'one voxel face. 0 when it does not reach them; a few voxels mean it only grazes the edge.'
        ),
        'object_volume_edge_area_z': (
            'How much of the object lies on the two faces of the volume across Z, in µm² (µm in 2D): its voxels there times the area of '
            'one voxel face. 0 when it does not reach them; a few voxels mean it only grazes the edge. Null for a 2D object.'
        ),
        'object_file': (
            'The volume this object lies in: the name of its input, or, for an input cut out of a larger volume, the name of that volume. '
            'Objects with the same value lie in one volume.'
        ),
        'object_offset_x': (
            'Where along X the input this object was measured in starts within its volume (object_file), in µm. 0 unless the input was '
            'cut out of a larger volume. Every other position of the object and its instances, and its geometry, is relative to that start.'
        ),
        'object_offset_y': (
            'Where along Y the input this object was measured in starts within its volume (object_file), in µm. 0 unless the input was '
            'cut out of a larger volume.'
        ),
        'object_offset_z': (
            'Where along Z the input this object was measured in starts within its volume (object_file), in µm. 0 unless the input was '
            'cut out of a larger volume. Null for a 2D object.'
        ),
        'object_center_x': (
            'X coordinate in µm of the object centre.'
        ),
        'object_center_y': (
            'Y coordinate in µm of the object centre.'
        ),
        'object_center_z': (
            'Z coordinate in µm of the object centre. Null for a 2D object.'
        ),
        'object_mask_name': (
            'Name of the structure whose mask bounds the object; every measurement is relative to it.'
        ),
        'object_volume': (
            'Volume in µm³ enclosed by the object mask.'
        ),
        'path': (
            'Path of the object folder, relative to the batch root.'
        ),
        'polar_shape_counts': (
            "How many of the object's own voxels (pixels in a plane) lie in each direction from its centre, on a "
            'grid of equal shares of all directions: 360 angles for a plane, 32 z bins by 32 azimuths for a volume. '
            "It describes the structure's shape across all directional angles."
        ),
        'polar_mask_counts': (
            "Where a mask's voxels (pixels in a plane) lie in its object, as counts by direction from the object's centre and by depth: "
            '72 angles by 16 depths for a plane, 16 z bins by 16 azimuths by 16 depths for a volume. Depth is the distance from the centre '
            "divided by the object's reach in that direction (polar_shape_reach), so the edge is at 1 in every direction."
        ),
        'polar_shape_reach': (
            "How far out the object's own voxels reach in each direction from its centre, in µm, on the same grid as "
            "polar_shape_counts (0 where a direction holds no voxel): the object's outline, which the polarity "
            'charts draw.'
        ),
        'segmented_area': (
            'Area in µm² covered by at least one structure: where structures overlap (an ER mask and the sheets '
            "inside it) it counts the overlap once, which the sum of the structures' totals does not."
        ),
        'segmented_volume': (
            'Volume in µm³ covered by at least one structure: where structures overlap (an ER mask and the sheets '
            "inside it) it counts the overlap once, which the sum of the structures' totals does not."
        ),
        'spatial_dims': (
            "3 for a volume, 2 for a plane. Which size and shape metrics the object's rows carry follows from it."
        ),
    }),
    (RowType.ENTITY, 'Structure rows', '`row_type` entity: one row per structure in an object.', {
        'area': (
            'Area of the whole structure in µm².'
        ),
        'aspect_ratio_major_minor': (
            'How elongated the whole structure is: its longest axis over its shortest. 1 is round.'
        ),
        'circularity': (
            'How round the outline is. 1 is a perfect circle; a little above 1 comes from very small instances.'
        ),
        'entity_colour': (
            'Colour this structure is drawn in, as #rrggbb, from the settings file given to --colours (or `organella '
            'edit` afterwards). Null where the file did not name it, and the report falls back to its own palette.'
        ),
        'entity_kind': (
            "'mask' where the structure was segmented as one whole thing, 'label' where it was segmented into "
            'separate instances.'
        ),
        'entity_name': (
            'Name of the structure this row measures, as the segmentation called it.'
        ),
        'instance_count': (
            'How many separate instances of this structure the object holds. Null for a whole-structure mask, which '
            'is one thing.'
        ),
        'perimeter': (
            "Perimeter of the whole structure in µm, estimated by ITK. Close on a curved outline, short on a straight edge."
        ),
        'polar_angle_deg': (
            'Which way this structure lies from the object centre, in degrees. A plane has one angle where a volume '
            'has an azimuth and an elevation.'
        ),
        'polar_az_deg': (
            'Which way this structure lies from the object centre, around the Z axis, in degrees.'
        ),
        'polar_depth': (
            "How deep inside the object mask this structure's centre sits, in µm: the distance from its centroid to "
            'the boundary. The comparable way to say where a structure sits, since objects differ in size - where '
            "polar_dist says how far from the centre it is, which is only readable against that object's own "
            "extent. 0 where the centroid falls outside the mask, which a horseshoe-shaped structure's can; null "
            'without a bounding mask.'
        ),
        'polar_dist': (
            "Distance in µm from the object centre to this structure's centroid."
        ),
        'polar_el_deg': (
            'How far above or below the object centre this structure lies, in degrees.'
        ),
        'polar_nx': (
            "X component of the unit vector from the object centre to this structure's centroid."
        ),
        'polar_ny': (
            "Y component of the unit vector from the object centre to this structure's centroid."
        ),
        'polar_nz': (
            "Z component of the unit vector from the object centre to this structure's centroid."
        ),
        'sphericity': (
            'How round it is. 1 is a perfect sphere; a little above 1 comes from very small instances.'
        ),
        'surface_area': (
            "Surface area of the whole structure in µm², estimated by ITK. Close on a curved surface, about 10% short on a flat face."
        ),
        'total_area': (
            'How much of this structure there is altogether, in µm²: every instance added together, or the whole '
            'thing where it was segmented as one.'
        ),
        'total_volume': (
            'How much of this structure there is altogether, in µm³: every instance added together, or the whole '
            'thing where it was segmented as one.'
        ),
        'volume': (
            'Volume of the whole structure in µm³, where it was segmented as one thing.'
        ),
    }),
    (RowType.INSTANCE, 'Instance rows', '`row_type` instance: one row per labelled instance.', {
        'instance_area': (
            'Area of this instance in µm².'
        ),
        'instance_aspect_ratio_major_minor': (
            'How elongated it is: its longest axis over its shortest. 1 is round, higher is longer or flatter. Each voxel counts as a small cube, so an instance of one voxel reads as the shape of its voxel.'
        ),
        'instance_branches': (
            "Branches in this instance's curve skeleton. Only measured for the structures a run named with "
            '--skeletons. An instance too small for a skeleton has none, and reads 0.'
        ),
        'instance_centroid_x': (
            "Position of this instance's centroid along X in µm, from the origin of the volume that was measured."
        ),
        'instance_centroid_y': (
            "Position of this instance's centroid along Y in µm, from the origin of the volume that was measured."
        ),
        'instance_centroid_z': (
            "Position of this instance's centroid along Z in µm, from the origin of the volume that was measured."
        ),
        'instance_circularity': (
            'How round the outline is. 1 is a perfect circle; a little above 1 comes from very small instances.'
        ),
        'instance_distance_to_closest_same_type': (
            'Centre-to-centre distance in µm to the nearest other instance of the same structure - how crowded this '
            "one's neighbourhood is. Past the run's reach it reads as the reach."
        ),
        'instance_entity': (
            'Structure the instance on this row belongs to.'
        ),
        'instance_label': (
            'Label id of this instance within its structure.'
        ),
        'instance_length': (
            "Length in µm of this instance's centre line, added up along it and not measured end to end. The line is smoothed once to take out the staircase of the voxels; the stored and drawn skeleton is that smoothed line. An instance too small for a skeleton reads 0."
        ),
        'instance_perimeter': (
            "Perimeter of this instance in µm, estimated by ITK. Close on a curved outline, short on a straight edge."
        ),
        'instance_polar_angle_deg': (
            'Which way this instance lies from the object centre, in degrees.'
        ),
        'instance_polar_az_deg': (
            'Which way this instance lies from the object centre, around the Z axis, in degrees.'
        ),
        'instance_polar_dist': (
            'Distance in µm from the object centre to the instance centroid.'
        ),
        'instance_polar_el_deg': (
            'How far above or below the object centre this instance lies, in degrees.'
        ),
        'instance_polar_nx': (
            'X component of the unit vector from the object centre to the instance centroid.'
        ),
        'instance_polar_ny': (
            'Y component of the unit vector from the object centre to the instance centroid.'
        ),
        'instance_polar_nz': (
            "Z component of the unit vector from the object centre to this instance's centroid."
        ),
        'instance_polar_spread_deg': (
            "Angular spread in degrees of the instance's voxels as seen from the object centre: how much of a "
            'direction range it covers. Null unless polarity spread is enabled.'
        ),
        'instance_sphericity': (
            'How round it is. 1 is a perfect sphere; a little above 1 comes from very small instances.'
        ),
        'instance_surface_area': (
            "Surface area of this instance in µm², estimated by ITK. Close on a curved surface, about 10% short on a flat face."
        ),
        'instance_tortuosity': (
            'How winding the skeleton is: the length of each branch over the straight distance between its ends, averaged '
            'over branches, longer ones counting more. 1 is straight. A skeleton that is a closed loop has no branch with two ends, and reads empty.'
        ),
        'instance_tortuosity_local': (
            'How winding the skeleton is up close: every branch is cut into 1 µm pieces, and each piece\'s length is taken over '
            'its straight distance, averaged over all pieces, each piece counting the same. What is left at the end of a branch, under 1 µm, is not used, and a branch shorter than 1 µm is one piece. 1 is straight.'
        ),
        'instance_soam': (
            'How much the skeleton turns, in radians per µm: the sum of angles metric of Bullitt et al. (IEEE Trans. Med. Imaging 2003). '
            'Every branch is resampled every three voxels, the angles between each step and the next are added up over all branches, '
            'and the sum is divided by the length of the skeleton. 0 is straight; a half circle of radius r gives 1/r. Only the change '
            'in direction is counted, not the twist of the plane it turns in.'),
        'instance_volume': (
            'Volume of this instance in µm³.'
        ),
    }),
    (RowType.DISTANCE, 'Distance rows', '`row_type` distance: one row per instance and target structure. How far that instance is from the target.', {
        'distance_beyond_reach': (
            "True where the instance is farther from the target than the run's reach: its distance is then not "
            'measured past the reach and reads as the reach. Always False for a run without a reach, whose distances are all exact.'
        ),
        'distance_end_max': (
            "Largest distance in µm from one of this instance's skeleton tips to the target structure: the tip that "
            'sits furthest from it. With the usual two tips, the pair says whether one end is against the structure '
            "while the other is not. Read up to the run's reach, like distance."
        ),
        'distance_end_min': (
            "Smallest distance in µm from one of this instance's skeleton tips to the target structure: how close "
            'its *end* gets, where distance is how close any part of it gets. Null for a structure with no curve '
            'skeleton (--skeletons), and for an instance whose skeleton is a closed loop and so has no tips. Read up '
            "to the run's reach, like distance."
        ),
        'distance_entity': (
            'Structure of the instance this distance row is about.'
        ),
        'distance_hist_counts': (
            'Per-instance voxel counts over the histogram range, as a JSON array of fixed-width bins.'
        ),
        'distance_hist_max': (
            'Upper bound of the histogram range, shared by every instance of this structure measured to this target.'
        ),
        'distance_hist_min': (
            'Lower bound of the histogram range, shared by every instance of this structure measured to this target.'
        ),
        'distance_label': (
            'Label id of the instance being measured.'
        ),
        'distance_mean': (
            "Mean distance in µm over the instance's voxels. Null unless distance histograms are enabled."
        ),
        'distance_target': (
            'Structure measured to; for the object mask this is the distance to the object boundary.'
        ),
        'distance': (
            "Smallest distance in µm from this instance's voxels to the nearest voxel of the target structure. 0 "
            "means they overlap. Exact up to the run's reach; past it the value reads as the reach itself and "
            'distance_beyond_reach says so.'
        ),
    }),
    (RowType.CONTACT, 'Contact rows', '`row_type` contact: one row per touching pair of instances of one structure.', {
        'contact_entity': (
            'Structure both instances of this pair belong to; a pair is always within one structure.'
        ),
        'contact_gap': (
            'Gap of the pair in µm: the distance between the centres of their closest voxels, so instances sharing a '
            'face read one voxel.'
        ),
        'contact_label_a': (
            'Label id of the first instance of the pair, the lower of the two.'
        ),
        'contact_label_b': (
            'Label id of the second instance of the pair.'
        ),
    }),
    (RowType.BASELINE, 'Baseline rows', '`row_type` baseline: one row per object and target structure. The distance to the target from every voxel of the object: the reference the distance rows are read against.', {
        'baseline_excluded': (
            'Structures left out of the baseline with --baseline-exclude. The baseline is the area in an object '
            'where structures could be. The target structure is always excluded.'
        ),
        'baseline_hist_counts': (
            'The baseline distances as a histogram: a JSON array of voxel counts in equal bins from '
            'baseline_hist_min to baseline_hist_max. Draw the measured distances next to it to see whether '
            'they are closer than the baseline.'
        ),
        'baseline_hist_max': (
            'Upper end of the baseline histogram, larger distances in the baseline area are accumulated in last bin.'
        ),
        'baseline_hist_min': (
            'Lower end of the baseline histogram, always 0.'
        ),
        'baseline_mean': (
            'Mean of the baseline distances in µm: how far from this structure a voxel of the object lies on '
            "average. Distances beyond the run's reach count as the reach."
        ),
        'baseline_median': (
            "Median of the baseline distances in µm: half of the object's voxels are closer to this structure than "
            'this.'
        ),
        'baseline_target': (
            'The baseline: a reference to read the distances of this object against. It is the distance to this '
            'structure from every voxel of the object, not only from the voxels of instances, so it shows how far '
            "from the structure a point of the object lies anyway, because of the object's shape and where the "
            'structure sits.'
        ),
        'baseline_voxels': (
            'How many voxels the baseline is made of: the object without the target itself and without the '
            'structures in baseline_excluded.'
        ),
    }),
]

DESCRIPTIONS: dict[str, str] = {}
assert {row for row, *_ in SECTIONS} == {*RowType, None}, 'every kind of row has a section'
for _row, _title, _intro, _columns in SECTIONS:
    assert not DESCRIPTIONS.keys() & _columns.keys(), DESCRIPTIONS.keys() & _columns.keys()
    DESCRIPTIONS.update(_columns)

# Columns named by a pattern: one entry covers every axis. They are on the object rows.
PATTERNS: list[tuple[str, str]] = [
    ('^pixel_size_[zyx]$',
     'Physical size of one sample along this axis, in the unit of the report. Every measurement in the report is in that unit because of it, so it is worth checking: it comes from the TIFF metadata unless --voxel-size overrode it.'),
    ('^size_[zyx]$',
     'Extent of the analysed region along this axis, in samples.'),
]


def description_of(column: str) -> str:
    """What a column means: the exact entry, else a pattern, else nothing."""
    if column in DESCRIPTIONS:
        return DESCRIPTIONS[column]
    return next((text for pattern, text in PATTERNS if re.match(pattern, column)), "")


def plural_of(noun: str) -> str:
    """The plural of a ``singular`` or ``singular/plural`` noun the run supplied: ``cell`` gives ``cells``,
    ``nucleus/nuclei`` gives ``nuclei``, because guessing a plural from English spelling is a losing game."""
    singular, _, plural = noun.partition("/")
    return plural or (singular if singular.endswith("s") else singular + "s")


def with_noun(description: str, noun: str | None) -> str:
    """A description with "object" replaced by what the run calls one, whole words only, so ``object_id`` is left alone."""
    if not noun:
        return description
    # A value in quotes ('object', in row_type) is what the file holds, not a word of the text.
    return re.sub(r"(?<!')\bobject\b(?!')", noun.partition("/")[0], re.sub(r"\bobjects\b", plural_of(noun), description))


def for_a_plane(description: str) -> str:
    """A description as a reader of a 2D report should read it: samples are pixels, and an object is an image."""
    return (re.sub(r"\bvoxel(s?)\b", r"pixel\1", description)
            .replace("of the volume that was measured", "of the image that was measured")
            .replace("1 is a sphere, or a disc in a plane;", "1 is a disc;"))


def with_unit(description: str, unit: str | None) -> str:
    """A description with the micrometres it is written in read as the report's unit (``um`` is the default, and reads as µm)."""
    if not unit or unit == "um":
        return description
    return re.sub(r"µm([²³]?)", lambda m: unit + m.group(1), description)


def descriptions_for(columns, noun: str | None = None, planar: bool = False, unit: str | None = None) -> dict[str, str]:
    """The description of each of these columns that has one."""
    found = {c: description_of(c) for c in columns}
    return {c: (for_a_plane if planar else str)(with_unit(with_noun(text, noun), unit)) for c, text in found.items() if text}

def metrics_markdown() -> str:
    """Every column and what it means, as the page ``docs/metrics.md``."""
    text = ("# What every column of a report means\n\nGenerated from `src/organella/report/column_descriptions.py`; "
            "the report page shows the same text under each chart. Every length is in the report's unit: the one its footer names "
            "(`organella_unit`), which is µm unless the run was given a voxel size in another unit with `--unit`. Nothing is converted "
            "to µm. Below, `unit` is that unit, `unit²` an area in it and `unit³` a volume.\n")
    for row, title, intro, columns in SECTIONS:
        rows = [f"| `{column}` | {with_unit(words, 'unit').replace('|', '/')} |" for column, words in sorted(columns.items())]
        if row is RowType.OBJECT:
            rows += [f"| `{pattern.strip('^$')}` | {with_unit(words, 'unit')} |" for pattern, words in PATTERNS]
        text += f"\n## {title}\n\n{intro}\n\n| Column | Meaning |\n| --- | --- |\n" + "\n".join(rows) + "\n"
    return text


if __name__ == "__main__":   # python -m organella.report.column_descriptions docs/metrics.md
    import sys
    from pathlib import Path
    Path(sys.argv[1]).write_text(metrics_markdown(), encoding="utf-8")
