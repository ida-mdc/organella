import json

import numpy as np
import pytest
import zarr

from organella.cells.cut import CutSpec, cut_cells, declared_entities
from organella.cells.derive import cells_at_scale, derive_cell_labels
from organella.plugins.registry import open_source
from click.testing import CliRunner
import organella.cli.cells as command
from organella.cli import main


def two_touching_cells(shape=(24, 40, 80)):
    """Two cells side by side, each a box with a membrane round it and a nucleus in the middle; the volume cuts them
    off at its z faces."""
    membrane = np.zeros(shape, np.uint8)
    nuclei = np.zeros(shape, np.uint8)
    for x0, x1 in ((4, 38), (40, 76)):
        membrane[:, 4, x0:x1 + 1] = membrane[:, 35, x0:x1 + 1] = 1
        membrane[:, 4:36, x0] = membrane[:, 4:36, x1] = 1
        nuclei[6:18, 14:26, (x0 + x1) // 2 - 5:(x0 + x1) // 2 + 5] = 1
    return membrane, nuclei


def test_touching_cells_are_cut_apart():
    membrane, nuclei = two_touching_cells()
    labels = derive_cell_labels(membrane, None, nuclei, (0.1,) * 3, min_seed_um3=0.1, wall_voxels=1)
    assert sorted(np.unique(labels)) == [0, 1, 2]
    left, right = labels == 1, labels == 2
    assert left[:, 20, 10].all() or right[:, 20, 10].all()
    assert not (left & right).any() and (left | right).sum() > 0.7 * 24 * 32 * 72
    cells = cells_at_scale(labels, (0.1,) * 3, (0.1,) * 3, labels.shape)
    assert [c.touches_edge for c in cells] == ["z", "z"] and all(c.mask.any() for c in cells)
    assert not cells_at_scale(labels, (0.1,) * 3, (0.1,) * 3, labels.shape, drop_edge=True)


def test_small_seed_is_no_cell():
    membrane, nuclei = two_touching_cells()
    assert not derive_cell_labels(membrane, None, nuclei, (0.1,) * 3, min_seed_um3=1e6).any()


def test_cut_scale_can_be_coarser():
    coarse = np.zeros((10, 20, 20), np.uint16)
    coarse[2:8, 4:16, 4:16] = 1
    (cell,) = cells_at_scale(coarse, (0.2, 0.2, 0.2), (0.1, 0.1, 0.1), (20, 40, 40))
    assert cell.window == (slice(4, 16), slice(8, 32), slice(8, 32)) and cell.mask.shape == (12, 24, 24)
    assert cell.volume_um3 == pytest.approx(cell.mask.sum() * 1e-3)


def test_entities_are_declared_once():
    named = {"mito": "labels/mito", "nucleus": "labels/nuc", "er": "labels/er"}
    declared = declared_entities(named, "mito,er", "nucleus")
    assert declared == {"mito": {"array": "labels/mito", "kind": "label"}, "nucleus": {"array": "labels/nuc", "kind": "mask"},
                        "er": {"array": "labels/er", "kind": "label"}}
    with pytest.raises(ValueError, match="not one of"):
        declared_entities(named, "ghost", None)
    with pytest.raises(ValueError, match="both"):
        declared_entities(named, "mito", "mito")


def test_cells_are_written_as_one_openable_folder(tmp_path):
    membrane, nuclei = two_touching_cells()
    root = zarr.open_group(tmp_path / "volume.zarr", mode="w")
    for path, data in (("labels/pm", membrane), ("labels/nuc", nuclei), ("labels/mito", nuclei.astype(np.uint16)), ("em", np.zeros_like(membrane))):
        array = root.create_array(f"{path}/s0", data=data, chunks=(12, 20, 40))
        array.attrs["transform"] = {"axes": ["z", "y", "x"], "scale": [100.0] * 3, "units": ["nm"] * 3}
    say = []
    spec = CutSpec(entities={"mito": "labels/mito"}, membrane="labels/pm", seed="labels/nuc", scale="s0", source="em",
                   min_seed_um3=0.1, wall_voxels=1, prefix="vol")
    cells = cut_cells(str(tmp_path / "volume.zarr"), tmp_path / "cells", spec, say.append)
    assert [c.number for c in cells] == [1, 2] and [p.name for p in (tmp_path / "cells").iterdir()] == ["vol"]
    manifest = json.loads((tmp_path / "cells" / "vol" / "source.json").read_text())
    assert manifest["object_mask"] == "cell" and manifest["derived"]["cells"] == 2 and manifest["scale"] == "s0"
    (sample,) = [ref.open() for ref in open_source(tmp_path / "cells").samples()]
    assert sorted(sample.structures) == ["cell", "mito"] and sample.object_mask == "cell" and sample.shape == membrane.shape
    mask = sample.structures["cell"].data.compute()
    for cell in cells:
        assert np.array_equal(mask[cell.window] == cell.number, cell.coarse)
    assert any("2 cell(s)" in line for line in say)


def test_cells_command_passes_every_option(monkeypatch, tmp_path):
    seen = {}
    monkeypatch.setattr(command, "cut_cells", lambda store, out_dir, spec, say=None: seen.update(vars(spec)) or [])
    result = CliRunner().invoke(main, ["cells", "s.n5", str(tmp_path), "--source", "em/x", "--entity", "mito=labels/mito",
                                       "--membrane", "labels/pm", "--seed", "labels/nuc", "--scale", "s3",
                                       "--prefix", "zz", "--wall-voxels", "7"])
    assert result.exit_code == 0, result.output
    assert seen["prefix"] == "zz" and seen["wall_voxels"] == 7


def test_cut_cells_without_a_source_array(tmp_path):
    membrane, nuclei = two_touching_cells()
    root = zarr.open_group(tmp_path / "volume.zarr", mode="w")
    for path, data in (("labels/pm", membrane), ("labels/nuc", nuclei), ("labels/mito", nuclei.astype(np.uint16))):
        array = root.create_array(f"{path}/s0", data=data, chunks=(12, 20, 40))
        array.attrs["transform"] = {"axes": ["z", "y", "x"], "scale": [100.0] * 3, "units": ["nm"] * 3}
    spec = CutSpec(entities={"mito": "labels/mito"}, membrane="labels/pm", seed="labels/nuc", scale="s0", min_seed_um3=0.1,
                   wall_voxels=1, prefix="vol")
    cells = cut_cells(str(tmp_path / "volume.zarr"), tmp_path / "cells", spec)
    manifest = json.loads((tmp_path / "cells" / "vol" / "source.json").read_text())
    assert [c.number for c in cells] == [1, 2] and "source" not in manifest


def test_no_wall_thickening_still_finds_the_cells():
    membrane, nuclei = two_touching_cells()
    labels = derive_cell_labels(membrane, None, nuclei, (0.1,) * 3, min_seed_um3=0.1, wall_voxels=0)
    assert sorted(np.unique(labels)) == [0, 1, 2] and (labels > 0).sum() < labels.size      # scipy's 0 iterations would have walled the volume


def test_negative_wall_voxels_are_refused(tmp_path):
    result = CliRunner().invoke(main, ["cells", "s.n5", str(tmp_path), "--entity", "a=b", "--membrane", "m", "--seed", "n", "--scale", "s0", "--wall-voxels", "-1"])
    assert result.exit_code == 2 and "wall-voxels" in result.output


def test_the_whole_volume_can_be_one_object(tmp_path):
    membrane, nuclei = two_touching_cells()
    root = zarr.open_group(tmp_path / "volume.zarr", mode="w")
    for path, data in (("labels/mito", nuclei.astype(np.uint16)),):
        array = root.create_array(f"{path}/s0", data=data, chunks=(12, 20, 40))
        array.attrs["transform"] = {"axes": ["z", "y", "x"], "scale": [100.0] * 3, "units": ["nm"] * 3}
    spec = CutSpec(entities={"mito": "labels/mito"}, scale="s0", prefix="vol", whole_volume=True)      # no membrane, no seed
    cells = cut_cells(str(tmp_path / "volume.zarr"), tmp_path / "cells", spec)
    assert [c.number for c in cells] == [1] and (tmp_path / "cells" / "vol").is_dir()
    manifest = json.loads((tmp_path / "cells" / "vol" / "source.json").read_text())
    assert manifest["derived"]["method"] == "whole volume"
    assert cells[0].coarse.all() and cells[0].coarse.shape == membrane.shape
    with pytest.raises(ValueError, match="membrane array and a seed array"):
        cut_cells(str(tmp_path / "volume.zarr"), tmp_path / "again", CutSpec(entities={"mito": "labels/mito"}, scale="s0"))


def test_the_command_takes_the_whole_volume_without_membrane_or_seed(monkeypatch, tmp_path):
    seen = {}
    monkeypatch.setattr(command, "cut_cells", lambda store, out_dir, spec, say=None: seen.update(vars(spec)) or [])
    result = CliRunner().invoke(main, ["cells", "s.n5", str(tmp_path), "--entity", "mito=labels/mito", "--scale", "s3", "--whole-volume"])
    assert result.exit_code == 0, result.output
    assert seen["whole_volume"] is True and seen["membrane"] == ""


def test_each_cell_of_the_folder_is_measured_as_its_own_object(tmp_path):
    import polars as pl
    from organella.core.settings import Settings
    from organella.plugins.registry import metrics
    from organella.run.measure import measure
    from organella.run.prepare import prepared
    membrane, nuclei = two_touching_cells()
    mito = np.zeros(membrane.shape, np.uint16)
    mito[8:12, 8:12, 10:30], mito[8:12, 24:30, 50:70], mito[14:18, 10:14, 44:52] = 1, 2, 3
    root = zarr.open_group(tmp_path / "volume.zarr", mode="w")
    for path, data in (("labels/pm", membrane), ("labels/nuc", nuclei), ("labels/mito", mito)):
        array = root.create_array(f"{path}/s0", data=data, chunks=(12, 20, 40))
        array.attrs["transform"] = {"axes": ["z", "y", "x"], "scale": [100.0] * 3, "units": ["nm"] * 3}
    cells = cut_cells(str(tmp_path / "volume.zarr"), tmp_path / "cells",
                      CutSpec(entities={"mito": "labels/mito"}, instances="mito", membrane="labels/pm", seed="labels/nuc", scale="s0",
                              min_seed_um3=0.1, wall_voxels=1, prefix="vol"))
    settings = Settings(reach=0.5, chunk_edge=16, contact_max=0.5)
    (ref,) = open_source(tmp_path / "cells").samples()
    rows = pl.concat(measure(prepared(ref.open(), settings), metrics(), settings), how="diagonal_relaxed")
    objects = rows.filter(pl.col("row_type") == "object").sort("object_id")
    assert objects["object_id"].to_list() == ["vol_1", "vol_2"] and objects["object_at_volume_edge"].to_list() == ["z", "z"]
    assert objects["object_volume"].to_list() == pytest.approx([c.volume_um3 for c in cells])
    instances = rows.filter(pl.col("row_type") == "instance")
    together = {o: set(instances.filter(pl.col("object_id") == o)["instance_label"]) for o in ("vol_1", "vol_2")}
    assert sorted(together.values(), key=len) == [{1}, {2, 3}]        # mitochondrion 1 in the left cell, 2 and 3 in the right
