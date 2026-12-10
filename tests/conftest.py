from pathlib import Path

import numpy as np
import pytest
import synthetic
import tifffile
from click.testing import CliRunner

from organella.cli import main
from organella.core.settings import Settings
from organella.geometry import multires
from organella.plugins.registry import metrics
from organella.plugins.sources import FolderSource
from organella.report.sink import ParquetSink
from organella.run.process import process

VOXEL_UM = (0.1, 0.02, 0.02)
SHAPE = (48, 96, 96)


def _write(path: Path, array: np.ndarray, with_scale: bool = False) -> None:
    kwargs = {}
    if with_scale:
        z, y, x = VOXEL_UM
        kwargs = dict(imagej=True, resolution=(1 / x, 1 / y), metadata={"spacing": z, "unit": "micron"})
    tifffile.imwrite(path, array, tile=None, **kwargs)


@pytest.fixture(scope="module")
def arrays() -> dict[str, np.ndarray]:
    rng = np.random.default_rng(1)
    cell = np.zeros(SHAPE, np.uint8)
    cell[4:44, 8:88, 8:88] = 1
    mito = np.zeros(SHAPE, np.uint16)
    for label in range(1, 12):
        z, y, x = (int(rng.integers(8, n - 8)) for n in SHAPE)
        mito[z - 3:z + 3, y - 5:y + 5, x - 5:x + 5] = label
    mito[cell == 0] = 0
    wall = np.zeros(SHAPE, np.uint8)
    wall[:, 50:54, :] = 1
    return {"cell": cell, "mito": mito, "wall": wall}


@pytest.fixture(scope="module")
def object_folder(tmp_path_factory, arrays) -> Path:
    folder = tmp_path_factory.mktemp("data") / "batch" / "cell_a"
    folder.mkdir(parents=True)
    _write(folder / "sample.tif", np.zeros(SHAPE, np.uint8), with_scale=True)
    _write(folder / "sample_cell_mask.tif", arrays["cell"])
    _write(folder / "sample_mito_label.tif", arrays["mito"])
    _write(folder / "sample_wall_mask.tif", arrays["wall"])
    return folder


@pytest.fixture(scope="module")
def report_path(object_folder, tmp_path_factory) -> Path:

    out = tmp_path_factory.mktemp("report") / "report.parquet"
    assert process(FolderSource(object_folder.parent, object_mask="cell"), metrics(), ParquetSink(out), Settings(reach=0.4)) == {}
    return out


@pytest.fixture(scope="session")
def synthetic_reports(tmp_path_factory) -> dict[str, Path]:
    """The 2D and the 3D batch of ``tests/synthetic.py``, measured through the command line with geometry."""


    reports = {}
    for ndim in (2, 3):
        folder = tmp_path_factory.mktemp(f"synthetic{ndim}d")
        synthetic.make_batch(folder / "batch", ndim)
        reports[f"{ndim}d"] = folder / "report.parquet"
        result = CliRunner().invoke(main, ["process", str(folder / "batch"), "-p", "control", "-p", "treated", "-o", str(reports[f"{ndim}d"]),
                                           "--object-mask", "pm", "--object-noun", "cell", "--skeletons", "mito", "--with-mesh", "--reach", "1", "--contact-max", "0.5",
                                           "--distance-histograms", "--polarity-spread"])
        assert result.exit_code == 0, result.output
    return reports


@pytest.fixture(scope="session")
def multires_report(synthetic_reports, tmp_path_factory) -> Path:
    """The 3D synthetic batch measured again with the thresholds so low that its mid-sized meshes get levels of detail."""


    source = synthetic_reports["3d"]
    folder = tmp_path_factory.mktemp("multires3d")
    give_levels = multires.give_levels
    with pytest.MonkeyPatch.context() as patch:
        # The meshes are tiny, so the ladder is also made to stop at a dozen vertices, which no command line option sets.
        patch.setattr(multires, "give_levels", lambda rows, folder, *args: give_levels(rows, folder, *args, coarsest_vertices=12))
        result = CliRunner().invoke(main, [
            "process", str(source.parent / "batch"), "-p", "control", "-p", "treated", "-o", str(folder / source.name),
            "--object-mask", "pm", "--object-noun", "cell", "--skeletons", "mito", "--with-mesh", "--reach", "1", "--contact-max", "0.5",
            "--multires-min-vertices", "50", "--multires-fragment-vertices", "20",
            # Mitochondria are drawn as tubes where a tube fits; asked for as meshes they are many instances of one structure, each with levels.
            "--geometry-as", "mito=mesh",
            # The patch above is in this process: cells measured in processes of their own would not have it.
            "--cells", "1"])
    assert result.exit_code == 0, result.output
    assert list((folder / f"{source.stem}_meshes").glob("*/tiles/*.3tz"))
    return folder / source.name
