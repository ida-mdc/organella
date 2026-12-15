# Parameters of `organella process`

`organella process --help` lists the same options.

## Input

|  |  |
| --- | --- |
| `-o, --output FILE` | The report file to write. |
| `-p, --paths TEXT` | A subfolder of INPUT that is one group of objects, e.g. control. Repeat it for each group; the report's charts compare the groups. |
| `--object-mask NAME` | The structure that outlines each object, e.g. pm for a cell. Everything else is clipped to it, distances to it read as depth, and polarity is measured from its centre. |
| `--description TEXT` | Text shown at the top of the report: what the data is, who made it, how to cite it. |
| `--object-noun WORD` | The word the report uses for one measured thing, e.g. cell; give an irregular plural as nucleus/nuclei. |
| `--voxel-size Z,Y,X` | Voxel size (Z,Y,X, or Y,X for a plane), in `--unit`, for images that do not store it, or to replace what a Zarr or N5 manifest says. The files' own value is used when left out, and is converted to µm whatever unit the file names. |
| `--unit TEXT` | What `--voxel-size` is measured in, as plain text: `um` (the default), `nm`, `mm`. The whole report is in it: lengths, areas as its square, volumes as its cube. Nothing is converted, so the numbers are in `--unit` only because `--voxel-size` was given in it. A size read from image files is always µm; a store manifest may declare another, and then `--unit` alone names it. |
| `--entities NAMES` | Measure only these structures, e.g. mito,er. The object mask is always included. |
| `--label-map FILE` | JSON like {"1": "liver"} for one label image whose ids are different structures: each named id becomes a structure of its own. |

## What gets measured

|  |  |
| --- | --- |
| `--min-voxels N` | Treat labels with fewer voxels than this as background: they get no row and count for nothing, not even as a target of distances. Removes the specks a segmentation leaves, whose size and shape values mean little. 0 keeps every label. Default 0. |
| `--min-volume V` | Like `--min-voxels`, but a size in the report's unit cubed (squared for 2D data), so one value keeps the same labels at any voxel size. With both, a label has to pass both. Default 0. |
| `--no-instances` | Measure whole structures only: no per-instance, distance or baseline rows. Much faster for large label images. |
| `--skeletons NAMES` | Structures whose instances are reduced to a centre line, e.g. mito,er. Gives branch count, cable length and tortuosity, and the line drawn in 3D. Slow, so off unless asked for. |
| `--distance-histograms` | For each instance and target structure, store the distribution of all its voxels' distances to that structure instead of only the nearest, to show where along an instance it is close. |
| `--baseline-exclude NAMES` | Structures excluded from the baseline, the distance read at every point of the object that instances are compared with. Name structures an instance cannot sit in, e.g. nucleus. |
| `--colours FILE`, `--colors` | JSON like {"mito": "#d62728"} that fixes a colour per structure; every chart and the 3D view then draw it that way. |

## Geometry

All of it only with `--with-mesh`.

|  |  |
| --- | --- |
| `--with-mesh` | Also write the surfaces the viewer draws in 3D, into a folder beside the report. |
| `--geometry-as NAME=KIND,...` | How each structure is drawn in 3D: NAME=KIND with KIND mesh, ellipsoid or tube, e.g. vesicle=ellipsoid,mito=tube. Add +skeleton to also trace one; * stands for every structure not named. Those not named get an ellipsoid or tube where it matches the voxels, else a mesh; a named kind is drawn as asked. Measurements are the same. |
| `--geometry-only` | Write only the geometry, for a report that exists: nothing else is measured and no report is written. `-o` names that report, so the geometry lands where `--with-mesh` put it. |
| `--mesh-dir DIR` | Folder for the geometry. Default: the report name without .parquet, plus _meshes. |
| `--mesh-smooth-sigma SIGMA` | Gaussian blur applied before a surface is extracted, as the standard deviation in voxels of the finest axis (or Z,Y,X). It rounds off voxel steps; too much erases thin structures. 0 is none. Default 0.7. |
| `--mesh-target-reduction F` | Share of triangles removed after extraction to keep files small, from 0 up to but not including 1: 0.8 removes four in five. Default 0.8. |
| `--multires-min-vertices N` | Surfaces with at least this many vertices also get coarser copies, so the viewer draws the coarse one from far away and loads detail as you zoom in; 0 writes none. Default 6000. |
| `--mesh-workers N` | Processes that extract and simplify surfaces. Meshing cannot share threads, so it runs in separate processes. Default: one per thread; 0 meshes in the main process. |
| `--reuse-geometry` | Skip rebuilding an object's geometry when an earlier run already made it with the same settings. |

## Volumes too big to hold

Zarr and N5 stores are read a chunk at a time, so memory follows the chunk and not the volume.

|  |  |
| --- | --- |
| `--chunk-edge N` | Edge length, in voxels, of the blocks a Zarr or N5 volume is processed in. Must exceed the reach in voxels; larger blocks use more memory per thread. Default 128. |
| `--reach D` | How far to look for the nearest instance of another structure, in the report's unit. An instance farther away is recorded as exactly this far, and a Zarr or N5 volume is read in blocks that overlap by this much. Without it distances are exact however far they are and the whole object is one block, which needs memory for the whole volume. |
| `--contact-max T` | Required when an object has labelled structures, unless `--no-contacts`. Two instances of one structure count as touching when the gap between them is at most this, in the report's unit. Gaps up to it are recorded, and the report page groups instances by any gap below it. |
| `--cache-gb G` | Memory kept for chunks of a Zarr or N5 store already read, in GB. More means fewer repeated reads. Default 2. |

## The run

|  |  |
| --- | --- |
| `--threads N` | How many threads work at once. Default: one per core. |
| `--cells N` | How many cells are measured at the same time, each in a process of its own (default: one per 4 cores, up to 8; 1 measures them one after another, each spread over all the threads). With --scheduler every cell is sent to the cluster at once and the workers decide how many run. A cell is not started while those running are estimated to use more than 70% of this machine's memory. |
| `--scheduler ADDRESS` | Run on a dask.distributed cluster, e.g. tcp://host:8786, to use many machines: every cell is sent to it as one task, or, when a cell in a Zarr or N5 store with a --reach is estimated too big for a worker's memory, as a graph spread over all the workers (measured faster as a task whenever it fits: spreading costs more than the cores save). The workers need the same file system as the run. Without it the cells run in processes of this machine. Needs the 'distributed' extra: pip install 'organella[distributed]'. |
| `--resume` | Continue an interrupted run: objects already measured with the same settings are not measured again. Each object's rows are kept in <report name>_parts/ until the report is written. |


## Advanced

Accepted by `organella process` but not listed in its `--help`: the defaults are meant to work.

| | |
| --- | --- |
| `--label-map-entity NAME` | The structure --label-map splits, when the folder has more than one label image. |
| `--no-clip` | Also measure what lies outside the object mask. By default everything is clipped to it. |
| `--no-contacts` | Skip finding instances of one structure that touch each other. |
| `--max-skeleton-voxels N` | Instances with more voxels than this are not skeletonised, which keeps one huge instance from dominating the run time. Default 500000 |
| `--skeleton-scale R` | Width of the band around a traced path that counts as covered, in multiples of the instance's local radius: a thick part covers a wide band, a thin one a narrow band. Whatever is left uncovered starts the next side branch, so larger gives fewer side branches. Default 3. |
| `--skeleton-const-voxels N` | Fixed distance, in voxels, added to that band. It matters for thin parts, where scale times radius is only a voxel or two. Larger gives fewer short side branches. Default 6. |
| `--skeleton-prune R` | Remove side branches shorter than this many radii, which are usually bumps on the surface; 0 keeps all. Default 2 |
| `--polarity-spread` | Also record how widely each instance's voxels spread in direction as seen from the object centre, not only the direction of its centre. |
| `--mesh-max-vertices N` | Upper limit on the vertices of one surface; 0 is no limit. Default 0: no cap. |
| `--mesh-step-size N` | Extract surfaces from every n-th voxel; 1 uses them all. Larger is faster and coarser. Default 1. |
| `--mesh-level L` | Where the surface sits relative to the edge of the segmentation, in the report's unit: 0 is on the edge, positive moves it inwards, negative outwards. Default: chosen for each instance so that the surface encloses about the instance's own voxels. |
| `--multires-fragment-vertices N` | About how many vertices each piece of those coarser copies has; the viewer loads them piece by piece. Default 12000. |


# Parameters of `organella cells`

`organella cells --help` lists the same options. The ones every run needs are `--entity`, `--membrane`, `--seed` and `--scale` (`--whole-volume` takes the place of the membrane and the seed).

|  |  |
| --- | --- |
| `--source ARRAY` | The raw image array, e.g. `em/fibsem-uint16`. Optional and never read: it is only written into each cell's manifest. Voxel size and shape come from the `--entity` arrays. |
| `--membrane ARRAY` | The plasma membrane array, e.g. labels/pm_seg. Marks where one cell ends and the next begins; a thin surface is enough. |
| `--seed ARRAY` | An array with one blob inside each cell, e.g. labels/nucleus_seg. Every cell grows from one of them. |
| `--whole-volume` | Do not cut cells apart: the whole volume is one object. For a volume whose membrane does not close round its cells, so that any cut would be made up. `--membrane` and `--seed` are not needed. |
| `--outside ARRAY` | The space between and around the cells, e.g. labels/ecs_seg. Optional; it stops cells from growing into it. |
| `--entity NAME=ARRAY` | A structure to measure in every cell, as NAME=ARRAY, e.g. mito=labels/mito_seg. Repeat it for each structure; give the array without the scale level. |
| `--instances NAMES` | Which of the --entity names are label images, with one value per instance, e.g. mito,er. |
| `--masks NAMES` | Which of the --entity names are one region each, e.g. nucleus. |
| `--scale LEVEL` | The resolution level every cell is measured at, e.g. s3. Higher levels are coarser and faster. |
| `--mask-scale LEVEL` | The level the cells are found at, e.g. s4. It is read whole into memory, so choose one that fits; the cells are then measured at --scale. Default: --scale. |
| `--name WORD` | The name of the cell mask that is written for each cell. Default `cell`. |
| `--prefix WORD` | The cell folders are named <prefix>_01, <prefix>_02, and so on. Default `cell`. |


## Advanced

Accepted by `organella cells` but not listed in its `--help`: the defaults are meant to work.

| | |
| --- | --- |
| `--min-seed-um3 V` | Blobs smaller than this, in µm³ whatever `--unit` says, are not taken as a cell. Default 40. |
| `--wall-voxels N` | How much the membrane is thickened before cells are separated, in voxels at --mask-scale, so that gaps in it do not let cells run together. Default 3. |
| `--max-membrane-um D` | Voxels farther than this from any membrane, in µm, are left out of a cell. Always µm, whatever `--unit` says. Default 0: off, because it clips the middle of a cell the volume cuts off. |
| `--drop-edge` | Leave out cells that touch the edge of the volume. By default they are kept and marked in their manifest. |


# The other commands

| | |
| --- | --- |
| `organella dry-run DIR` | `-p`, `--object-mask` and `--voxel-size` as for `process`. |
| `organella edit REPORT` | `--description` and `--colours` as for `process`; at least one. |
| `organella merge REPORTS... -o FILE` | `-o` only. |
| `organella pyramids FOLDER...` | `-j, --jobs N`: objects worked on at once. Default 1. `--remake`: make the merged levels of every tileset again, also where they pass the check. `--check`: list what is wrong with the levels (a level under a twentieth of the vertices of the one below, or with less error) and change nothing; exit 1 if anything is. |
| `organella view REPORT` | `--port N`, default 8052; `--no-browser`. |
| `organella -v` | Before any command: a traceback for every failed object. Also `ORGANELLA_VERBOSE=1`. |
