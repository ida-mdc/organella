# Real-data fixture

Used by `tests/test_real_data.py`; `tests/real_compare.py` holds the options and the comparison.

## Source and licence

- Data: `platelet-em`, dense organelle segmentation of human platelets in SBF-SEM (Guay et al., Sci. Rep. 11, 2561, 2021; https://doi.org/10.1038/s41598-021-81590-0).
- Made by LCIMB, NIH/NIBIB, and the Storrie lab. A US-government work cleared for public release; the paper is CC BY 4.0.
- Voxel size about 40 x 10 x 10 nm (z, y, x).
- Semantic ids: 1 platelet, 2 mitochondrion, 3 alpha granule, 4 canalicular vessel, 5 dense granule.

## What was cut

| folder | group | crop | files |
| --- | --- | --- | --- |
| `platelet3d/train/crop_a` | train (donor 1) | `train.tif`, z 15:35, y 0:160, x 120:280 | image, `cell` mask, `mito`, `alpha`, `vessel` labels, `dense` mask |
| `platelet3d/eval/crop_b` | eval (donor 1, other cells) | `eval.tif`, z 2:22, y 0:160, x 460:620 | the same |
| `platelet2d/z20/slice20_02` | z20 | rows 0:200, cols 0:200 of the 2D slice | image, `cell` mask, `platelet`, `alpha_granule`, `canalicular_vessel`, `dense_granule` labels |
| `platelet2d/z35/slice35_05` | z35 | rows 0:200, cols 100:300 | image, `cell` mask, `platelet`, `alpha_granule`, `canalicular_vessel`, `mitochondrion` labels |

- 3D: the `cell` mask is every id above 0 (organelles lie inside the platelet); mitochondria, alpha granules and vessels are numbered by connected component.
- 2D: the slices are the ones in the alpha-cell project's `platelet_input` folder, cropped only.
- Rebuild with `tests/data/make_fixture.py`.
- Size: `platelet3d` 1.1 MB, `platelet2d` 140 KB, stored reports about 125 KB (zlib/zstd compressed).

## Stored reports

- `expected_{3d,2d}.parquet`: the report; `expected_{3d,2d}_geometry.parquet`: every geometry row, vertex arrays replaced by their byte length.
- `cli_options.json` (not a report): the option names `process --help` and `cells --help` list, so that a removed or renamed option fails a test.
- Written by the code at commit `c2fc720` (the last before the readability refactor `854bfa5`), ids mapped to `<group>-<folder>`.
  The report's columns were put in the order of the metrics when Statistics was split into one metric per file; no value changed.
- `expected_3d_geometry.parquet` was rewritten when every drawn surface became checked against its voxels (`organella.geometry.fit`):
  surface kinds and payload sizes changed, no measurement did.
- Left out: `mesh_geometry_file` (a temporary absolute path). The file metadata (timings, creation time) is not compared.
- Numbers are compared with rtol 1e-6, atol 1e-9; text exactly, except JSON lists, which compare as numbers.

Regenerate (only when a change of numbers is intended, and say why in the commit):

    uv run python tests/data/make_expected.py <commit | path of a checkout | installed | released version>
