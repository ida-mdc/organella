"""The object mask is read as a mask, whatever its file says or holds: where it is a label map, its labels are objects."""
import numpy as np
import tifffile

from organella.core.structure import Kind
from organella.plugins.sources import FolderSource


def test_an_object_mask_that_is_a_label_map_is_a_mask(tmp_path):
    folder = tmp_path / "file_1"
    folder.mkdir()
    tifffile.imwrite(folder / "sample.tif", np.zeros((6, 8), np.uint8))
    cells = np.zeros((6, 8), np.uint8)
    cells[:, :3], cells[:, 4:] = 1, 2
    tifffile.imwrite(folder / "sample_cells_label.tif", cells)
    tifffile.imwrite(folder / "sample_dots_label.tif", cells)
    (ref,) = FolderSource(tmp_path, object_mask="cells", voxel_size=(0.1, 0.1)).samples()
    structures = ref.open().structures
    assert structures["cells"].kind is Kind.MASK and structures["dots"].kind is Kind.LABEL
