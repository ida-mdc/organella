"""How much memory the chunk tasks of one process may hold at once.

A chunk task holds its window and the arrays it makes from it, a few times the window's bytes. Each task waits until what the tasks
running hold, plus its own estimate, fits within a share of the memory this process may use, so a machine with less memory runs fewer
windows at once instead of running out. A task bigger than the whole budget runs alone.
"""
from __future__ import annotations

import os
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import ContextManager, Iterator

# What a chunk task holds at its peak, in multiples of its window's bytes: the window, copies of it and the fields made from it.
WINDOW_FACTOR = 12
# The share of the process's memory the chunk tasks may hold together; the rest is the scheduler, the results and the allocator's slack.
SHARE = 0.6


def _cgroup_limit() -> int | None:
    """The memory limit of this process's control group (a Slurm job's, a container's), None where there is none."""
    limits = []
    try:
        for line in Path("/proc/self/cgroup").read_text().splitlines():
            hierarchy, controllers, path = line.split(":", 2)
            if hierarchy == "0":                       # cgroup v2: the limit of the group and of every group above it
                at = Path("/sys/fs/cgroup") / path.lstrip("/")
                for group in (at, *at.parents):
                    if not str(group).startswith("/sys/fs/cgroup"):
                        break
                    value = (group / "memory.max").read_text().strip() if (group / "memory.max").exists() else "max"
                    if value != "max":
                        limits.append(int(value))
            elif "memory" in controllers.split(","):   # cgroup v1
                file = Path("/sys/fs/cgroup/memory", path.lstrip("/"), "memory.limit_in_bytes")
                if file.exists():
                    limits.append(int(file.read_text()))
    except (OSError, ValueError):
        pass
    return min(limits) if limits else None


def usable_memory() -> int | None:
    """The memory this process may use: its control group's limit, or the machine's memory, whichever is less."""
    try:
        physical = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        physical = None
    known = [m for m in (_cgroup_limit(), physical) if m]
    return min(known) if known else None


class Budget:
    """Bytes the running chunk tasks hold, kept within ``limit``."""

    def __init__(self, limit: int | None) -> None:
        self.limit, self.held, self.running = limit, 0, 0
        self._changed = threading.Condition()

    @contextmanager
    def holding(self, nbytes: int) -> Iterator[None]:
        with self._changed:
            self._changed.wait_for(lambda: self.limit is None or self.running == 0 or self.held + nbytes <= self.limit)
            self.held, self.running = self.held + nbytes, self.running + 1
        try:
            yield
        finally:
            with self._changed:
                self.held, self.running = self.held - nbytes, self.running - 1
                self._changed.notify_all()


_usable = usable_memory()
BUDGET = Budget(int(_usable * SHARE) if _usable else None)


def holding_windows(*windows) -> ContextManager[None]:
    """Wait until the tasks running leave room for one that works on ``windows``, and count it while it runs."""
    return BUDGET.holding(WINDOW_FACTOR * sum(int(w.nbytes) for w in windows))
