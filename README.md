# Organella: measure segmented objects and how they relate

<img src="https://raw.githubusercontent.com/ida-mdc/organella/main/docs/organella.png" alt="A figure drawn entirely out of organelles, holding a measuring tape" align="right" width="190">

Organella measures segmented objects, in 2D or 3D, one or a batch. It writes one report with distributions,
distances, contacts and a 3D view. It was built for the organelles of single cells.

Status: alpha. MIT licence. Organella is a command line tool: the report and geometry files are its interface.

### Online viewer: https://ida-mdc.github.io/organella/

Drop a local report on it. Nothing is uploaded; the page runs in your browser.

### Example report: seven mouse β cells, from Müller et al.

- **[As figures (atlas)](https://ida-mdc.github.io/organella/atlas/report.html?report=betacells_20261222)**: the report laid out as paper figures.
- **[In the viewer](https://ida-mdc.github.io/organella/?data=https%3A%2F%2Fhifis-storage.desy.de%2FHelmholtz%2FHIP%2Fcollaborations%2FOrganella%2Freports%2Fbetacells_20261222.parquet)**: the same report, section by section.
- [The earlier report](https://ida-mdc.github.io/organella/v0.3.0/?data=https%3A%2F%2Fdcache-doma-door01.desy.de%2FHelmholtz%2FHIP%2Fcollaborations%2FOrganella%2Freports%2Fmueller-betacells.parquet), in the page of the release that made it.

FIB-SEM, seven cells grouped in two conditions (stimulated with low and high glucose) and
segmented into plasma membrane, nucleus, Golgi apparatus, mitochondria, insulin secretory
granules, microtubules, centrioles and axoneme.

Or try the viewer on two synthetic datasets with known answers, in [3D](https://ida-mdc.github.io/organella/?data=examples/synthetic-3d.parquet) and in [2D](https://ida-mdc.github.io/organella/?data=examples/synthetic-2d.parquet) (made by the tests, not biology).

<br clear="right">

## Screenshots from the reports

|  |  |
| --- | --- |
| [![The 3D view of a cell](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-3d.png)](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-3d.png)<br>**The object in 3D**, with `--with-mesh`. | [![Composition per object and boxes per group](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-distributions.png)](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-distributions.png)<br>**Composition, and groups compared**, with plots for shape and relationship metrics. |
| [![The instance gallery](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-instances.png)](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-instances.png)<br>**A gallery of individual instances**, sortable by any metric, with inspectable skeletons. | [![Voxel-distance histograms](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-voxel-distances.png)](https://raw.githubusercontent.com/ida-mdc/organella/main/docs/report-voxel-distances.png)<br>**A structure's voxels binned by distance** to another structure. |

## Try it

Install (Python 3.11 or newer):

```bash
uv tool install organella      # or: pip install organella
```

Try it without installing: `uvx organella --help`.

Check the input, measure, view. The `-p` options name the group folders of a grouped batch (see [Your input](#your-input)):

```bash
organella dry-run experiment/ -p control -p treated --object-mask pm
organella process experiment/ -p control -p treated --object-mask pm -o report.parquet --contact-max 0.5 --with-mesh
organella view report.parquet
```

`process` prints where the report is, how many objects it holds and how long it took. A failed object is one line (its
id and the error) and exit code 1; `-v` (or `ORGANELLA_VERBOSE=1`) adds its traceback. The report holds the other objects.

Most important processing arguments:

|  |  |
| --- | --- |
| `--object-mask pm` | The mask that bounds each object. Other structures are clipped to it. It is the origin of every distance and of polarity. A label image gives one object per label. |
| `-p control -p treated` | Subdirectories to import as groups. That grouping becomes the default comparison in every chart. |
| `--voxel-size 0.1,0.02,0.02` | Voxel size, `z,y,x` for a volume, `y,x` for a 2D image, in µm unless `--unit` says otherwise (`--unit nm`). Read from the file when left out, and then converted to µm. |
| `--skeletons mito,ER` | Trace and measure the skeletons of these structures. |
| `--entities mito,ER` | Measure only these structures (and the object mask). |
| `--with-mesh` | Write the geometry the viewer draws in 3D, to `<output without .parquet>_meshes/`. |

Every argument is listed in [docs/parameters.md](docs/parameters.md) and in `organella process --help`.

**Check the input first.** `dry-run` reads image headers only and prints, per object:

- the label and mask structures found (`*` marks the object mask),
- which structures are missing in which objects.

It exits with `1` if any object cannot be analysed.

```text
control/object_a
  source  sample.tif   [0.7 Mvoxels]
  labels  granule, mito
  masks   golgi, nucleus, pm*

...

treated/object_d
  source  sample.tif   [0.7 Mvoxels]
  labels  granule, mito
  masks   golgi, pm*

===== 4 object folder(s) =====  (* = object mask)
  label:granule            4/4
  label:mito               4/4
  mask:golgi               4/4
  mask:nucleus             3/4   <- missing in some objects
  mask:pm                  4/4
```

## Words used

|  |  |
| --- | --- |
| **object** | One measured thing: a folder of images, usually one cell. `--object-noun cell` renames it in the report. |
| **structure** | One segmented kind of thing in an object, named by its file (`mito`, `nucleus`, `pm`). Option and column names say *entity* (`--entities`, `entity_name`) for the same thing. |
| **label** / **mask** | A *label* image gives every instance its own value; a *mask* is one region, 0 or 1. |
| **instance** | One labelled item of a structure: one mitochondrion. Masks have none. |
| **object mask** | The mask that outlines the object (`--object-mask pm`). With one, everything is clipped to it, distances to it read as depth, and polarity is measured from its centroid. Without one, the object is everything segmented, and nothing is clipped. |
| **unit** | What every length in a report is in: µm when the voxel size comes from the files, otherwise whatever `--unit` says it was given in (nothing is converted). Areas are the unit squared and volumes its cube. The report's footer records it (`organella_unit`); column names carry none, so `volume` is in unit³. |
| **reach** | How far a distance to another structure is exact (`--reach`, optional). A farther instance reads as exactly the reach and is flagged `distance_beyond_reach`; without a reach every distance is exact and the whole object is one block. |
| **baseline** | The same distance, taken at every voxel of the object. It shows what "close" means when a structure can sit anywhere. |

## What a run cost

The report's footer (`organella_processing_stats`, key `resources`) records the wall and CPU time of the run, the peak memory of its largest process, the cores and memory of the machine, the seconds of each step, and the versions. The page prints them at the bottom. Merged reports add the runs up: the longest wall time, the CPU time and step times summed, the largest peak. Peak memory covers this machine's processes, not a `--scheduler` cluster's workers.

## Versions

A report opens in the viewer of the Organella version that made it. Every release keeps its own viewer online.

| Link | Opens |
|---|---|
| <https://ida-mdc.github.io/organella/> | reports made with the latest Organella |
| <https://ida-mdc.github.io/organella/atlas/> | the same reports, laid out as paper figures |
| <https://ida-mdc.github.io/organella/v0.3.0/> | reports made with Organella 0.3.0 (every release has such a link) |
| <https://ida-mdc.github.io/organella/versions.html> | the list of all release links |

Opening an older report in the latest viewer shows a message with a link to that list.

## Open a report

- `organella view report.parquet` serves the report, its geometry and the page, and opens it.
- Or drop `report.parquet` on <https://ida-mdc.github.io/organella/>. Nothing is uploaded. For the 3D sections press
  **Add geometry** and pick the `report_meshes` folder (or the `geometry.parquet` files).
- To share: send `report.parquet` with its `report_meshes/` folder, or upload both unchanged and open the page with
  `?data=<url of the parquet>`. The geometry is found next to it as `<name>_meshes/`.

The page has six sections: Overview, Looking at a single cell, Structure by structure, Contact groups of one structure, Polarity
and List of files. The header, with the controls below, stays in view while you scroll.

- **Group plots by** splits the charts by group, by object, or pools everything (the default for a report without groups and
  more than eight objects).
- **Show as** switches the charts between boxes and histograms. **Significance** adds Mann-Whitney brackets.
- Boxes are every instance of a group. Diamonds are one cell's median, and only those enter a p-value.
- Each chart has a **3D** button that shows what it measures on one cell, and a *Where this comes from* fold.
- The **Instances** tab is a gallery of individual shapes, sortable by any metric.

**Distances against the baseline**

The per-voxel distance panels show how close every point of the object is to a structure. Read instances against them.
`--baseline-exclude NAME` leaves a structure (for example the nucleus) out of that region.

**Polarity** is measured from the object mask's centroid, towards a structure you pick: that direction is 0°.

- **R** is how tightly a structure's directions agree. **V** is R signed by leaning towards (+1) or away from (-1) the
  reference. Both come from [Polarity-JaM](https://www.polarityjam.com)
  ([Giese et al., *Nat Commun* 2025](https://doi.org/10.1038/s41467-025-56643-x)) and are drawn in one plot.
- The circular maps are one per object: nothing in the data fixes the rotation about the axis.

## Your input

An object is a folder of images. Entity files are named `<prefix>_<name>_<kind>.tif`, where `<prefix>` is the source image
basename and is taken off the front: in `s0011_rib_left_11_mask.tif`, `s0011` is the prefix and `rib_left_11` the structure.

| File | Read as |
| --- | --- |
| `<prefix>_<name>_label.tif` or `_labels.tif` | A label image: background 0, each instance its own value. |
| `<prefix>_<name>_mask.tif` | A binary image: 0 or 1. |

```text
my_cell/
  sample.tif
  sample_mito_label.tif
  sample_nucleus_mask.tif
  sample_membrane_mask.tif
```

| Layout | Example | `-p` imports |
| --- | --- | --- |
| One object | `my_cell/` | - |
| Flat batch | `cells/cell_a/`, `cells/cell_b/` | - |
| Grouped batch | `experiment/control/cell_a/`, `experiment/treated/cell_b/` | the group folders |

**More ways in**

- **Other formats:** NIfTI (`.nii`, `.nii.gz`), NRRD and MetaImage are read through SimpleITK. Spacing is read as mm.
- **Structures in a subfolder:** a `segmentations/`, `segmentation/`, `masks/` or `labels/` folder beside the source
  image. The folder name says label or mask, and there is no prefix to strip.
- **A remote store, read as a crop:** a folder with one `source.json` and no images names an N5 or Zarr store (local or
  S3), its arrays and the window to read.

```json
{
  "store": "s3://janelia-cosem-datasets/jrc_hela-2/jrc_hela-2.n5",
  "scale": "s0",
  "crop": "3712:4224,256:768,5760:6272",
  "source": "em/fibsem-uint16",
  "entities": { "mito": "labels/mito_seg", "er": "labels/er_seg" }
}
```

An optional `"group": "lean"` puts the object in that group, as `-p` does for image folders.

**Cells cut out of a published volume**

Public segmentations rarely ship a filled cell. `organella cells` derives a cell mask with one label per cell and writes one
object folder; `process` reports each cell as its own object. Pixels stay in the store and are read by `process`.
`organella cells --help` lists every option.

```sh
organella cells s3://janelia-cosem-datasets/jrc_jurkat-1/jrc_jurkat-1.n5 groups/jurkat \
    --prefix jurkat --source em/fibsem-uint16 \
    --membrane labels/pm_seg --outside labels/ecs_seg --seed labels/nucleus_seg \
    --scale s3 --mask-scale s4 \
    --entity mito=labels/mito_seg --entity er=labels/er_seg --entity nucleus=labels/nucleus_seg \
    --instances mito,er,nucleus
organella process groups/jurkat -o jurkat.parquet --object-noun cell --skeletons mito --contact-max 0.5 --with-mesh
```

`jurkat.sh` in the organella-examples repository runs all eight structures of that dataset.

- A nucleus (at least `--min-seed-um3`) seeds each cell. The membrane and the extracellular space are walls. Touching
  cells are cut apart by a watershed.
- A cell the volume cuts off is marked `touches_volume_edge`: its volume is a lower bound. `--drop-edge` leaves it out.
- The masks are derived, not published; check one by overlaying it on the image.

## Output

```text
report.parquet                                 # rows per object, structure, instance and contact
report_meshes/<object>/geometry.parquet        # with --with-mesh
report_meshes/<object>/tiles/<structure>.3tz   # big meshes only: levels of detail
report_meshes/<object>/settings.json           # fingerprint for --reuse-geometry
```

`<object>` is the sample id: `<group>-<folder>` with groups (`control-object_a`), the folder name without.

- `report.parquet` holds everything measured, as six row types at three levels (table below). Every column is
  explained in [docs/metrics.md](docs/metrics.md).
- Each `geometry.parquet` holds, for one object, a surface per instance (an outline for a 2D object), the skeletons, and
  the touching pairs. Big meshes also get levels of detail as 3D Tiles (`.3tz`).

| `row_type` | `obs_level` | one row per |
| --- | --- | --- |
| `object` | 0 | object folder: extent, provenance, and the whole-object totals |
| `entity` | 1 | structure, by name: volume, surface area, sphericity, instance counts |
| `instance` | 2 | labelled instance: its own size, shape, polarity and nearest neighbour |
| `distance` | 2 | instance × target structure: how far that instance is from it |
| `contact` | 2 | touching pair of instances of one structure, with their gap |
| `baseline` | 2 | object × target structure: how far every point of the object is from it, the reference of the distances |

## Commands

| | |
| --- | --- |
| `organella cells STORE OUTDIR` | Label every cell of a chunked volume, in one object folder. |
| `organella dry-run DIR` | What would be analysed, reading image headers only. |
| `organella process DIR -o REPORT` | Analyse a batch, write the report. `--geometry-only` redoes just the 3D geometry of a report you already have. |
| `organella view REPORT` | Serve the report, its geometry and the page, and open it. `--port N` (default 8052), `--no-browser`, `--version2` for the atlas page. |
| `organella page [FILE]` | Write the standalone page (default `organella_report.html`) and print its path. |

**Advanced**

| | |
| --- | --- |
| `organella merge REPORTS... -o OUT` | Join the reports of objects measured in separate runs, e.g. one Slurm job per cell. An object in two reports is refused. |
| `organella pyramids FOLDER...` | Add coarser levels of detail to finished geometry, so a structure of thousands of small instances draws far away at a fraction of the cost, and make again any coarse level that is wrong. `--check` only says what is wrong. |
| `organella edit REPORT` | Change the `--description` or the `--colours` of a finished report. |

`organella --version` prints the version. Exit code 0 is success, 1 means an object failed or `dry-run` found a problem,
2 is a usage error.

## Development

See [DEVELOPING.md](DEVELOPING.md). Linux is tested; Windows and macOS are built in CI, and nobody has confirmed the
result yet. The public datasets, cluster scripts and landing pages are in the organella-examples repository.

## Blender

`geometry_to_blender.py` imports an object's `geometry.parquet`. It is in the repository, not in the pip package:
download it from GitHub. It needs Blender with `pandas` and `pyarrow` in Blender's own Python
(`<blender>/python/bin/python3 -m pip install pandas pyarrow`), and geometry from a **3D** object. A 2D object carries
outlines, which Blender has no use for.

- Meshes, ellipsoids and tubes are all imported; the last two are turned into triangles the way the report page draws them.
- The instances of one structure in one cell are one Blender object (`<cell>_<structure>_labels`), a whole-structure mask is `<cell>_<structure>_mask`.
- Each object carries `organella_n_mesh`, `organella_n_ellipsoid` and `organella_n_tube`: how many of each it was made of.
- CI runs the script in Blender (the `bpy` module), saves and reopens the scene, exports it and compares the geometry with the file's.

```bash
blender --background --python geometry_to_blender.py -- geometry.parquet [out.blend] [out.png]
```

Or open the script in Blender's Script Editor, set `GEOMETRY_PATH` (optionally `OUT_BLEND`,
`OUT_RENDER`) and run it with `Alt+P`.


## Background

Organella is the successor of [CellSketch](https://github.com/betaseg/cellsketch), published in:

- [Müller et al. 2021](https://rupress.org/jcb/article/220/2/e202010039/211599/3D-FIB-SEM-reconstruction-of-microtubule-organelle): 3D FIB-SEM reconstruction of microtubule–organelle interaction in whole primary mouse β cells, Journal of Cell Biology 220 (2), e202010039
- [Müller, Schmidt et al. 2024](https://www.nature.com/articles/s41596-024-00957-5): Modular segmentation, spatial analysis and visualization of volume electron microscopy datasets, Nature Protocols 19 (5), 1436-1466
