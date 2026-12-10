import numpy as np
import pytest
from skimage.measure import marching_cubes

from organella.geometry import multires
from organella.geometry import workers
from organella.geometry.payloads import quantised_payload


def _double(value):
    return value * 2


def _is_worker():
    return workers.in_worker()


@pytest.fixture()
def pool():
    workers.configure(2)
    yield
    workers.configure(0)
    workers.shutdown()


def test_step_runs_in_worker_process(pool):
    workers.configure(0)
    assert workers.run(_double, 21) == 42 and workers.run(_is_worker) is False
    workers.configure(2)
    assert workers.run(_double, 21) == 42 and workers.run(_is_worker) is True


def _die():
    import os
    os._exit(1)


def test_dead_workers_stop_the_run_instead_of_meshing_nothing(pool):
    # The mesher treats ValueError and RuntimeError as "no surface here"; a dead pool must not read as that.
    with pytest.raises(workers.WorkersFailed) as raised:
        workers.run(_die)
    assert not isinstance(raised.value, (ValueError, RuntimeError))


def test_levels_same_with_or_without_workers(tmp_path):
    rng = np.random.default_rng(3)
    rows = []
    for _ in range(3):
        field = rng.normal(size=(34, 34, 34)).astype(np.float32)
        from scipy import ndimage
        vertices, faces, _, _ = marching_cubes(ndimage.gaussian_filter(field, 2.5), level=0.0)
        rows.append({"entity_name": "m", "label_id": len(rows), "surface": quantised_payload(vertices[:, ::-1].astype(np.float32) * 0.1, faces.astype(np.uint32)), "surface_kind": "mesh"})
    made = {}
    for count in (0, 2):
        workers.configure(count)
        try:
            copy = [dict(r) for r in rows]
            folder = tmp_path / f"w{count}"
            assert multires.give_levels(copy, folder, min_vertices=500, fragment_vertices=400, coarsest_vertices=150) == 3
            made[count] = ([(r["multires"], r["surface"]) for r in copy], {f.relative_to(folder).as_posix(): f.read_bytes() for f in sorted(folder.rglob("*")) if f.is_file()})
        finally:
            workers.configure(0)
            workers.shutdown()
    assert made[0] == made[2]


def test_pool_works_again_after_a_worker_died(pool):
    workers.configure(1)
    with pytest.raises(workers.WorkersFailed):
        workers.run(_die)
    assert workers.run(_double, 4) == 8     # not the broken pool again
