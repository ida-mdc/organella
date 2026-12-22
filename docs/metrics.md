# What every column of a report means

Generated from `src/organella/report/column_descriptions.py`; the report page shows the same text under each chart. Every length is in the report's unit: the one its footer names (`organella_unit`), which is µm unless the run was given a voxel size in another unit with `--unit`. Nothing is converted to µm. Below, `unit` is that unit, `unit²` an area in it and `unit³` a volume.

## Every row

The report table has these columns on every row.

| Column | Meaning |
| --- | --- |
| `object_id` | Name of the object folder the structure volumes were read from. With groups, the group name is added at the beginning. |
| `obs_level` | The observation level / how deep in the report this row sits: 0 is the whole object, 1 is one structure of it, 2 is one instance, distance, baseline or contact below that. |
| `row_type` | What this row is: 'object' (obs_level 0), 'entity' (obs_level 1, one per structure), or one of 'instance', 'distance', 'baseline' and 'contact'. |

## Object rows

`row_type` object: one row per object folder.

| Column | Meaning |
| --- | --- |
| `contact_count` | Number of instance pairs of one structure within the recorded gap threshold; on the object row. |
| `file_geometry_file` | Where the surfaces of every object of this object's input were written, each where it lies in the volume, relative to the folder the geometry folder is in. Null for an input of one object, whose own geometry file is that, and when no geometry was written. |
| `imported_path_short` | The experimental group this object was imported as, from the -p path it was found under. |
| `mesh_geometry_file` | Where this object's meshes and skeletons were written, relative to the folder the geometry folder is in. Null when the object produced no geometry. |
| `object_area` | Area in unit² enclosed by the object mask. |
| `object_at_volume_edge` | The axes along which the object reaches the edge of the volume it was measured in, as letters (e.g. "zx"); empty when it lies wholly inside. Of an object at the edge, only the part inside the volume is measured. |
| `object_center_x` | X coordinate in unit of the object centre. |
| `object_center_y` | Y coordinate in unit of the object centre. |
| `object_center_z` | Z coordinate in unit of the object centre. Null for a 2D object. |
| `object_error` | Why this object could not be measured. Every other column of its row is empty. Null for an object that was measured. |
| `object_file` | The volume this object lies in: the name of its input, or, for an input cut out of a larger volume, the name of that volume. Objects with the same value lie in one volume. |
| `object_mask_name` | Name of the structure whose mask bounds the object; every measurement is relative to it. |
| `object_offset_x` | Where along X the input this object was measured in starts within its volume (object_file), in unit. 0 unless the input was cut out of a larger volume. Every other position of the object and its instances, and its geometry, is relative to that start. |
| `object_offset_y` | Where along Y the input this object was measured in starts within its volume (object_file), in unit. 0 unless the input was cut out of a larger volume. |
| `object_offset_z` | Where along Z the input this object was measured in starts within its volume (object_file), in unit. 0 unless the input was cut out of a larger volume. Null for a 2D object. |
| `object_volume` | Volume in unit³ enclosed by the object mask. |
| `object_volume_edge_area_x` | How much of the object lies on the two faces of the volume across X, in unit² (unit in 2D): its voxels there times the area of one voxel face. 0 when it does not reach them; a few voxels mean it only grazes the edge. |
| `object_volume_edge_area_y` | How much of the object lies on the two faces of the volume across Y, in unit² (unit in 2D): its voxels there times the area of one voxel face. 0 when it does not reach them; a few voxels mean it only grazes the edge. |
| `object_volume_edge_area_z` | How much of the object lies on the two faces of the volume across Z, in unit² (unit in 2D): its voxels there times the area of one voxel face. 0 when it does not reach them; a few voxels mean it only grazes the edge. Null for a 2D object. |
| `path` | Path of the object folder, relative to the batch root. |
| `polar_mask_counts` | Where a mask's voxels (pixels in a plane) lie in its object, as counts by direction from the object's centre and by depth: 72 angles by 16 depths for a plane, 16 z bins by 16 azimuths by 16 depths for a volume. Depth is the distance from the centre divided by the object's reach in that direction (polar_shape_reach), so the edge is at 1 in every direction. |
| `polar_shape_counts` | How many of the object's own voxels (pixels in a plane) lie in each direction from its centre, on a grid of equal shares of all directions: 360 angles for a plane, 32 z bins by 32 azimuths for a volume. It describes the structure's shape across all directional angles. |
| `polar_shape_reach` | How far out the object's own voxels reach in each direction from its centre, in unit, on the same grid as polar_shape_counts (0 where a direction holds no voxel): the object's outline, which the polarity charts draw. |
| `segmented_area` | Area in unit² covered by at least one structure: where structures overlap (an ER mask and the sheets inside it) it counts the overlap once, which the sum of the structures' totals does not. |
| `segmented_volume` | Volume in unit³ covered by at least one structure: where structures overlap (an ER mask and the sheets inside it) it counts the overlap once, which the sum of the structures' totals does not. |
| `spatial_dims` | 3 for a volume, 2 for a plane. Which size and shape metrics the object's rows carry follows from it. |
| `pixel_size_[zyx]` | Physical size of one sample along this axis, in the unit of the report. Every measurement in the report is in that unit because of it, so it is worth checking: it comes from the TIFF metadata unless --voxel-size overrode it. |
| `size_[zyx]` | Extent of the analysed region along this axis, in samples. |

## Structure rows

`row_type` entity: one row per structure in an object.

| Column | Meaning |
| --- | --- |
| `area` | Area of the whole structure in unit². |
| `aspect_ratio_major_minor` | How elongated the whole structure is: its longest axis over its shortest. 1 is round. |
| `circularity` | How round the outline is. 1 is a perfect circle; a little above 1 comes from very small instances. |
| `entity_colour` | Colour this structure is drawn in, as #rrggbb, from the settings file given to --colours (or `organella edit` afterwards). Null where the file did not name it, and the report falls back to its own palette. |
| `entity_kind` | 'mask' where the structure was segmented as one whole thing, 'label' where it was segmented into separate instances. |
| `entity_name` | Name of the structure this row measures, as the segmentation called it. |
| `instance_count` | How many separate instances of this structure the object holds. Null for a whole-structure mask, which is one thing. |
| `perimeter` | Perimeter of the whole structure in unit, estimated by ITK. Close on a curved outline, short on a straight edge. |
| `polar_angle_deg` | Which way this structure lies from the object centre, in degrees. A plane has one angle where a volume has an azimuth and an elevation. |
| `polar_az_deg` | Which way this structure lies from the object centre, around the Z axis, in degrees. |
| `polar_depth` | How deep inside the object mask this structure's centre sits, in unit: the distance from its centroid to the boundary. The comparable way to say where a structure sits, since objects differ in size - where polar_dist says how far from the centre it is, which is only readable against that object's own extent. 0 where the centroid falls outside the mask, which a horseshoe-shaped structure's can; null without a bounding mask. |
| `polar_dist` | Distance in unit from the object centre to this structure's centroid. |
| `polar_el_deg` | How far above or below the object centre this structure lies, in degrees. |
| `polar_nx` | X component of the unit vector from the object centre to this structure's centroid. |
| `polar_ny` | Y component of the unit vector from the object centre to this structure's centroid. |
| `polar_nz` | Z component of the unit vector from the object centre to this structure's centroid. |
| `sphericity` | How round it is. 1 is a perfect sphere; a little above 1 comes from very small instances. |
| `surface_area` | Surface area of the whole structure in unit², estimated by ITK. Close on a curved surface, about 10% short on a flat face. |
| `total_area` | How much of this structure there is altogether, in unit²: every instance added together, or the whole thing where it was segmented as one. |
| `total_volume` | How much of this structure there is altogether, in unit³: every instance added together, or the whole thing where it was segmented as one. |
| `volume` | Volume of the whole structure in unit³, where it was segmented as one thing. |

## Instance rows

`row_type` instance: one row per labelled instance.

| Column | Meaning |
| --- | --- |
| `instance_area` | Area of this instance in unit². |
| `instance_aspect_ratio_major_minor` | How elongated it is: its longest axis over its shortest. 1 is round, higher is longer or flatter. Each voxel counts as a small cube, so an instance of one voxel reads as the shape of its voxel. |
| `instance_branches` | Branches in this instance's curve skeleton. Only measured for the structures a run named with --skeletons. An instance too small for a skeleton has none, and reads 0. |
| `instance_centroid_x` | Position of this instance's centroid along X in unit, from the origin of the volume that was measured. |
| `instance_centroid_y` | Position of this instance's centroid along Y in unit, from the origin of the volume that was measured. |
| `instance_centroid_z` | Position of this instance's centroid along Z in unit, from the origin of the volume that was measured. |
| `instance_circularity` | How round the outline is. 1 is a perfect circle; a little above 1 comes from very small instances. |
| `instance_distance_to_closest_same_type` | Centre-to-centre distance in unit to the nearest other instance of the same structure - how crowded this one's neighbourhood is. Past the run's reach it reads as the reach. |
| `instance_entity` | Structure the instance on this row belongs to. |
| `instance_label` | Label id of this instance within its structure. |
| `instance_length` | Length in unit of this instance's centre line, added up along it and not measured end to end. The line is smoothed once to take out the staircase of the voxels; the stored and drawn skeleton is that smoothed line. An instance too small for a skeleton reads 0. |
| `instance_perimeter` | Perimeter of this instance in unit, estimated by ITK. Close on a curved outline, short on a straight edge. |
| `instance_polar_angle_deg` | Which way this instance lies from the object centre, in degrees. |
| `instance_polar_az_deg` | Which way this instance lies from the object centre, around the Z axis, in degrees. |
| `instance_polar_dist` | Distance in unit from the object centre to the instance centroid. |
| `instance_polar_el_deg` | How far above or below the object centre this instance lies, in degrees. |
| `instance_polar_nx` | X component of the unit vector from the object centre to the instance centroid. |
| `instance_polar_ny` | Y component of the unit vector from the object centre to the instance centroid. |
| `instance_polar_nz` | Z component of the unit vector from the object centre to this instance's centroid. |
| `instance_polar_spread_deg` | Angular spread in degrees of the instance's voxels as seen from the object centre: how much of a direction range it covers. Null unless polarity spread is enabled. |
| `instance_soam` | How much the skeleton turns, in radians per unit: the sum of angles metric of Bullitt et al. (IEEE Trans. Med. Imaging 2003). Every branch is resampled every three voxels, the angles between each step and the next are added up over all branches, and the sum is divided by the length of the skeleton. 0 is straight; a half circle of radius r gives 1/r. Only the change in direction is counted, not the twist of the plane it turns in. |
| `instance_sphericity` | How round it is. 1 is a perfect sphere; a little above 1 comes from very small instances. |
| `instance_surface_area` | Surface area of this instance in unit², estimated by ITK. Close on a curved surface, about 10% short on a flat face. |
| `instance_tortuosity` | How winding the skeleton is: the length of each branch over the straight distance between its ends, averaged over branches, longer ones counting more. 1 is straight. A skeleton that is a closed loop has no branch with two ends, and reads empty. |
| `instance_tortuosity_local` | How winding the skeleton is up close: every branch is cut into 1 unit pieces, and each piece's length is taken over its straight distance, averaged over all pieces, each piece counting the same. What is left at the end of a branch, under 1 unit, is not used, and a branch shorter than 1 unit is one piece. 1 is straight. |
| `instance_volume` | Volume of this instance in unit³. |

## Distance rows

`row_type` distance: one row per instance and target structure. How far that instance is from the target.

| Column | Meaning |
| --- | --- |
| `distance` | Smallest distance in unit from this instance's voxels to the nearest voxel of the target structure. 0 means they overlap. Exact up to the run's reach; past it the value reads as the reach itself and distance_beyond_reach says so. |
| `distance_beyond_reach` | True where the instance is farther from the target than the run's reach: its distance is then not measured past the reach and reads as the reach. Always False for a run without a reach, whose distances are all exact. |
| `distance_end_max` | Largest distance in unit from one of this instance's skeleton tips to the target structure: the tip that sits furthest from it. With the usual two tips, the pair says whether one end is against the structure while the other is not. Read up to the run's reach, like distance. |
| `distance_end_min` | Smallest distance in unit from one of this instance's skeleton tips to the target structure: how close its *end* gets, where distance is how close any part of it gets. Null for a structure with no curve skeleton (--skeletons), and for an instance whose skeleton is a closed loop and so has no tips. Read up to the run's reach, like distance. |
| `distance_entity` | Structure of the instance this distance row is about. |
| `distance_hist_counts` | Per-instance voxel counts over the histogram range, as a JSON array of fixed-width bins. |
| `distance_hist_max` | Upper bound of the histogram range, shared by every instance of this structure measured to this target. |
| `distance_hist_min` | Lower bound of the histogram range, shared by every instance of this structure measured to this target. |
| `distance_label` | Label id of the instance being measured. |
| `distance_mean` | Mean distance in unit over the instance's voxels. Null unless distance histograms are enabled. |
| `distance_target` | Structure measured to; for the object mask this is the distance to the object boundary. |

## Contact rows

`row_type` contact: one row per touching pair of instances of one structure.

| Column | Meaning |
| --- | --- |
| `contact_entity` | Structure both instances of this pair belong to; a pair is always within one structure. |
| `contact_gap` | Gap of the pair in unit: the distance between the centres of their closest voxels, so instances sharing a face read one voxel. |
| `contact_label_a` | Label id of the first instance of the pair, the lower of the two. |
| `contact_label_b` | Label id of the second instance of the pair. |

## Baseline rows

`row_type` baseline: one row per object and target structure. The distance to the target from every voxel of the object: the reference the distance rows are read against.

| Column | Meaning |
| --- | --- |
| `baseline_excluded` | Structures left out of the baseline with --baseline-exclude. The baseline is the area in an object where structures could be. The target structure is always excluded. |
| `baseline_hist_counts` | The baseline distances as a histogram: a JSON array of voxel counts in equal bins from baseline_hist_min to baseline_hist_max. Draw the measured distances next to it to see whether they are closer than the baseline. |
| `baseline_hist_max` | Upper end of the baseline histogram, larger distances in the baseline area are accumulated in last bin. |
| `baseline_hist_min` | Lower end of the baseline histogram, always 0. |
| `baseline_mean` | Mean of the baseline distances in unit: how far from this structure a voxel of the object lies on average. Distances beyond the run's reach count as the reach. |
| `baseline_median` | Median of the baseline distances in unit: half of the object's voxels are closer to this structure than this. |
| `baseline_target` | The baseline: a reference to read the distances of this object against. It is the distance to this structure from every voxel of the object, not only from the voxels of instances, so it shows how far from the structure a point of the object lies anyway, because of the object's shape and where the structure sits. |
| `baseline_voxels` | How many voxels the baseline is made of: the object without the target itself and without the structures in baseline_excluded. |
