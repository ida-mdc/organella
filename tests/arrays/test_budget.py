"""The memory budget lets chunk tasks run together only while their estimates fit, and a task bigger than it alone."""
import threading
import time

from organella.arrays.budget import Budget


def _most_at_once(budget: Budget, sizes: list[int]) -> int:
    running, most, lock = [0], [0], threading.Lock()

    def task(size: int) -> None:
        with budget.holding(size):
            with lock:
                running[0] += 1
                most[0] = max(most[0], running[0])
            time.sleep(0.05)
            with lock:
                running[0] -= 1

    threads = [threading.Thread(target=task, args=(s,)) for s in sizes]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert not any(t.is_alive() for t in threads)
    return most[0]


def test_tasks_run_together_only_as_far_as_the_budget_allows() -> None:
    assert _most_at_once(Budget(30), [10] * 8) == 3


def test_a_task_bigger_than_the_budget_still_runs_alone() -> None:
    assert _most_at_once(Budget(30), [100, 100, 100]) == 1


def test_without_a_limit_every_task_runs_at_once() -> None:
    assert _most_at_once(Budget(None), [10] * 8) == 8


def test_a_task_waits_while_the_process_holds_too_much_outside_the_tasks(monkeypatch) -> None:
    import organella.arrays.budget as budget
    monkeypatch.setattr(budget, "resident_memory", lambda: 95)
    assert _most_at_once(Budget(1000, resident_limit=100), [10] * 4) == 1


def test_in_a_dask_worker_the_memory_is_the_workers_limit() -> None:
    from distributed import Client, LocalCluster

    from organella.arrays.budget import usable_memory

    with LocalCluster(n_workers=1, threads_per_worker=1, memory_limit="1GiB", processes=False, dashboard_address=None) as cluster, \
            Client(cluster) as client:
        assert client.submit(usable_memory).result() == 1024 ** 3
