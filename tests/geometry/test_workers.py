import pytest

from organella.geometry import workers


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


def test_pool_works_again_after_a_worker_died(pool):
    workers.configure(1)
    with pytest.raises(workers.WorkersFailed):
        workers.run(_die)
    assert workers.run(_double, 4) == 8     # not the broken pool again
