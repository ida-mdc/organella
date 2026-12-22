"""What the metrics come to on small arrays whose answer is known: against scipy where there is an exact one."""
import json
from dataclasses import replace

import dask.array as da
import numpy as np
import polars as pl
import pytest
from scipy import ndimage

from organella.core import Kind, Sample, Structure, VoxelSize
from organella.core.settings import Settings
from organella.plugins.metrics.polarity import MASK_DEPTHS, direction_counts, direction_reach, mask_depths
from organella.plugins.registry import metrics
from organella.run.measure import measure
from organella.run.prepare import prepared


def sample_of(arrays: dict[str, np.ndarray], kinds: dict[str, Kind], voxel_edge, mask=None) -> Sample:
    return Sample("s", None, VoxelSize(voxel_edge),
                  {n: Structure(n, kinds[n], da.from_array(a, chunks=a.shape)) for n, a in arrays.items()}, mask)


def measure_all(sample: Sample, settings: Settings, chosen=None) -> pl.DataFrame:
    return pl.concat(measure(prepared(sample, settings), chosen or metrics(), settings), how="diagonal_relaxed")


def distances(report: pl.DataFrame, target: str) -> pl.DataFrame:
    return report.filter((pl.col("row_type") == "distance") & (pl.col("distance_target") == target)).sort("distance_label")


@pytest.mark.parametrize("shape,voxel,reach,chunk", [
    ((130, 40, 40), (0.1, 0.1, 0.1), 1.0, 128),
    ((40, 40, 130), (0.1, 0.1, 0.1), 1.0, 128),
    ((40, 40, 40), (0.4, 0.05, 0.02), 0.3, 16),
])
def test_shape_not_a_multiple_of_chunk(shape, voxel, reach, chunk):
    labels = np.zeros(shape, np.uint16)
    labels[3:7, 3:7, 3:7] = 1
    labels[-6:-2, -6:-2, -6:-2] = 2
    target = np.zeros(shape, np.uint8)
    target[shape[0] // 2, :, :] = 1
    report = measure_all(sample_of({"m": labels, "t": target}, {"m": Kind.LABEL, "t": Kind.MASK}, voxel),
                         Settings(reach=reach, chunk_edge=chunk))
    exact = ndimage.distance_transform_edt(target == 0, sampling=voxel)
    expected = [min(exact[labels == i].min(), reach) for i in (1, 2)]
    assert distances(report, "t")["distance"].to_numpy() == pytest.approx(expected, abs=1e-6)


@pytest.mark.parametrize("dtype", [np.uint8, np.int32, np.uint64])
def test_label_dtypes_give_the_same_instances(dtype):
    labels = np.zeros((20, 20, 20), dtype)
    labels[2:6, 2:6, 2:6] = 5
    labels[10:14, 10:14, 10:14] = 9
    report = measure_all(sample_of({"m": labels}, {"m": Kind.LABEL}, (0.1,) * 3), Settings(reach=0.3, chunk_edge=8))
    got = report.filter(pl.col("row_type") == "instance").sort("instance_label")
    assert got["instance_label"].to_list() == [5, 9]
    assert got["instance_volume"].to_numpy() == pytest.approx([64 * 1e-3] * 2)


def test_id_over_int64_is_refused():
    labels = np.zeros((8, 8, 8), np.uint64)
    labels[1:3, 1:3, 1:3] = 2**63 + 5
    with pytest.raises(ValueError, match="int64"):
        measure_all(sample_of({"m": labels}, {"m": Kind.LABEL}, (0.1,) * 3), Settings(reach=0.3, chunk_edge=8))


def test_an_empty_object_mask_is_refused():
    mask = np.zeros((8, 8, 8), np.uint8)
    with pytest.raises(ValueError, match="empty"):
        measure_all(sample_of({"c": mask}, {"c": Kind.MASK}, (0.1,) * 3, mask="c"), Settings(reach=0.3, chunk_edge=8))


def test_voxel_size_wrong_rank_is_refused():
    with pytest.raises(ValueError, match="voxel size"):
        sample_of({"m": np.zeros((4, 4), np.uint8)}, {"m": Kind.LABEL}, (0.1, 0.1, 0.1))


def test_target_on_border_is_zero_away(tmp_path):
    labels = np.zeros((16, 16, 16), np.uint8)
    labels[0:2, 4:6, 4:6] = 1
    target = np.zeros_like(labels)
    target[0, :, :] = 1
    report = measure_all(sample_of({"m": labels, "t": target}, {"m": Kind.LABEL, "t": Kind.MASK}, (0.1,) * 3),
                         Settings(reach=0.5, chunk_edge=8))
    assert distances(report, "t")["distance"][0] == 0.0


def test_plane_is_measured():
    labels = np.zeros((40, 40), np.uint16)
    labels[8:20, 8:20] = 1
    target = np.zeros((40, 40), np.uint8)
    target[24, :] = 1
    kinds = {"cell": Kind.MASK, "m": Kind.LABEL, "t": Kind.MASK}
    s = sample_of({"cell": np.ones((40, 40), np.uint8), "m": labels, "t": target}, kinds, (0.1, 0.2), mask="cell")
    report = measure_all(s, Settings(reach=1.0, chunk_edge=32))
    exact = ndimage.distance_transform_edt(target == 0, sampling=(0.1, 0.2))
    assert distances(report, "t")["distance"][0] == pytest.approx(exact[labels == 1].min(), abs=1e-6)
    row = report.filter(pl.col("row_type") == "instance").row(0, named=True)
    assert row["instance_area"] == pytest.approx(144 * 0.02)
    assert 0.7 < row["instance_circularity"] <= 1.1 and row["instance_perimeter"] > 0
    assert "instance_volume" not in report.columns and "total_area" in report.columns
    assert report.filter(pl.col("row_type") == "object")["object_area"][0] == pytest.approx(1600 * 0.02)


def test_empty_structure_beside_measured_one():
    present = np.zeros((16, 16, 16), np.uint16)
    present[2:6, 2:6, 2:6] = 1
    kinds = {"a": Kind.LABEL, "b": Kind.LABEL}
    report = measure_all(sample_of({"a": present, "b": np.zeros_like(present)}, kinds, (0.1,) * 3), Settings(reach=0.3, chunk_edge=8))
    assert report.filter(pl.col("row_type") == "instance")["instance_entity"].unique().to_list() == ["a"]
    assert distances(report, "b")["distance"].to_list() == [0.3]                       # nothing to be near: the reach
    assert report.filter(pl.col("row_type") == "baseline")["baseline_target"].to_list() == ["a"]   # and no baseline to it


def test_object_mask_distance_is_depth():
    shape, voxel, reach = (30, 40, 40), (0.1, 0.05, 0.05), 0.6
    cell = np.zeros(shape, np.uint8)
    cell[5:25, 8:32, 8:32] = 1
    labels = np.zeros(shape, np.uint16)
    labels[12:16, 18:22, 18:22] = 1      # deep inside
    labels[6:8, 9:11, 9:11] = 2          # near the corner of the cell
    s = sample_of({"cell": cell, "m": labels}, {"cell": Kind.MASK, "m": Kind.LABEL}, voxel, mask="cell")
    report = measure_all(s, Settings(reach=reach, chunk_edge=16))
    depth = ndimage.distance_transform_edt(cell, sampling=voxel)
    expected = [min(depth[labels == i].min(), reach) for i in (1, 2)]
    assert distances(report, "cell")["distance"].to_numpy() == pytest.approx(expected, abs=1e-6)
    baseline = report.filter((pl.col("row_type") == "baseline") & (pl.col("baseline_target") == "cell"))
    assert baseline["baseline_voxels"][0] == int(cell.sum())


def test_contacts_rows_and_switch():
    labels = np.zeros((20, 20, 20), np.uint16)
    labels[2:6, 2:6, 2:6] = 1
    labels[6:10, 2:6, 2:6] = 2          # shares a face with 1
    labels[15:19, 15:19, 15:19] = 3     # far from both
    cell = np.ones_like(labels, dtype=np.uint8)
    s = sample_of({"cell": cell, "m": labels}, {"cell": Kind.MASK, "m": Kind.LABEL}, (0.1,) * 3, mask="cell")
    report = measure_all(s, Settings(reach=0.3, chunk_edge=8, contact_max=0.3))
    contacts = report.filter(pl.col("row_type") == "contact")
    assert contacts.select("contact_entity", "contact_label_a", "contact_label_b").rows() == [("m", 1, 2)]
    assert contacts["contact_gap"][0] == pytest.approx(0.1)      # one voxel step, not zero
    assert report.filter(pl.col("row_type") == "object")["contact_count"][0] == 1
    off = measure_all(s, Settings(reach=0.3, chunk_edge=8, contacts=False))
    assert "contact_count" not in off.columns and off.filter(pl.col("row_type") == "contact").is_empty()


def test_skeleton_columns_and_tip_distances():
    shape = (16, 16, 60)
    z, y, x = np.indices(shape)
    tube = ((y - 8) ** 2 + (z - 8) ** 2 <= 3.5 ** 2) & (x >= 6) & (x <= 53)    # 48 voxels long, along x
    wall = np.zeros(shape, np.uint8)
    wall[:, :, 0:3] = 1                                                           # beside the tube's low-x end
    labels = tube.astype(np.uint16)
    s = sample_of({"t": labels, "wall": wall}, {"t": Kind.LABEL, "wall": Kind.MASK}, (0.1,) * 3)
    report = measure_all(s, Settings(reach=4.0, chunk_edge=48, contacts=False, skeletons=frozenset({"t"})))
    row = report.filter(pl.col("row_type") == "instance").row(0, named=True)
    assert row["instance_branches"] == 1 and row["instance_length"] > 4.0 and row["instance_tortuosity"] >= 1.0
    far = report.filter((pl.col("row_type") == "distance") & (pl.col("distance_target") == "wall")).row(0, named=True)
    assert far["distance_end_min"] < far["distance_end_max"]               # one end by the wall, the other not
    assert far["distance_end_min"] == pytest.approx(far["distance"], abs=0.35)


def test_skeleton_columns_only_when_asked():
    shape = (16, 16, 40)
    z, y, x = np.indices(shape)
    tube = (((y - 8) ** 2 + (z - 8) ** 2 <= 3.5 ** 2) & (x >= 5) & (x <= 34)).astype(np.uint16)
    blobs = np.zeros(shape, np.uint16)
    blobs[2:5, 2:5, 2:5] = 1
    wall = np.zeros(shape, np.uint8)
    wall[:, :, 0:2] = 1
    kinds = {"tube": Kind.LABEL, "blobs": Kind.LABEL, "wall": Kind.MASK, "ghost": Kind.MASK}
    s = sample_of({"tube": tube, "blobs": blobs, "wall": wall, "ghost": np.zeros(shape, np.uint8)}, kinds, (0.1,) * 3)
    settings = Settings(reach=1.0, chunk_edge=48, contacts=False)
    plain = measure_all(s, settings)
    assert not [c for c in plain.columns if "branches" in c or "tortuosity" in c or "_end_" in c]
    report = measure_all(s, replace(settings, skeletons=frozenset({"tube"})))
    got = report.filter(pl.col("row_type") == "instance").sort("instance_entity")
    assert np.isnan(got["instance_branches"][0]) and got["instance_branches"][1] == 1          # blobs were not traced, the tube was
    towards = lambda name: report.filter((pl.col("row_type") == "distance") & (pl.col("distance_entity") == "tube")
                                         & (pl.col("distance_target") == name)).row(0, named=True)
    assert towards("wall")["distance_end_min"] is not None
    assert towards("ghost")["distance_end_min"] is None and towards("ghost")["distance_end_max"] is None


def blobs_in_a_cell():
    shape = (30, 60, 80)
    z, y, x = np.indices(shape)
    cell = np.ones(shape, np.uint8)
    nucleus = (((z - 15) ** 2 + (y - 30) ** 2 + (x - 60) ** 2) <= 8 ** 2).astype(np.uint8)
    blobs = np.zeros(shape, np.uint16)
    blobs[(((z - 15) ** 2 + (y - 20) ** 2 + (x - 15) ** 2) <= 9)] = 1                               # compact, near the left
    ring = (np.hypot(y - 30, x - 40) <= 22) & (np.hypot(y - 30, x - 40) >= 19) & (np.abs(z - 15) <= 1)
    blobs[ring] = 2                                                                                 # wraps around the middle
    return sample_of({"cell": cell, "nucleus": nucleus, "blobs": blobs}, {"cell": Kind.MASK, "nucleus": Kind.MASK, "blobs": Kind.LABEL}, (0.1,) * 3, mask="cell")


def test_baseline_exclude():
    s = blobs_in_a_cell()
    plain = measure_all(s, Settings(reach=1.0, chunk_edge=48, contacts=False))
    left_out = measure_all(s, Settings(reach=1.0, chunk_edge=48, contacts=False, baseline_exclude=frozenset({"nucleus"})))
    pick = lambda r: r.filter((pl.col("row_type") == "baseline") & (pl.col("baseline_target") == "blobs")).row(0, named=True)
    nucleus_voxels = int(s.structures["nucleus"].data.sum().compute())
    assert pick(plain)["baseline_voxels"] - pick(left_out)["baseline_voxels"] == nucleus_voxels - int(((s.structures["blobs"].data > 0) & (s.structures["nucleus"].data > 0)).sum().compute())
    assert pick(left_out)["baseline_excluded"] == "nucleus" and pick(plain)["baseline_excluded"] is None
    own = left_out.filter((pl.col("row_type") == "baseline") & (pl.col("baseline_target") == "nucleus")).row(0, named=True)
    assert own["baseline_excluded"] == "nucleus"       # named by the user, so listed even where it is also the target


def test_baseline_median():
    s = blobs_in_a_cell()
    report = measure_all(s, Settings(reach=1.5, chunk_edge=48, contacts=False))
    row = report.filter((pl.col("row_type") == "baseline") & (pl.col("baseline_target") == "nucleus")).row(0, named=True)
    nucleus = s.structures["nucleus"].data.compute() > 0
    exact = ndimage.distance_transform_edt(~nucleus, sampling=(0.1,) * 3)[~nucleus]
    assert row["baseline_median"] == pytest.approx(float(np.median(np.minimum(exact, 1.5))), abs=0.005)
    assert sum(json.loads(row["baseline_hist_counts"])) == row["baseline_voxels"]


def test_histograms_count_every_voxel():
    s = blobs_in_a_cell()
    report = measure_all(s, Settings(reach=1.5, chunk_edge=48, contacts=False, distance_histograms=True))
    rows = report.filter((pl.col("row_type") == "distance") & (pl.col("distance_target") == "nucleus")).sort("distance_label")
    for row in rows.to_dicts():
        voxels = int((s.structures["blobs"].data.compute() == row["distance_label"]).sum())
        counts = json.loads(row["distance_hist_counts"])
        assert len(counts) == 20 and sum(counts) == voxels
        assert row["distance"] <= row["distance_mean"] <= 1.5 and row["distance_hist_max"] == 1.5


def test_polarity_spread_compact_and_wrapping():
    report = measure_all(blobs_in_a_cell(), Settings(reach=1.0, chunk_edge=48, contacts=False, polarity_spread=True))
    spread = dict(report.filter(pl.col("row_type") == "instance").select("instance_label", "instance_polar_spread_deg").rows())
    assert spread[1] < 8 and spread[2] > 3 * spread[1]      # a compact blob far away, against a ring around the centre
    assert "instance_polar_spread_deg" not in measure_all(blobs_in_a_cell(), Settings(reach=1.0, chunk_edge=48, contacts=False)).columns


def test_object_row_has_voxel_directions():
    long_box = np.zeros((9, 9, 61), dtype=bool)
    long_box[:, :, :] = True
    sample = sample_of({"cell": long_box}, {"cell": Kind.MASK}, (1.0, 1.0, 1.0), mask="cell")
    counts = np.array(json.loads(measure_all(sample, Settings(contacts=False)).filter(pl.col("row_type") == "object")["polar_shape_counts"][0]))
    assert counts.shape == (32, 32) and counts.sum() == long_box.size - 1       # every voxel but the centre itself
    along_x = counts[:, [0, 15, 16, 31]].sum()                                   # azimuth bins nearest the x axis
    assert along_x > counts.sum() / 2                                            # most of a long box lies along its length
    plane = direction_counts(np.array([[0.0, 1.0], [0.0, -1.0], [1.0, 0.0], [0.0, 0.0]]))
    assert plane.shape == (360,) and plane.sum() == 3
    reach = np.array(json.loads(measure_all(sample, Settings(contacts=False)).filter(pl.col("row_type") == "object")["polar_shape_reach"][0]))
    assert reach.shape == (32, 32) and np.isclose(reach.max(), np.sqrt(30 ** 2 + 4 ** 2 + 4 ** 2), atol=1.0)   # the corner of the long box
    assert np.allclose(direction_reach(np.array([[0.0, 3.0], [0.0, 1.0], [-2.0, 0.0]])).max(), 3.0)


def test_mask_counts_say_where_a_mask_lies_by_depth():
    # A ball cell with a mask that fills its inner half (by radius) and one that fills its outer shell.
    z, y, x = np.mgrid[:41, :41, :41] - 20
    r = np.sqrt(z * z + y * y + x * x)
    cell = r <= 18
    sample = sample_of({"cell": cell, "core": r <= 9, "shell": (r > 12) & cell}, {"cell": Kind.MASK, "core": Kind.MASK, "shell": Kind.MASK},
                       (1.0, 1.0, 1.0), mask="cell")
    rows = measure_all(sample, Settings(contacts=False)).filter(pl.col("row_type") == "entity")
    counts = {n: np.array(json.loads(c)) for n, c in zip(rows["entity_name"], rows["polar_mask_counts"]) if c}
    assert counts["core"].shape == (16, 16, MASK_DEPTHS)
    assert counts["core"].sum() == (r <= 9).sum() - 1 and counts["shell"].sum() == ((r > 12) & cell).sum()   # every voxel but the centre
    by_depth = {n: c.sum(axis=(0, 1)) for n, c in counts.items()}
    half = MASK_DEPTHS // 2
    assert by_depth["core"][half + 1:].sum() == 0 and by_depth["shell"][:half + 2].sum() == 0               # depth 0.5 is radius 9 of 18
    # The whole cell as its own mask: its depths follow the volume of each shell, d³, so the outer half of the depths holds most of it.
    whole = mask_depths(np.argwhere(cell).astype(float) - 20, np.full((32, 32), 18.0))
    assert whole.sum(axis=(0, 1))[half:].sum() > .8 * whole.sum()
    plane = mask_depths(np.array([[0.0, 1.0], [0.0, 3.0]]), np.full(360, 4.0))
    assert plane.shape == (72, MASK_DEPTHS) and plane.sum() == 2


def test_no_instances_keeps_structure_rows():
    report = measure_all(blobs_in_a_cell(), Settings(reach=1.0, chunk_edge=48, instances=False, contacts=False), metrics(without=("distances",)))
    assert set(report["row_type"]) == {"object", "entity"}
    entities = report.filter(pl.col("row_type") == "entity")
    assert entities.filter(pl.col("entity_name") == "blobs")["instance_count"][0] == 2 and "surface_area" in report.columns


def test_object_row_counts_overlap_once():
    er = np.zeros((8, 8, 8), np.uint8)
    er[1:7, 1:7, 1:7] = 1                       # 216 voxels
    sheets = np.zeros((8, 8, 8), np.uint8)
    sheets[2:5, 2:5, 2:5] = 1                   # 27 voxels, all inside the first
    other = np.zeros((8, 8, 8), np.uint8)
    other[0, 0, 0:4] = 1                        # 4 voxels, apart
    sample = sample_of({"er": er, "sheets": sheets, "other": other}, {k: Kind.MASK for k in ("er", "sheets", "other")}, (0.1,) * 3)
    report = measure_all(sample, Settings(reach=0.3, chunk_edge=8))
    row = report.filter(pl.col("row_type") == "object").row(0, named=True)
    entities = report.filter(pl.col("row_type") == "entity")
    assert entities["total_volume"].sum() == pytest.approx((216 + 27 + 4) * 1e-3)    # each structure's own total counts the overlap
    assert row["segmented_volume"] == pytest.approx((216 + 4) * 1e-3)                # the union counts it once


def test_union_excludes_object_mask():
    cell = np.ones((8, 8, 8), np.uint8)
    part = np.zeros((8, 8, 8), np.uint8)
    part[2:4, 2:4, 2:4] = 1
    sample = sample_of({"cell": cell, "part": part}, {"cell": Kind.MASK, "part": Kind.MASK}, (0.1,) * 3, mask="cell")
    row = measure_all(sample, Settings(reach=0.3, chunk_edge=8)).filter(pl.col("row_type") == "object").row(0, named=True)
    assert row["segmented_volume"] == pytest.approx(8 * 1e-3)


def test_labels_below_min_voxels_are_background():
    labels = np.zeros((8, 8, 8), np.uint16)
    labels[0, 0, 0] = 1            # one voxel
    labels[3:5, 3:5, 3:5] = 2      # eight voxels
    labels[6, 6, 5:8] = 3          # three voxels
    sample = sample_of({"m": labels, "t": (labels == 2)}, {"m": Kind.LABEL, "t": Kind.MASK}, (1.0, 1.0, 1.0))
    def kept(minimum):
        rows = measure_all(sample, Settings(min_voxels=minimum), metrics(without=("distances",))).filter(pl.col("row_type") == "instance")
        return sorted(rows["instance_label"].to_list()) if rows.height else []

    assert kept(0) == [1, 2, 3] and kept(1) == [1, 2, 3] and kept(2) == [2, 3] and kept(4) == [2] and kept(9) == []


def test_labels_below_min_volume_are_background_whatever_the_voxel_size():
    labels = np.zeros((8, 8, 8), np.uint16)
    labels[0, 0, 0] = 1            # one voxel
    labels[3:5, 3:5, 3:5] = 2      # eight voxels
    labels[6, 6, 5:8] = 3          # three voxels
    def kept(voxel, minimum):
        sample = sample_of({"m": labels}, {"m": Kind.LABEL}, (voxel,) * 3)
        rows = measure_all(sample, Settings(min_volume=minimum), metrics(without=("distances",))).filter(pl.col("row_type") == "instance")
        return sorted(rows["instance_label"].to_list()) if rows.height else []

    # A label of n voxels is n * voxel**3 large: the same minimum keeps different labels at different voxel sizes, and the size itself is what is compared.
    assert kept(0.5, 0) == [1, 2, 3]
    assert kept(0.5, 0.2) == [2, 3] and kept(0.5, 0.5) == [2] and kept(0.5, 1.1) == []
    assert kept(1.0, 3.0) == [2, 3] and kept(1.0, 3.5) == [2]


def test_no_reach_measures_every_distance_exactly():
    s = blobs_in_a_cell()
    report = measure_all(s, Settings(chunk_edge=48, contacts=False, distance_histograms=True))
    nucleus = s.structures["nucleus"].data.compute() > 0
    blobs = s.structures["blobs"].data.compute()
    exact = ndimage.distance_transform_edt(~nucleus, sampling=(0.1,) * 3)
    rows = distances(report, "nucleus")
    assert rows["distance"].to_numpy() == pytest.approx([exact[blobs == i].min() for i in rows["distance_label"]], abs=1e-6)
    assert not rows["distance_beyond_reach"].any()
    # The histograms run to the farthest distance anywhere in the object, and the baseline is the same field over every voxel of the region.
    region = s.region.compute() & ~nucleus
    top = float(exact[region].max())
    assert rows["distance_hist_max"].to_list() == [pytest.approx(top, abs=1e-5)] * rows.height
    base = report.filter((pl.col("row_type") == "baseline") & (pl.col("baseline_target") == "nucleus")).row(0, named=True)
    assert base["baseline_hist_max"] == pytest.approx(float(exact.max()), abs=1e-5)
    assert base["baseline_median"] == pytest.approx(float(np.median(exact[region])), abs=0.01 * float(exact.max()))
    # With a reach longer than any of these distances the answer is the same.
    capped = distances(measure_all(s, Settings(reach=4.0, chunk_edge=48, contacts=False)), "nucleus")
    assert capped["distance"].to_numpy() == pytest.approx(rows["distance"].to_numpy(), abs=1e-6)


def test_no_reach_is_refused_when_the_object_cannot_fit(monkeypatch):
    from organella.run import prepare as module
    monkeypatch.setattr(module, "_physical_memory", lambda: 1000)
    s = blobs_in_a_cell()
    with pytest.raises(ValueError, match="give --reach"):
        measure_all(s, Settings(chunk_edge=48, contacts=False))


def _distance_rows(shape, voxel, edge, reach, structures, kinds, mask="cells"):
    sample = Sample("s", None, VoxelSize(voxel), {n: Structure(n, kinds[n], da.from_array(a, chunks=edge)) for n, a in structures.items()}, mask)
    settings = Settings(reach=reach, chunk_edge=edge, contact_max=0.4)
    rows = pl.concat(measure(prepared(sample, settings), metrics(), settings), how="diagonal_relaxed")
    return rows.filter(pl.col("row_type") == "distance")


def test_distance_to_the_object_edge_does_not_depend_on_where_the_last_chunk_ends():
    # 110 = 12 * 9 + 2: the last chunk is narrower than the 5 voxels of reach, so the window of the one before it reaches past the volume.
    shape = (90, 110)
    cells = np.zeros(shape, np.uint8)
    cells[10:80, 10:110] = 1      # the object reaches the volume edge on the last axis
    blobs = np.zeros(shape, np.uint16)
    blobs[40:44, 104:108] = 1
    kinds = {"cells": Kind.MASK, "blobs": Kind.LABEL}
    chunked = _distance_rows(shape, (0.12, 0.1), 9, 0.5, {"cells": cells, "blobs": blobs}, kinds)
    whole = _distance_rows(shape, (0.12, 0.1), 128, 0.5, {"cells": cells, "blobs": blobs}, kinds)
    key = ["distance_entity", "distance_label", "distance_target"]
    assert chunked.sort(key).select(key + ["distance"]).equals(whole.sort(key).select(key + ["distance"]))


def test_a_structure_missing_from_a_cell_has_no_distance_to_it_without_a_reach():
    shape = (10, 40, 40)
    cells = np.zeros(shape, np.uint8)
    cells[:, 2:18, 2:38] = 1
    cells[:, 22:38, 2:38] = 2
    mito = np.zeros(shape, np.uint16)
    mito[3:6, 5:8, 5:15] = 1
    mito[3:6, 25:28, 5:15] = 2
    granules = np.zeros(shape, np.uint16)
    granules[3:6, 10:12, 20:22] = 1     # in the first cell only
    kinds = {"cells": Kind.MASK, "mito": Kind.LABEL, "granules": Kind.LABEL}
    rows = _distance_rows(shape, (0.1, 0.1, 0.1), 20, None, {"cells": cells, "mito": mito, "granules": granules}, kinds)
    to_granules = rows.filter(pl.col("distance_target") == "granules")
    assert to_granules["object_id"].n_unique() == 1      # only the cell that holds granules has a distance to them
    assert to_granules.height == 1 and to_granules["distance"].item() < 3


def test_distance_histograms_and_the_reach_flag_do_not_depend_on_the_chunk_edge():
    shape, voxel = (20, 30, 30), (0.2, 0.1, 0.15)
    smooth = lambda seed: ndimage.gaussian_filter(np.random.default_rng(seed).random(shape), 1.2)
    cells = np.ones(shape, np.uint8)
    blobs, others = ndimage.label(smooth(1) > 0.53)[0].astype(np.uint16), ndimage.label(smooth(2) > 0.55)[0].astype(np.uint16)
    structures, kinds = {"cells": cells, "a": blobs, "b": others}, {"cells": Kind.MASK, "a": Kind.LABEL, "b": Kind.LABEL}

    def run(edge):
        sample = Sample("s", None, VoxelSize(voxel), {n: Structure(n, kinds[n], da.from_array(x, chunks=edge)) for n, x in structures.items()}, "cells")
        settings = Settings(reach=0.5, chunk_edge=edge, contact_max=0.3, distance_histograms=True)
        rows = pl.concat(measure(prepared(sample, settings), metrics(), settings), how="diagonal_relaxed")
        key = ["distance_entity", "distance_label", "distance_target"]
        return rows.filter(pl.col("row_type") == "distance").sort(key).select(key + ["distance", "distance_beyond_reach", "distance_hist_counts"])

    small, whole = run(9), run(32)
    assert small.drop("distance").equals(whole.drop("distance"))
    assert np.allclose(small["distance"].to_numpy(), whole["distance"].to_numpy(), atol=2e-5)     # the field is kept to 1e-5 µm
