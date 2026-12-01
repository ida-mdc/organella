# Developing organella

```text
src/organella/
  core/       what passes between steps, with no files, formats or algorithms: VoxelSize, Structure, Sample, row types, Settings, Findings/Shared, SampleRef, SampleSource, SourceKind and SourceOptions;
              progress.py (the log lines that say where a long run is) and blocks/ (running a function over the chunks or windows of a dask array)
  plugins/    what a run is made of that can be added to; registry.py lists it and finds what other installed packages register
    measurements/  the analysis: one module per thing measured; statistics.py and distances.py are the two Measurements, per_label.py and distance_field.py the chunked primitives, prepare.py (rechunk, clip) and protocol.py (Measurement)
    sources/       reading: folders of TIFFs, Zarr/N5 stores, the cell masks `organella cells` writes, and what a batch holds from its headers -> Sample
  report/     the report file: read, write, merge, its footer, and the text of every column (column_descriptions.py)
  cells/      cutting the cells of a volume apart (derive.py), and the object folders that describe them
  geometry/   the geometry file, surfaces, levels of detail, tilesets (multires.py builds them), skeleton and tube payloads, the meshing workers
  run/        what starts a run: process() and the parts that let it resume; sink.py writes the report, geometry.py the geometry
  viewer/     build.py and server.py: they assemble the report page from the viewer/ folder and serve it
  cli/        the commands: options.py (shared option groups), process.py, cells.py, dry_run.py, view.py, reports.py, pyramids.py; group.py loads each when it is used
viewer/       the report page's sources (src/, styles/, assets/, index.html); see below. viewer/checks/ holds the node checks the viewer tests run
tools/import_graph.py   the import rule below, checked by tests/test_layers.py
examples/     the synthetic demo only; the public datasets, cluster scripts and landing pages are in the organella-examples repository
```

Dependencies point inward, layer by layer:

- `core` imports nothing of ours.
- `plugins` and `report` import that.
- `cells` and `geometry` import those.
- `run` imports all of the above; `viewer` comes after it, and `cli`, which starts everything, last.

A package imports only packages of an earlier layer, never a sibling in its own layer, and there are no import cycles.
`tests/test_layers.py` fails on an import that breaks this (`python tools/import_graph.py --graph` prints the edges).

A new input format is a `SourceKind` (a `SampleSource` that says whether it reads a path); a new measurement is a `Measurement` with a `NAME`.
An installed package registers either with an entry point (`organella.sources`, `organella.measurements`; see `plugins/registry.py`). A run is `process(source, measurements, sink, settings)`: each sample is read,
clipped to its object mask, handed to every `Measurement` in turn, and the rows they return are stamped and written.
`Statistics` runs first and leaves what it found in the `Shared` scratchpad for `Distances` and the geometry.

## Where a number comes from

| Columns | Computed in | Assembled in |
| --- | --- | --- |
| volume, centroid, bounding box, aspect ratio | `plugins/measurements/per_label.py` (moments per chunk, merged), `polarity.aspect_ratio` | `statistics.py` |
| surface area, sphericity (perimeter, circularity) | `plugins/measurements/boundary.py` (ITK Crofton estimate) | `statistics.py` |
| `polar_*`, polar spread | `plugins/measurements/polarity.py` | `statistics.py` |
| `polar_depth` | `plugins/measurements/depth.py` | `statistics.py` |
| branches, length, tortuosity, tips | `plugins/measurements/skeletons.py` | `statistics.py` |
| `contact_*` | `plugins/measurements/contacts.py` | `statistics.py` |
| `distance_*`, `baseline_*` | `plugins/measurements/distances.py` on `distance_field.py` | `distances.py` |

What each column means for a reader is in `report/column_descriptions.py`; `docs/metrics.md` is generated from it
(`python -m organella.report.column_descriptions docs/metrics.md`).

## Adding a metric per instance

1. In `plugins/measurements/<name>.py`, write `lazy_<name>(data, low, high, label, ...)`, a `dask.delayed` function of the box around
   one instance (`polarity.lazy_spread` is the smallest example), and a function `<name>s(sample, per_structure,
   settings)` that runs it with `over_instances` (`core/blocks/windows.py`).
2. Call it in `Statistics.measure` and put its column in `_instance_rows`.
3. Describe the column in `column_descriptions.py`: a test fails for a column without a description.
4. If it takes an option, add a field to `Settings` and a click option of the same name in `cli/options.py`; nothing
   else maps one to the other. The report page lists every numeric instance column by itself.
5. Test the function on a tiny array with a known answer, next to the module's other tests.
6. Add the option to `docs/parameters.md`; `tests/test_docs.py` fails without it.

A measurement that needs its own pass over the volume, as `Distances` does, is a `Measurement` of its own, listed in
`measurements()` in `plugins/registry.py`.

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

| File | What it pins down |
| --- | --- |
| `test_measurements.py` | Every measurement on small arrays with a known answer, against scipy where one exists |
| `test_per_label.py`, `test_contacts.py`, `test_boundary.py`, `test_skeletons.py`, `test_polarity.py`, `test_transform.py` | The chunked primitives against the in-memory answer, across chunk borders |
| `test_process.py`, `test_resume.py`, `test_report_file.py`, `test_commands.py` | A run end to end: the report, its footer, resuming, the commands and their errors |
| `test_formats.py`, `test_store_source.py`, `test_cells.py` | Reading input: TIFF, NIfTI, label maps, N5 and Zarr, cells cut from a volume |
| `test_geometry.py`, `test_surfaces.py`, `test_payloads.py`, `test_multires.py`, `test_workers.py` | The geometry file, the surfaces and payloads in it, the tile files and the mesh worker processes |
| `test_settings.py`, `test_distributed.py` | The options parsed into `Settings`; a run on a dask cluster |
| `test_docs.py` | Every option and command is in the docs, and every command has a first line that fits `--help` |
| `test_layers.py` | The import rule above |
| `test_end_to_end.py` | The command line on a synthetic 2D and 3D batch (`tests/synthetic.py`): every number in the report against the arrays |
| `test_real_data.py` | A crop of the public platelet data against stored reports (`tests/data/README.md`); `real_compare.py` holds the comparison |
| `test_viewer.py`, `test_server_ranges.py` | The page builds, its files respect their layers, a report draws in headless Chrome; the server answers byte ranges |

`conftest.py` makes one small object folder, the report measured from it, and the two synthetic reports.

`tests/synthetic.py` makes the synthetic batches (`make`) and checks a report against them (`check`).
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
  sections/   the report's own sections (overview, structures, contacts, polarity, files, glance)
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

## Releasing

1. Set `__version__` in `src/organella/__init__.py`. Every report footer carries it.
2. `rm -rf dist && uv build`. The wheel is under 1 MB and holds `organella/viewer/source/index.html`; the sdist is a few MB, not
   tens (`ls -la dist`). `node_modules` in it means `exclude` in `pyproject.toml` is broken.
3. Smoke test the wheel: `uvx --isolated --from dist/organella-X.Y.Z-py3-none-any.whl organella --help`.
4. Commit and tag `vX.Y.Z`. The maintainer pushes the tag.
5. `release.yml` runs on the tag: it checks the tag equals `__version__`, runs the suite on Python 3.12, builds, checks
   the wheel holds the page, and publishes to PyPI by trusted publishing.
6. `deploy-pages.yml` republishes the page and the synthetic example reports from `main`.
