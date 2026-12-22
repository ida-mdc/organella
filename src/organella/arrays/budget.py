"""How much memory the chunk tasks of one process may hold at once.

A chunk task holds its window and the arrays it makes from it, a few times the window's bytes. Each task waits until what the tasks
running hold, plus its own estimate, fits within a share of the memory this process may use, and until the process's resident memory
leaves room for it too: what is held outside the tasks (results, other work of the run) counts. A machine with less memory runs fewer
windows at once instead of running out. A task waits for nothing while no other runs.
"""
from __future__ import annotations

import os
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import ContextManager, Iterator

# What a chunk task holds at its peak, in multiples of its window's bytes: the window, copies of it and the fields made from it.
WINDOW_FACTOR = 12
# What reading a window holds, in multiples of the bytes of the lazy arrays' blocks it touches: each block is computed whole, with what it is
# made from (the stored block, a clipped copy, the copy with specks removed).
READ_FACTOR = 3
# The share of the process's memory the chunk tasks may hold together; the rest is the scheduler, the results and the allocator's slack.
SHARE = 0.6
# The share of the process's memory its resident memory and a starting task's estimate may reach together.
RESIDENT_SHARE = 0.75
# How often a waiting task looks at the resident memory again, in seconds.
RECHECK_S = 0.5


def _cgroup_limit() -> int | None:
    """The memory limit of this process's control group (a Slurm job's, a container's), None where there is none."""
    limits = []
    try:
        for line in Path("/proc/self/cgroup").read_text(encoding="utf-8").splitlines():
            hierarchy, controllers, path = line.split(":", 2)
            if hierarchy == "0":                       # cgroup v2: the limit of the group and of every group above it
                at = Path("/sys/fs/cgroup") / path.lstrip("/")
                for group in (at, *at.parents):
                    if not str(group).startswith("/sys/fs/cgroup"):
                        break
                    value = (group / "memory.max").read_text(encoding="utf-8").strip() if (group / "memory.max").exists() else "max"
                    if value != "max":
                        limits.append(int(value))
            elif "memory" in controllers.split(","):   # cgroup v1
                file = Path("/sys/fs/cgroup/memory", path.lstrip("/"), "memory.limit_in_bytes")
                if file.exists():
                    limits.append(int(file.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    return min(limits) if limits else None


def _worker_limit() -> int | None:
    """The memory limit of the dask worker this process is, None where it is none: several workers can share one node's memory."""
    try:
        from distributed import get_worker
        return int(get_worker().memory_manager.memory_limit or 0) or None
    except (ImportError, ValueError, AttributeError):
        return None


def usable_memory() -> int | None:
    """The memory this process may use: the least of its dask worker's limit, its control group's limit and the machine's memory."""
    try:
        physical = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        physical = None
    known = [m for m in (_worker_limit(), _cgroup_limit(), physical) if m]
    return min(known) if known else None


class Budget:
    """Bytes the running chunk tasks hold, kept within ``limit``."""

    def __init__(self, limit: int | None, resident_limit: int | None = None) -> None:
        self.limit, self.resident_limit, self.held, self.running = limit, resident_limit, 0, 0
        self._changed = threading.Condition()

    def _fits(self, nbytes: int) -> bool:
        if self.limit is None or self.running == 0:
            return True
        resident = resident_memory()
        return self.held + nbytes <= self.limit and (self.resident_limit is None or resident is None or resident + nbytes <= self.resident_limit)

    @contextmanager
    def holding(self, nbytes: int) -> Iterator[None]:
        with self._changed:
            while not self._fits(nbytes):
                self._changed.wait(RECHECK_S)
            self.held, self.running = self.held + nbytes, self.running + 1
        try:
            yield
        finally:
            with self._changed:
                self.held, self.running = self.held - nbytes, self.running - 1
                self._changed.notify_all()


def resident_memory() -> int | None:
    """The memory this process holds now, None where that cannot be read."""
    try:
        return int(Path("/proc/self/statm").read_text(encoding="utf-8").split()[1]) * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, IndexError, AttributeError):
        return None


_budget: Budget | None = None
_made = threading.Lock()


def _the_budget() -> Budget:
    """The process's budget, made by its first task: in a dask worker, only a task knows the worker it runs in."""
    global _budget
    with _made:
        if _budget is None:
            usable = usable_memory()
            _budget = Budget(int(usable * SHARE) if usable else None, int(usable * RESIDENT_SHARE) if usable else None)
        return _budget


def holding(nbytes: int) -> ContextManager[None]:
    """Wait until the tasks running leave room for one that holds ``nbytes`` at most, and count it while it runs."""
    return _the_budget().holding(nbytes)
