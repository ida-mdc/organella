# Developing organella

## How a run goes

```text
 source ──▶ prepare ──▶ metrics, in order ──▶ rows ──▶ sink ──▶ report.parquet ──▶ the page
 (folder,    (rechunk,    sizes, surface, …,            (report file
  store)      clip,        distances                     + geometry file)
              drop specks)
```

`run/process.py` takes each sample from a **source**, **prepares** it (`run/prepare.py`) and **measures** it (`run/measure.py`), then gives
the rows to the **sinks** that write the report (`report/sink.py`) and the geometry (`geometry/writer.py`).
Everything is a lazy dask array until a metric computes it, a chunk at a time.

`run/measure.py` runs the metrics in order. Each one is a file in `plugins/metrics/` with a class that says:

```python
class Depth:
    NAME = "depth"
    NEEDS = ("centroids",)        # products of earlier metrics it reads from `found`
    PROVIDES = ()                 # products it leaves for later metrics and the geometry
    ROWS = (RowType.ENTITY,)      # the row types it writes columns to
    COLUMNS = {}                  # (metrics from other packages) what each column it writes means; a run refuses one nobody describes

    def measure(self, sample, settings, found) -> Result: ...
```

`sizes` comes first: it makes the object row, a row per structure and a row per instance, and leaves `stats` (each instance's count,
centroid, moments and box), which the other metrics work from. Every later metric adds columns to those rows, joined on their keys
(`RowType.keys`: the structure's name, or the structure and the instance's label). `contacts` and `distances` also write rows of their own.
The geometry is written once no metric is left that changes the rows it reads, while `distances` runs.

## Where things are

```text
src/organella/
  core/         the vocabulary. Types and contracts only: no file is read, no array computed.
                  voxel, structure, sample    what a measured object is made of
                  settings, rows              what a run is configured with; the kinds of row and the keys that identify one
                  columns                     what the size and shape columns are called in 2D and 3D
                  source                      SampleRef and SourceOptions
                  contracts                   the protocols: SampleSource, SourceKind, Metric (and the Result a metric returns)
  progress.py   the lines in the log that say where a long run is
  arrays/       operations on lazy arrays that know nothing of the report
                  aggregation                 the one shape of a metric over chunks (chunk, merge, finish) and the runner that reads each chunk with its halo
                  chunks, aggregation        walking the chunks of an array and merging what each reports; the box around one instance
                  distance_field              the distance to a target, exact or up to a reach
  plugins/      what a run is made of that can be added to
    registry.py                              lists the built-in metrics and sources, and finds those other packages register
    metrics/       one file per metric, in the order a run takes them:
                   sizes, surface, elongation, position, skeletons, polarity, contacts, depth, distances
    sources/       folder, store             the two kinds of source
                   readers, label_map, voxel_size, store_metadata, cell_mask, survey    reading images and stores, and what a batch holds
  report/       the report file: file (read, write, merge), footer, sink, and the text of every column (column_descriptions)
  geometry/     the geometry file and what goes in it: surfaces, levels of detail, tilesets, payloads, writer, the meshing workers
  cells/        cutting the cells of a volume apart (derive) and writing them as object folders (cut, folders)
  run/          process (the run), prepare, measure (the metrics of one sample), parts (resume)
  viewer/       build.py and server.py: they assemble the report page from viewer/ and serve it
  cli/          the commands; options.py holds the options they share, group.py loads each command when it is used
viewer/         the report page's sources (src/, styles/, assets/, index.html); see below. viewer/checks/ holds the node checks the viewer tests run
atlas/          the report as paper figures (report.html, report.js, kit/, figures/); see below
tests/          the folders mirror src/organella; conftest.py, synthetic.py and the end-to-end and real-data tests are at the top
tools/import_graph.py   the import rule below, checked by tests/test_layers.py
examples/       the synthetic demo only; the public datasets, cluster scripts and the landing page are in the organella-examples repository,
                and the paper is its own repository
```

Dependencies point inward, layer by layer:

- `core` imports nothing of ours, and neither do `progress` and `code_version` (the digest of the measuring code that kept rows and geometry are matched against).
- `arrays` imports those.
- `plugins` and `report` import those.
- `cells` and `geometry` import those.
- `run` imports all of the above; `viewer` comes after it, and `cli`, which starts everything, last.

A package imports only packages of an earlier layer, never a sibling in its own layer, and there are no import cycles.
`tests/test_layers.py` fails on an import that breaks this (`python tools/import_graph.py --graph` prints the edges).

A new input format is a `SourceKind` (a `SampleSource` that says whether it reads a path); a new metric is a `Metric`.
An installed package registers either with an entry point (`organella.sources`, `organella.metrics`; see `plugins/registry.py`).

## Where a number comes from

| Columns | Metric (`plugins/metrics/`) | On top of |
| --- | --- | --- |
| volume, total volume, instance count, object centre | `sizes.py` | `sizes.py` (counts, centroids, moments, boxes per chunk, merged) |
| surface area, sphericity (perimeter, circularity) | `surface.py` | ITK's Crofton estimate on the box of each instance |
| aspect ratio | `elongation.py` | the moments from `sizes` |
| centroid, distance to the closest same-type instance | `position.py` | the centroids from `sizes` |
| branches, length, tortuosity | `skeletons.py` | kimimaro (3D), a thinning (2D) |
| `polar_*`, polar spread, `polar_shape_*` | `polarity.py` | the object centre from `sizes` |
| `contact_*` | `contacts.py` | `arrays/distance_field.py` on the box of each instance |
| `polar_depth` | `depth.py` | the object mask's boundary |
| `distance_*`, `baseline_*` | `distances.py` | `arrays/distance_field.py` |

What each column means for a reader is in `report/column_descriptions.py`; `docs/metrics.md` is generated from it
(`python -m organella.report.column_descriptions docs/metrics.md`).

## Adding a metric

1. Write `plugins/metrics/<name>.py`: a class with `NAME`, `NEEDS`, `PROVIDES`, `ROWS` and `measure`, at the top of the file, and how
   it is computed below it. `elongation.py` is the smallest; `polarity.py` is a chunk report, a merge and a finish on
   `arrays/aggregation.py`: each chunk is read once with its halo and gives small per-label results that are added.
   Instance columns are a frame from `instance_columns(structure, labels, ...)` (`core/rows.py`); entity columns carry `entity_name`.
2. Add the class to `BUILT_IN` in `plugins/metrics/__init__.py`, after the metrics whose products it needs. The report's columns
   follow that order.
3. Describe each column in `report/column_descriptions.py`: a test fails for a column without a description.
4. If it takes an option, add a field to `Settings`, a click option in `cli/options.py` and its line in `settings_from()` there
   (every field is mapped by hand), and the option to `tests/cli/cli_options.json`, which pins the option list. The report page lists every numeric instance column by itself.
5. Test it on a tiny array with a known answer, in `tests/plugins/metrics/`.
6. Add the option to `docs/parameters.md`; `tests/cli/test_docs.py` fails without it.

## Setup

```bash
uv venv --python 3.12 .venv && source .venv/bin/activate
uv pip install -e '.[test]'
(cd viewer/checks && npm ci)     # the viewer tests need node
pytest
```

Then `organella process cells/ -o report.parquet --object-mask cell` and `organella view report.parquet`.
`python -m organella.viewer.build page.html` writes the standalone page.

## Tests

| Folder, file | What it pins down |
| --- | --- |
| `arrays/` | The chunked primitives (`test_aggregation.py`, `test_transform.py`) against the in-memory answer, across chunk borders |
| `plugins/metrics/` | Every metric on small arrays with a known answer, against scipy where one exists (`test_metrics.py`), and the computations of some on their own (`test_contacts.py`, `test_surface.py`, `test_skeletons.py`, `test_polarity.py`) |
| `plugins/sources/` | Reading input: TIFF, NIfTI, label maps, N5 and Zarr |
| `plugins/test_registry.py` | The metrics and kinds of source a run knows, one a package registers, and a metric placed before what it needs |
| `report/` | The report file: its columns, footer and descriptions |
| `run/` | A run end to end (`test_process.py`), resuming, and a run on a dask cluster |
| `geometry/` | The geometry file, the surfaces and payloads in it, the tile files and the mesh worker processes |
| `cells/` | Cells cut from a volume |
| `cli/` | The commands and their errors, the options parsed into `Settings`, and `test_docs.py`: every option and command is in the docs and every command has a first line that fits `--help` |
| `viewer/` | The page builds, its files respect their layers, a report draws in headless Chrome; the server answers byte ranges |
| `test_layers.py` | The import rule above |
| `test_end_to_end.py` | The command line on a synthetic 2D and 3D batch (`tests/synthetic.py`): every number in the report worked out again from the arrays, and every column of the report is one of them; the thread count changes nothing |

`conftest.py` makes one small object folder, the report measured from it, and the two synthetic reports.

`tests/synthetic.py` makes the synthetic batches (`make`) and checks a report against them (`check`): the sizes, centroids, distances and contacts from numpy and scipy, the surface areas and perimeters from ITK, the shape, polarity, depth, histograms and baselines from their definitions in `docs/metrics.md`, and the skeletons against the skeleton drawn beside the report and the path each rod was made around. `check` says which columns it compared, and a test fails for a column it did not.
CI's install job runs it on the installed wheel. The Pages workflow publishes both reports with their geometry as
`examples/synthetic-3d.parquet` and `examples/synthetic-2d.parquet` (the published copies, not the folder of that name).

## The viewer

`viewer/src/`, lowest layer first (`layer-order.txt`); a file reads only its own layer or one below.

```text
model/     what the page holds and what it calls things: the report and the reader's choices (state), the names of its columns (schema), asking for its objects and structures (queries),
           the object noun and the unit (words), what each column is called on screen (labels)
analysis/  what is computed from it: which columns to ask about, how big an object is and what 2D or 3D calls its size, scope (which objects a filter leaves), contact groups, the table of objects, stats/
io/        DuckDB, the SQL for geometry, where geometry files come from, and report-rows (what was read becomes the report)
ui/       text, colour, theme, navigation, registry (each section registers itself: id, order, whether geometry redraws it)
  viewer3d/   the three.js stage, surfaces, instance gallery, the docked column and its chart specs
  charts/     the panels: distributions, pairs, significance marks
  sections/   the report's own sections (overview, 3d, entities, groups, polarity, structure, failed)
  app/        loading a file, filters, layout, boot
```

The files are plain scripts joined in the order of `load-order.txt`. `build.py` makes the one-file page.
`viewer/checks/` (run `npm ci` there once) holds the checks the tests run:

- `dependencies.mjs --check` fails on an undeclared name, a duplicate, a read of a higher layer, a cycle between
  files, or a read before initialisation.
- `load-check.mjs` runs the built script with no DOM.
- `model-check.mjs` calls the analysis functions on small inputs and compares them with numbers from numpy and scipy.
- `browser-check.mjs` opens a served report in headless Chrome and prints what a reader would see (exit 77: no Chrome;
  set `CHROME` to point at one).
- `multires-check.mjs` does the same for a report with tilesets and zooms in to see them refine.
- `snapshot.mjs` fingerprints what the page draws: every chart's data, each section's text, the gallery thumbnails, and the 3D
  scene (its objects and the polarity overlay) after each "Show in 3D" button. To refactor the page's code without changing
  what it draws, serve a report from the code as it is, save `snapshot.mjs URL > before.json`, change the code, serve it
  again, save `after.json`, and run `snapshot.mjs --compare before.json after.json`. `--png DIR` also saves a screenshot per step.
- `chrome.mjs` is the headless Chrome driver the browser checks share.

## The atlas

`atlas/report.html` draws a report as numbered figures; `organella view report.parquet --atlas` opens it. `atlas/kit/` holds what the
figures share (reading the report, statistics, charts, 3D panels, colours, the story text), and `atlas/figures/` one file per figure.
`atlas/tools/serve.py` serves a folder with range requests, which the meshes need; `atlas/tools/shot.mjs` renders the page in headless
Chrome to a PNG and reports figures that failed (`OUT=`, `FIGS=1`, `SHOT=WxH@scale`).

## Releasing

1. Set `__version__` in `src/organella/__init__.py`. Every report footer carries it.
2. `rm -rf dist && uv build`. The wheel is under 1 MB and holds `organella/viewer/source/index.html`; the sdist is a few MB, not
   tens (`ls -la dist`). `node_modules` in it means `exclude` in `pyproject.toml` is broken.
3. Smoke test the wheel: `uvx --isolated --from dist/organella-X.Y.Z-py3-none-any.whl organella --help`.
4. Commit and tag `vX.Y.Z` on `main`, then push the commit and the tag.
5. `release.yml` runs on the tag: it checks the tag equals `__version__`, runs the suite on Python 3.12, builds, checks
   the wheel holds the page, and publishes to PyPI by trusted publishing. The publish job waits for approval of the `pypi`
   environment: approve it under Actions, "Review deployments", or nothing reaches PyPI.
6. `deploy-pages.yml` runs on the tag too (`tools/build_site.py`): the page and the atlas of this version at `/` and `/atlas/`, and a
   frozen copy of every tagged version at `/v<version>/`, listed in `versions.html`.
