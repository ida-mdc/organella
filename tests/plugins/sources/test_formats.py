import json

import numpy as np
import polars as pl
import pytest
import SimpleITK as sitk
import tifffile

from organella.core import Kind
from organella.core.settings import Settings
from organella.plugins.registry import metrics
from organella.plugins.sources import FolderSource
from organella.plugins.sources.folder import object_files
from organella.plugins.sources.label_map import read_label_map
from organella.plugins.sources.readers import open_tiff
from organella.report.sink import ParquetSink
from organella.run.process import process


def write_nifti(path, array, spacing_mm=(2.0, 0.5, 0.5)):
    image = sitk.GetImageFromArray(array)
    image.SetSpacing(tuple(reversed(spacing_mm)))   # ITK orders x, y, z
    sitk.WriteImage(image, str(path))


def only(source):
    (ref,) = source.samples()
    return ref.open()


def test_nifti_spacing_is_millimetres(tmp_path):
    folder = tmp_path / "subject"
    folder.mkdir()
    write_nifti(folder / "subject.nii.gz", np.zeros((6, 20, 24), np.uint8))
    labels = np.zeros((6, 20, 24), np.uint16)
    labels[1:4, 5:9, 5:9] = 1
    write_nifti(folder / "subject_vessel_label.nii.gz", labels)
    sample = only(FolderSource(tmp_path))
    assert {n: s.kind for n, s in sample.structures.items()} == {"vessel": Kind.LABEL}
    assert sample.voxel_size.size == pytest.approx((2000.0, 500.0, 500.0)) and sample.shape == (6, 20, 24)


def test_folder_files_are_named_and_typed(tmp_path):
    folder = tmp_path / "ct"
    (folder / "segmentations").mkdir(parents=True)
    write_nifti(folder / "ct.nii.gz", np.zeros((5, 12, 12), np.uint8))
    single = np.zeros((5, 12, 12), np.uint8)
    single[1:3, 2:5, 2:5] = 1
    several = np.zeros((5, 12, 12), np.uint8)
    several[1:3, 2:5, 2:5], several[1:3, 7:10, 7:10] = 4, 9
    write_nifti(folder / "segmentations" / "liver.nii.gz", single)
    write_nifti(folder / "segmentations" / "vessels.nii.gz", several)
    sample = only(FolderSource(tmp_path))
    assert {n: s.kind for n, s in sample.structures.items()} == {"liver": Kind.MASK, "vessels": Kind.LABEL}


def test_one_slice_volume_is_a_plane(tmp_path):
    folder = tmp_path / "slide"
    folder.mkdir()
    plane = np.zeros((1, 30, 30), np.uint16)
    plane[0, 5:12, 5:12] = 1
    write_nifti(folder / "slide.nii.gz", np.zeros((1, 30, 30), np.uint8), (1.0, 0.1, 0.1))
    write_nifti(folder / "slide_cell_label.nii.gz", plane, (1.0, 0.1, 0.1))
    sample = only(FolderSource(tmp_path))
    assert sample.shape == (30, 30) and sample.voxel_size.size == pytest.approx((100.0, 100.0))


@pytest.fixture
def organs(tmp_path):
    folder = tmp_path / "scan"
    folder.mkdir()
    volume = np.zeros((6, 24, 24), np.uint16)
    volume[1:4, 2:8, 2:8], volume[1:4, 12:18, 12:18], volume[4:6, 20:23, 1:4] = 1, 2, 3
    write_nifti(folder / "scan.nii.gz", np.zeros_like(volume, np.uint8))
    write_nifti(folder / "scan_organs_label.nii.gz", volume)
    return tmp_path


def test_label_map_splits_into_masks(organs):
    names = {1: "Liver", 2: "left-spleen", 9: "ghost"}
    sample = only(FolderSource(organs, label_map=names))
    assert {n: s.kind for n, s in sample.structures.items()} == {"liver": Kind.MASK, "left_spleen": Kind.MASK}
    assert int(sample.structures["liver"].data.sum().compute()) == 3 * 6 * 6


def test_label_map_without_present_ids_fails(organs):
    with pytest.raises(ValueError, match=r"names no id|named no id present.*\[1, 2, 3\]"):
        only(FolderSource(organs, label_map={7: "nothing"}))


def test_label_map_needs_entity_when_several(organs):
    write_nifti(organs / "scan" / "scan_other_label.nii.gz", np.ones((6, 24, 24), np.uint16))
    with pytest.raises(ValueError, match="--label-map-entity"):
        only(FolderSource(organs, label_map={1: "liver"}))
    assert "liver" in only(FolderSource(organs, label_map={1: "liver"}, label_map_entity="organs")).structures


def test_split_volume_is_measured(organs, tmp_path):
    (tmp_path / "map.json").write_text(json.dumps({"1": "liver", "2": "spleen"}))
    assert read_label_map(tmp_path / "map.json") == {1: "liver", 2: "spleen"}
    out = tmp_path / "r.parquet"
    failures = process(FolderSource(organs, label_map=read_label_map(tmp_path / "map.json")), metrics(), ParquetSink(out),
                       Settings(reach=3000.0, chunk_edge=128, contacts=False))
    assert failures == {}
    entities = pl.read_parquet(out).filter(pl.col("row_type") == "entity")
    assert sorted(entities["entity_name"]) == ["liver", "spleen"]


def test_prefixes_match_longest_first(tmp_path):
    folder = tmp_path / "o"
    folder.mkdir()
    for name in ("a.tif", "a_b.tif", "a_b_m_label.tif"):
        tifffile.imwrite(folder / name, np.zeros((4, 4, 4), np.uint8))
    assert [e.name for e in object_files(folder).entities] == ["m"]
    tifffile.imwrite(folder / "a_m_label.tif", np.zeros((4, 4, 4), np.uint8))
    with pytest.raises(ValueError, match="'m'"):
        object_files(folder)


def test_compressed_tiff_opens_and_slices(tmp_path):

    volume = np.random.default_rng(4).integers(0, 9, (6, 20, 24)).astype(np.uint16)
    for name, kwargs in (("plain.tif", {}), ("packed.tif", {"compression": "zlib"})):
        tifffile.imwrite(tmp_path / name, volume, **kwargs)
        np.testing.assert_array_equal(open_tiff(tmp_path / name)[1:4, 5:9].compute(), volume[1:4, 5:9])


def test_only_named_structures_are_measured(object_folder):
    (ref,) = FolderSource(object_folder.parent, object_mask="cell", entities=frozenset({"mito"})).samples()
    assert sorted(ref.open().structures) == ["cell", "mito"]
    with pytest.raises(ValueError, match="nothing.*does not have|--entities names nothing"):
        (FolderSource(object_folder.parent, object_mask="cell", entities=frozenset({"nothing"})).samples().__iter__().__next__()).open()


def test_group_prefixes_every_id(tmp_path):
    for group in ("control", "treated"):
        folder = tmp_path / group / "cell1"
        folder.mkdir(parents=True)
        mask = np.zeros((6, 8, 8), np.uint8)
        mask[1:5, 1:7, 1:7] = 1
        tifffile.imwrite(folder / "pm_mask.tif", mask)
        tifffile.imwrite(folder / "mito_label.tif", mask * np.arange(1, 9, dtype=np.uint8))
    other = tmp_path / "control" / "cell2"
    other.mkdir()
    tifffile.imwrite(other / "pm_mask.tif", mask)
    source = FolderSource(tmp_path, groups=("control", "treated"), object_mask="pm", voxel_size=(0.1,) * 3)
    ids = [ref.id for ref in source.samples()]
    assert sorted(ids) == ["control-cell1", "control-cell2", "treated-cell1"]      # with groups, every id starts with its group
    ungrouped = FolderSource(tmp_path / "control", object_mask="pm", voxel_size=(0.1,) * 3)
    assert sorted(ref.id for ref in ungrouped.samples()) == ["cell1", "cell2"]
    assert all(ref.open().id == ref.id for ref in source.samples())


def test_structure_names_ignore_case(tmp_path):
    for obj, name in (("o1", "ER_label.tif"), ("o2", "er_label.tif")):
        (tmp_path / obj).mkdir()
        tifffile.imwrite(tmp_path / obj / name, np.zeros((4, 4, 4), np.uint8))
        tifffile.imwrite(tmp_path / obj / "Cell_mask.tif", np.ones((4, 4, 4), np.uint8))
    assert [[e.name for e in object_files(tmp_path / o).entities] for o in ("o1", "o2")] == [["cell", "er"]] * 2
    for ref in FolderSource(tmp_path, object_mask="Cell", voxel_size=(0.1,) * 3).samples():
        assert set(ref.open().structures) == {"cell", "er"}
    tifffile.imwrite(tmp_path / "o1" / "er_label.tif", np.zeros((4, 4, 4), np.uint8))
    with pytest.raises(ValueError, match="'er'"):
        object_files(tmp_path / "o1")


def test_an_nrrd_file_is_read_in_the_units_it_declares(tmp_path):
    from organella.plugins.sources.voxel_size import voxel_size_from_file
    header = ("NRRD0004\ntype: uint8\ndimension: 3\nspace dimension: 3\nsizes: 4 4 4\nencoding: raw\nendian: little\n"
              'space directions: (0.5,0,0) (0,0.5,0) (0,0,1)\nspace units: "microns" "microns" "microns"\n\n')
    (tmp_path / "a.nrrd").write_bytes(header.encode() + bytes(64))
    assert voxel_size_from_file(tmp_path / "a.nrrd").size == pytest.approx((1.0, 0.5, 0.5))      # (z, y, x) in um, not 1000x that
    (tmp_path / "b.nrrd").write_bytes(header.replace('"microns" "microns" "microns"', '"mm" "mm" "mm"').encode() + bytes(64))
    assert voxel_size_from_file(tmp_path / "b.nrrd").size == pytest.approx((1000.0, 500.0, 500.0))
    (tmp_path / "c.nrrd").write_bytes(header.replace('space units: "microns" "microns" "microns"\n', "").encode() + bytes(64))
    assert voxel_size_from_file(tmp_path / "c.nrrd").size == pytest.approx((1000.0, 500.0, 500.0))   # no unit declared: millimetres, as for NIfTI
