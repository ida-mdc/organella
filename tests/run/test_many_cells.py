"""A file whose object mask is a label map: one object per label, each measured as if it had been cut out alone."""
import struct

import dask.array as da
import numpy as np
import polars as pl
from polars.testing import assert_frame_equal

from organella.core import Kind, Sample, Structure, VoxelSize
from organella.core.settings import Settings
from organella.plugins.registry import metrics
from organella.run.measure import measure
from organella.run.prepare import prepared

SHAPE, VOXEL = (24, 40, 76), (0.1, 0.1, 0.1)
SETTINGS = Settings(reach=0.6, chunk_edge=16, contact_max=0.5, skeletons=frozenset({"mito"}), distance_histograms=True)


def _ball(centre, radius):
    z, y, x = np.indices(SHAPE)
    return (z - centre[0]) ** 2 + (y - centre[1]) ** 2 + (x - centre[2]) ** 2 <= radius ** 2


def _three_cells() -> dict[str, np.ndarray]:
    """Three cells side by side along x, the last one cut by the volume's edge. Mitochondria 3 and 4 are in different cells,
    four voxels apart: close enough to count as a contact if the cells were not kept apart."""
    cells = np.zeros(SHAPE, np.uint8)
    cells[2:22, 3:37, 2:24] = 1
    cells[2:22, 3:37, 28:50] = 2
    cells[2:22, 3:37, 54:] = 3
    nucleus = (_ball((12, 20, 12), 5) | _ball((12, 20, 39), 6) | _ball((12, 20, 66), 5)).astype(np.uint8)
    mito = np.zeros(SHAPE, np.uint16)
    mito[6:9, 6:9, 4:20] = 1          # a rod along x in cell 1
    mito[14:17, 28:31, 5:10] = 2
    mito[10:13, 10:13, 19:24] = 3     # ends at cell 1's border ...
    mito[10:13, 10:13, 28:33] = 4     # ... and this starts at cell 2's, four voxels on
    mito[6:9, 26:34, 30:48] = 5
    mito[8:11, 6:30, 60:63] = 6       # a rod along y in cell 3
    granule = (_ball((16, 8, 44), 2) * 1 + _ball((6, 30, 70), 2) * 2).astype(np.uint16)
    return {"cells": cells, "nucleus": nucleus * (cells > 0), "mito": mito, "granule": granule}


def _sample(arrays: dict[str, np.ndarray]) -> Sample:
    kinds = {"cells": Kind.MASK, "nucleus": Kind.MASK, "mito": Kind.LABEL, "granule": Kind.LABEL}
    return Sample("s", None, VoxelSize(VOXEL), {n: Structure(n, kinds[n], da.from_array(a, chunks=16)) for n, a in arrays.items()}, "cells")


def _rows(sample: Sample) -> pl.DataFrame:
    return pl.concat(measure(prepared(sample, SETTINGS), metrics(), SETTINGS), how="diagonal_relaxed")


def _comparable(rows: pl.DataFrame) -> pl.DataFrame:
    rows = rows.drop("object_id", "mesh_geometry_file", strict=False)
    rows = rows.select(c for c in rows.columns if rows[c].null_count() < rows.height)
    return rows.select(sorted(rows.columns)).sort(by=[c for c, t in rows.schema.items() if t in (pl.String, pl.Int64, pl.Int32, pl.UInt32)],
                                                  nulls_last=True)


def test_each_object_of_a_label_map_measures_as_if_cut_out_alone():
    arrays = _three_cells()
    together = _rows(_sample(arrays))
    assert sorted(together["object_id"].unique()) == ["s_1", "s_2", "s_3"]
    objects = together.filter(pl.col("row_type") == "object").sort("object_id")
    assert objects["object_at_volume_edge"].to_list() == ["", "", "x"]
    assert objects["object_file"].to_list() == ["s", "s", "s"]
    entities = together.filter((pl.col("row_type") == "entity") & (pl.col("entity_name") == "cells"))
    assert set(entities["entity_kind"]) == {"mask"} and entities["instance_count"].null_count() == 3
    contacts = together.filter(pl.col("row_type") == "contact")
    assert contacts.height and not contacts.filter(pl.col("contact_label_a").is_in([3, 4]) & pl.col("contact_label_b").is_in([3, 4])).height
    for cell in (1, 2, 3):
        inside = arrays["cells"] == cell
        alone = _rows(_sample({n: np.where(inside, a, 0).astype(a.dtype) for n, a in arrays.items()}))
        assert_frame_equal(_comparable(together.filter(pl.col("object_id") == f"s_{cell}")), _comparable(alone),
                           check_exact=False, rtol=1e-6, atol=1e-9)


def test_each_object_of_a_label_map_gets_its_own_geometry(tmp_path):
    from organella.geometry.writer import GeometryWriter
    settings = Settings(reach=0.6, chunk_edge=32, contact_max=0.5)
    rows = pl.concat(measure(prepared(_sample(_three_cells()), settings), metrics(), settings, GeometryWriter(tmp_path / "meshes")),
                     how="diagonal_relaxed")
    objects = rows.filter(pl.col("row_type") == "object").sort("object_id")
    assert objects["mesh_geometry_file"].to_list() == [f"meshes/s_{c}/geometry.parquet" for c in (1, 2, 3)]
    for cell, mito in ((1, {1, 2, 3}), (2, {4, 5}), (3, {6})):
        geometry = pl.read_parquet(tmp_path / "meshes" / f"s_{cell}" / "geometry.parquet")
        assert set(geometry.filter(pl.col("entity_name") == "mito")["label_id"]) == mito


def test_one_object_of_a_label_map_is_its_box_with_every_structure_zeroed_outside_it():
    arrays = _three_cells()
    sample = prepared(_sample(arrays), SETTINGS)
    assert sample.objects.boxes[1] == (slice(2, 22), slice(3, 37), slice(2, 24))
    for cell in sample.objects.ids:
        alone = sample.only(cell)
        box = sample.objects.boxes[cell]
        assert alone.first_voxel == tuple(b.start for b in box)
        for name, structure in alone.structures.items():
            expected = np.where(arrays["cells"] == cell, np.asarray(sample.structures[name].data), 0)[box]
            np.testing.assert_array_equal(np.asarray(structure.data), expected)


def _drawn_where(path) -> dict[tuple[str, int | None], np.ndarray]:
    """Where each drawn surface of a geometry file lies: the centre of its box, µm (x, y, z)."""
    from organella.geometry.payloads import decode_quantised
    out = {}
    for row in pl.read_parquet(path).filter(pl.col("surface").bin.size() > 0).iter_rows(named=True):
        if row["surface_kind"] == "ellipsoid":
            out[row["entity_name"], row["label_id"]] = np.array(struct.unpack("<15f", row["surface"])[:3])
        elif row["surface_kind"] == "mesh":
            xyz = decode_quantised(row["surface"])[0]
            out[row["entity_name"], row["label_id"]] = (xyz.min(axis=0) + xyz.max(axis=0)) / 2
    return out


def _tileset_where(folder, rows: pl.DataFrame) -> dict[int, np.ndarray]:
    """Where each row's surface lies in the finest level of its tileset: the centre of its box, µm (x, y, z)."""
    import json
    import re
    from organella.geometry.archive import read_3tz
    from organella.geometry.tileset import read_glb_with_ids
    out = {}
    for row in rows.iter_rows(named=True):
        found = json.loads(row["multires"])
        tiles = read_3tz(folder / found["tileset"])
        points = [xyz[ids == found["id"]] for name, data in tiles.items() if re.match(r"^0_.*\.glb$", name)
                  for xyz, _, ids in [read_glb_with_ids(data)]]
        xyz = np.concatenate(points)
        out[row["label_id"]] = (xyz.min(axis=0) + xyz.max(axis=0)) / 2
    return out


def test_an_object_cut_to_its_box_is_drawn_where_it_lies_in_the_volume(tmp_path):
    from organella.geometry.writer import GeometryWriter
    settings = Settings(reach=0.6, chunk_edge=32, contact_max=0.5)
    arrays = _three_cells()
    measure(prepared(_sample(arrays), settings), metrics(), settings, GeometryWriter(tmp_path / "together"))
    for cell in (1, 2, 3):
        inside = arrays["cells"] == cell
        alone = _sample({n: np.where(inside, a, 0).astype(a.dtype) for n, a in arrays.items()})
        measure(prepared(alone, settings), metrics(), settings, GeometryWriter(tmp_path / f"alone_{cell}"))
        cut, whole = _drawn_where(tmp_path / "together" / f"s_{cell}" / "geometry.parquet"), _drawn_where(tmp_path / f"alone_{cell}" / "s" / "geometry.parquet")
        assert cut.keys() == whole.keys() and cut
        for key in cut:
            np.testing.assert_allclose(cut[key], whole[key], atol=max(VOXEL), err_msg=str(key))


def test_a_file_of_several_objects_gets_one_geometry_file_with_every_object_where_it_lies(tmp_path):
    from organella.geometry.writer import GeometryWriter
    settings = Settings(reach=0.6, chunk_edge=32, contact_max=0.5)
    rows = pl.concat(measure(prepared(_sample(_three_cells()), settings), metrics(), settings, GeometryWriter(tmp_path / "meshes")),
                     how="diagonal_relaxed")
    objects = rows.filter(pl.col("row_type") == "object").sort("object_id")
    assert objects["file_geometry_file"].to_list() == ["meshes/s/geometry.parquet"] * 3
    file = pl.read_parquet(tmp_path / "meshes" / "s" / "geometry.parquet").sort("label_id")
    assert file["object_id"].to_list() == ["s_1", "s_2", "s_3"] and file["multires"].null_count() == 0
    assert file["surface"].null_count() == 3        # only the tileset: no surface of its own per row
    together = _tileset_where(tmp_path / "meshes" / "s", file)
    for cell in (1, 2, 3):
        own = _drawn_where(tmp_path / "meshes" / f"s_{cell}" / "geometry.parquet")[("cells", None)]
        np.testing.assert_allclose(together[cell], own, atol=2 * max(VOXEL))


def test_a_file_of_one_object_has_no_geometry_file_beside_its_own(tmp_path):
    from organella.geometry.writer import GeometryWriter
    settings = Settings(reach=0.6, chunk_edge=32, contact_max=0.5)
    arrays = _three_cells()
    one = _sample({n: np.where(arrays["cells"] == 1, a, 0).astype(a.dtype) for n, a in arrays.items()})
    rows = pl.concat(measure(prepared(one, settings), metrics(), settings, GeometryWriter(tmp_path / "meshes")), how="diagonal_relaxed")
    assert "file_geometry_file" not in rows.columns
    assert [p.name for p in (tmp_path / "meshes").iterdir()] == ["s"]
