import dask.array as da
import numpy as np

from organella.arrays.aggregation import Aggregation, aggregate, computed_partials, whole


def _where(read, window):
    """What a chunk reports about where it is: its first voxel, the shape of its window, whether it is last on each axis."""
    return [(tuple(int(v) for v in read.origin), window.shape, read.last, int(window[read.core].sum()))]


WHERE = Aggregation(_where, lambda reports: sorted(sum(reports, [])), lambda report: report)


def test_a_chunk_is_read_with_its_halo_and_knows_where_it_is():
    volume = np.ones((10, 7), np.uint8)
    reports = computed_partials(WHERE, da.from_array(volume, chunks=(4, 4)), halo=1)
    assert [tuple(int(v) for v in r.origin) for r, _ in reports] == [(0, 0), (0, 4), (4, 0), (4, 4), (8, 0), (8, 4)]
    by_origin = {tuple(int(v) for v in r.origin): report[0] for r, report in reports}
    assert by_origin[(0, 0)] == ((0, 0), (6, 6), (False, False), 16)       # a chunk of 4 x 4 and one voxel on every side
    assert by_origin[(8, 4)][2] == (True, True) and by_origin[(8, 4)][3] == 2 * 3   # the last chunk of each axis; its own voxels only


def test_a_halo_longer_than_a_chunk_still_reads_chunks_with_their_halo():
    volume = np.ones((9, 9), np.uint8)
    reports = computed_partials(WHERE, da.from_array(volume, chunks=2), halo=3)
    assert all(int(np.prod([n - 6 for n in report[0][1]])) == report[0][3] for _, report in reports)      # window = own voxels + 3 on each side
    assert sum(report[0][3] for _, report in reports) == 81            # every voxel is some chunk's own, once


def test_the_aggregated_result_equals_the_whole_volume_as_one_chunk():
    volume = (np.random.default_rng(0).random((17, 13)) > 0.5).astype(np.uint8)
    count = Aggregation(lambda read, window: int(window[read.core].sum()), sum)
    assert aggregate(count, da.from_array(volume, chunks=5), halo=2).compute() == whole(count, volume, halo=2) == volume.sum()
