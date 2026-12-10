"""Lines in the log that say where a long run is."""
from __future__ import annotations

import logging
import threading
import time
from contextlib import contextmanager
from typing import Iterator

QUIET_SECONDS = 60      # a counting line is written at most this often


_PHASES: dict[str, float] = {}
_PHASES_LOCK = threading.Lock()


def reset_phase_seconds() -> None:
    with _PHASES_LOCK:
        _PHASES.clear()


def add_phase_seconds(seconds: dict[str, float]) -> None:
    """Count seconds spent in phases by another process (a cell measured in a process of its own)."""
    with _PHASES_LOCK:
        for name, took in seconds.items():
            _PHASES[name] = _PHASES.get(name, 0.0) + took


def phase_seconds() -> dict[str, float]:
    """The seconds spent in each named phase since ``reset_phase_seconds``, every sample added up."""
    with _PHASES_LOCK:
        return dict(_PHASES)


@contextmanager
def phase(log: logging.Logger, name: str) -> Iterator[None]:
    """A line when ``name`` starts and one with its duration when it ends."""
    log.info("%s ...", name)
    began = time.time()
    try:
        yield
    finally:
        seconds = time.time() - began
        with _PHASES_LOCK:
            _PHASES[name] = _PHASES.get(name, 0.0) + seconds
        log.info("%s took %s", name, duration(seconds))


class Counter:
    """``done/total`` lines for a loop, the first, the last, and one every QUIET_SECONDS between."""

    def __init__(self, log: logging.Logger, what: str, total: int) -> None:
        self.log, self.what, self.total = log, what, total
        self.began = self.last = time.time()

    def reached(self, done: int) -> None:
        now = time.time()
        if done == self.total or now - self.last >= QUIET_SECONDS or self.last == self.began:
            self.log.info("  %s %d/%d (%s)", self.what, done, self.total, duration(now - self.began))
            self.last = now


def duration(seconds: float) -> str:
    minutes, rest = divmod(int(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours} h {minutes:02d} min" if hours else f"{minutes} min {rest:02d} s" if minutes else f"{rest} s"
