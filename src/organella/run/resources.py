"""What a run cost: how long it took and what it used of the machine, for the report's footer."""
from __future__ import annotations

import os
import platform
import sys
import time
from dataclasses import dataclass, field

from organella import __version__
from organella.progress import phase_seconds, reset_phase_seconds

try:
    import resource       # not on Windows
except ImportError:
    resource = None  # type: ignore[assignment]


def physical_memory() -> int | None:
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        return None


def _cores() -> int:
    """Cores this process may use: what the scheduler gave a job, not what the node has."""
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:
        return os.cpu_count() or 1


def _usage() -> tuple[float, int | None]:
    """CPU seconds of this process and of the worker processes it has finished with, and the peak memory (bytes) of the largest of them."""
    if resource is None:
        return time.process_time(), None
    own, children = resource.getrusage(resource.RUSAGE_SELF), resource.getrusage(resource.RUSAGE_CHILDREN)
    unit = 1 if sys.platform == "darwin" else 1024      # ru_maxrss is bytes on macOS and kilobytes elsewhere
    return (own.ru_utime + own.ru_stime + children.ru_utime + children.ru_stime,
            int(max(own.ru_maxrss, children.ru_maxrss) * unit))


_REMOTE_CPU = [0.0]


def add_remote_cpu(after: dict[str, float], before: dict[str, float]) -> None:
    """Count CPU seconds used by cluster workers over a stretch of the run: what each worker present at both ends used in between."""
    _REMOTE_CPU[0] += sum(max(0.0, used - before[name]) for name, used in after.items() if name in before)


@dataclass
class Meter:
    """Started when a run starts; ``snapshot`` says what it cost up to then, as the footer records it."""

    began: float = field(default_factory=time.perf_counter)
    cpu_began: float = field(default_factory=lambda: _usage()[0])

    def __post_init__(self) -> None:
        reset_phase_seconds()
        _REMOTE_CPU[0] = 0.0

    def snapshot(self) -> dict:
        """Wall and CPU seconds of the run, the peak memory of its largest process (None where the system does not say), the machine it ran on,
        and the seconds of each phase (phases of different threads overlap, so they can add up to more than the wall time)."""
        cpu, peak = _usage()
        return {
            "wall_s": round(time.perf_counter() - self.began, 3),
            "cpu_s": round(cpu - self.cpu_began + _REMOTE_CPU[0], 3),
            "peak_memory_bytes": peak,
            "cores": _cores(),
            "memory_total_bytes": physical_memory(),
            "platform": f"{platform.system()} {platform.release()}",
            "python": platform.python_version(),
            "organella": __version__,
            "phases_s": {name: round(seconds, 3) for name, seconds in phase_seconds().items()},
        }
