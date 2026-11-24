"""Lines in the log that say where a long run is."""
from __future__ import annotations

import logging
import time
from contextlib import contextmanager
from typing import Iterator

QUIET_SECONDS = 60      # a counting line is written at most this often


@contextmanager
def phase(log: logging.Logger, name: str) -> Iterator[None]:
    """A line when ``name`` starts and one with its duration when it ends."""
    log.info("%s ...", name)
    began = time.time()
    try:
        yield
    finally:
        log.info("%s took %s", name, duration(time.time() - began))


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
