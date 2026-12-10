"""Worker processes for the heavy, single-threaded steps of meshing.

Threads do not speed meshing up: the numpy and C code holds the interpreter or waits on memory bandwidth,
and decimation takes a lock (``levels._DECIMATION_LOCK``). A step handed to ``run`` runs in a worker process
while the calling thread waits.

With ``workers`` of 0 everything runs in the calling thread. A worker never starts workers.
"""
from __future__ import annotations

import atexit
import multiprocessing
import os
import threading
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from typing import Any, Callable

_lock = threading.Lock()
_pool: ProcessPoolExecutor | None = None
_size = 0


def available_cores() -> int:
    """Cores this process may use: what the scheduler gave a job, not what the node has."""
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:
        return os.cpu_count() or 1


def configure(workers: int) -> None:
    """How many worker processes later calls may use (0: none). A change closes the pool that was running."""
    global _size
    with _lock:
        if workers != _size:
            _shutdown_locked()
        _size = max(0, int(workers))


def _shutdown_locked() -> None:
    global _pool
    if _pool is not None:
        _pool.shutdown(wait=True, cancel_futures=True)
        _pool = None


def shutdown() -> None:
    with _lock:
        _shutdown_locked()


atexit.register(shutdown)


def in_worker() -> bool:
    return multiprocessing.current_process().name != "MainProcess"


class WorkersFailed(Exception):
    """The worker processes died or could not start. Not a RuntimeError (as BrokenProcessPool is), so the mesher's
    handling of a speck that encloses no surface does not mistake it for one."""


def run(function: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """``function(*args, **kwargs)`` in a worker process, or here when there are none. ``function`` must be importable."""
    global _pool
    if _size <= 0 or in_worker():
        return function(*args, **kwargs)
    with _lock:
        if _pool is None:      # one pool, however many threads ask for it at once
            _pool = ProcessPoolExecutor(_size, mp_context=multiprocessing.get_context("spawn"))
        pool = _pool
    try:
        return pool.submit(function, *args, **kwargs).result()
    except BrokenProcessPool as error:
        with _lock:
            if _pool is pool:     # a pool with a dead worker takes no more work; the next call starts a new one
                _pool = None
        pool.shutdown(wait=False, cancel_futures=True)
        raise WorkersFailed(f"the meshing worker processes stopped ({error}); rerun with --mesh-workers 0 to mesh in this process") from error


def pool_size() -> int:
    """How many worker processes there are (0: none)."""
    return _size
