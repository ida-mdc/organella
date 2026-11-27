# Parameters of `organella process`

`organella process --help` lists the same options.

## Input

|  |  |
| --- | --- |
| `-o, --output FILE` | Where to write the report. Required. |
| `-p, --paths TEXT` | Subdirectory to import as its own group, repeatable. Becomes the default grouping in every chart. |
| `--object-mask NAME` | The mask that bounds each object. Other labels and masks are clipped to it. Polarity is measured from its centroid. |
| `--description TEXT` | What this data is and who it credits. The report page shows it above the first section. |
| `--object-noun WORD` | What one measured thing is called in the report, e.g. `cell`, or `nucleus/nuclei` for an irregular plural. Presentation only. |
| `--voxel-size-um Z,Y,X` | Voxel size in µm; `y,x` for a plane. Inferred from the source metadata when omitted. |
| `--entities NAMES` | Measure only these structures (entities), plus the object mask. |
| `--label-map FILE` | JSON of `{"1": "liver"}`, splitting one volume whose ids each mean a different structure into a structure per id. Only named ids become structures. |
| `--label-map-entity NAME` | Which structure `--label-map` splits. Needed only when a folder has more than one labelled structure. |

## What gets measured

|  |  |
| --- | --- |
| `--no-clip` | Measure outside the object mask too. Clipped to it by default. |
| `--no-instances` | Per-structure rows only: no instance, distance or baseline rows. |
| `--no-contacts` | Do not look for instances of one structure that touch. |
| `--contact-max-um T` | Largest gap between two instances of one structure that still counts as a contact. Default 0.5 |
| `--skeletons NAMES` | Structures to skeletonise, for branches, length and tortuosity. Opt-in: it is the most expensive thing in a run. |
| `--max-skeleton-voxels N` | Skip skeletons for instances above this voxel count. Default 500000 |
| `--skeleton-scale R` | How far around a traced path the skeleton reaches, in local radii. Default 3 |
| `--skeleton-const-voxels N` | Extra reach in voxels of the coarsest axis. Default 6 |
| `--skeleton-prune R` | Cut terminal branches shorter than R radii. 0 keeps all. Default 2 |
| `--polarity-spread` | Measure how widely each instance's voxels spread around its direction from the object centre. |
| `--distance-histograms` | Measure per-instance distance distributions, not just the minimum. |
| `--baseline-exclude NAMES` | Structures left out of the region that distances are compared against, e.g. `nucleus`, which an instance can never sit inside. |
| `--colours FILE` | Also spelled `--colors`. JSON of `{"mito": "#d62728"}`. The colours are stored in the report, so every chart draws that structure the same. Unnamed structures keep the built-in palette. |

## Geometry

All of it only with `--with-mesh`.

|  |  |
| --- | --- |
| `--with-mesh` | Write per-object geometry for the 3D views and Blender. Goes to `<output without .parquet>_meshes/` (`report_meshes/` for `report.parquet`), or to `--mesh-dir DIR`. |
| `--geometry-as NAME=KIND,...` | How a surface is stored: `mesh`, `ellipsoid` or `tube`, e.g. `vesicle=ellipsoid`. `+skeleton` also skeletonises. `*` stands for every structure not named, e.g. `*=mesh`. A structure not named is stored as whatever fits its shape. Measurements do not change. |
| `--mesh-dir DIR` | Where the geometry goes. Default `<output without .parquet>_meshes`. |
| `--mesh-max-vertices N` | Max number of vertices per surface. Default 0: no cap. |
| `--mesh-smooth-sigma SIGMA` | Gaussian sigma in voxels of the finest axis before marching cubes, or `Z,Y,X`. Default 0.7. 0 turns it off. |
| `--mesh-step-size N` | Marching-cubes step size; 1 is full resolution. Default 1. |
| `--mesh-target-reduction F` | Fraction of faces removed by decimation, from 0 up to but not including 1. Default 0.8. |
| `--mesh-level L` | Iso-surface level on the signed distance field. Default 0. |
| `--multires-min-vertices N` | Meshes with this many vertices or more are also written as levels of detail, which the viewer loads by range as the camera moves in. Default 6000; 0 writes none. |
| `--multires-fragment-vertices N` | Vertices a fragment of those levels aims at. Default 12000. |
| `--mesh-workers N` | Worker processes that mesh and simplify surfaces, which threads cannot do in parallel. Default: one per thread; 0 does it all in the main process. |
| `--reuse-geometry` | Keep a geometry file from an earlier run if it was made with the same settings. |

## Volumes too big to hold

Zarr and N5 stores are read a chunk at a time, so memory follows the chunk and not the volume.

|  |  |
| --- | --- |
| `--chunk-edge N` | Voxels along an edge of the chunks the volume is read in. Must exceed the reach in voxels; memory per thread grows with its cube. Default 128. |
| `--reach-um D` | How far a distance to another structure is exact, in µm. Default 1. Past it a distance reads as the reach. |
| `--cache-gb G` | Memory in GB for decoded chunks of a Zarr or N5 store. Default 2. |

## The run

|  |  |
| --- | --- |
| `--threads N` | Most threads the run uses. Default: one per core. |
| `--scheduler ADDRESS` | Run the work on a dask.distributed cluster whose scheduler is at `ADDRESS` (`tcp://host:8786`), not on this machine's threads. Needs the `distributed` extra: `pip install 'organella[distributed]'`, or `uv sync --extra distributed` in a clone. |
| `--resume` | Skip objects an interrupted run already measured. Each object's rows go to `<output without .parquet>_parts/` as it finishes and are removed once the report is written. |


# Parameters of `organella cells`

`organella cells --help` lists the same options. The ones every run needs are `--source`, `--entity`, `--membrane`, `--seed` and `--scale`.

|  |  |
| --- | --- |
| `--source ARRAY` | The image array, without a scale level, e.g. `em/fibsem-uint16`. |
| `--membrane ARRAY` | The plasma membrane, e.g. `labels/pm_seg`. A thin surface is enough. |
| `--seed ARRAY` | One blob per cell, e.g. `labels/nucleus_seg`. |
| `--outside ARRAY` | The space around the cells, e.g. `labels/ecs_seg`. Optional. |
| `--entity NAME=ARRAY` | A structure to measure in every cell, repeatable, without a scale level. |
| `--instances NAMES` | Structures that are sets of instances (labels in every cell). |
| `--masks NAMES` | Structures that are one region each, not a set of instances. |
| `--scale LEVEL` | The scale level every cell is measured at. |
| `--mask-scale LEVEL` | The level the label arrays are read at to derive the cells. They must fit in memory. Default: `--scale`. |
| `--name WORD` | What the derived mask is called. Default `cell`. |
| `--prefix WORD` | Folders are `<prefix>_01`, `<prefix>_02`, ... Default `cell`. |
| `--min-seed-um3 V` | Smallest seed that counts as a cell, in µm³. Default 40. |
| `--wall-voxels N` | How far the membrane is thickened, in voxels at `--mask-scale`. Default 3. |
| `--max-membrane-um D` | Nothing further than this from a membrane is part of a cell. Default 0: off, because it clips the middle of a cell the volume cuts off. |
| `--drop-edge` | Leave out cells the volume cuts off. They are kept and marked in their manifest by default. |


# The other commands

| | |
| --- | --- |
| `organella dry-run DIR` | `-p`, `--object-mask` and `--voxel-size-um` as for `process`. |
| `organella mesh DIR -o OUTDIR` | The input, skeleton and geometry options of `process` (everything under *Geometry*, `--skeletons` and its tuning, `--threads`, `--mesh-workers`, `--scheduler`). It measures nothing else and writes no report. |
| `organella merge REPORTS... -o FILE` | `-o` only. |
| `organella pyramids FOLDER...` | `-j, --jobs N`: objects worked on at once. Default 1. |
| `organella view REPORT` | `--port N`, default 8052; `--no-browser`. |
| `organella -v` | Before any command: a traceback for every failed object. Also `ORGANELLA_VERBOSE=1`. |
