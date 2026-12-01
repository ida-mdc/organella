"""The measurements and kinds of source a run knows: the built-in ones, then those other installed packages register.

A package adds to them with an entry point whose value is a function returning a list of them::

    [project.entry-points."organella.measurements"]
    mine = "my_package:measurements"      # -> [MyMeasurement, ...] (classes with a NAME and ``measure``; instantiated here)

    [project.entry-points."organella.sources"]
    mine = "my_package:sources"           # -> [MySource, ...] (classes with NAME, ``accepts`` and ``open``; see core.source.SourceKind)

A package that fails to load is logged and left out. The built-in measurements come first, in the order a run takes them, and a
registered one with the same NAME replaces the built-in. Kinds of source are tried registered first, then store, then folder.
"""
from __future__ import annotations

import importlib.metadata
import logging
from pathlib import Path
from typing import Any, Sequence

from organella.core.source import SampleSource, SourceKind, SourceOptions
from organella.plugins.measurements.protocol import Measurement

log = logging.getLogger(__name__)
MEASUREMENTS_GROUP = "organella.measurements"
SOURCES_GROUP = "organella.sources"


def registered(group: str) -> list:
    """What the installed packages register under ``group``."""
    found: list = []
    for entry in importlib.metadata.entry_points(group=group):
        try:
            found.extend(entry.load()())
        except Exception as error:
            log.error("could not load %s plugin '%s': %s", group, entry.name, error)
    return found


def measurements(names: Sequence[str] | None = None) -> tuple[Measurement, ...]:
    """The measurements of a run, all of them or the ones named, in order."""
    from organella.plugins.measurements import Distances, Statistics
    by_name = {m.NAME: m for m in (Statistics(), Distances())}
    for kind in registered(MEASUREMENTS_GROUP):
        by_name[kind.NAME] = kind()
    unknown = set(names or ()) - set(by_name)
    if unknown:
        raise ValueError(f"no measurement called {', '.join(sorted(unknown))}; there are {', '.join(by_name)}")
    return tuple(m for n, m in by_name.items() if names is None or n in names)


def source_kinds() -> list[type[SourceKind]]:
    """The kinds of source in the order they are asked about a path: registered, store, folder."""
    from organella.plugins.sources import FolderSource, StoreSource
    return [*registered(SOURCES_GROUP), StoreSource, FolderSource]


def open_source(path: Path, **options: Any) -> SampleSource:
    """The source the first kind that accepts ``path`` makes of it; the keywords are the fields of ``SourceOptions``."""
    for kind in source_kinds():
        if kind.accepts(path):
            return kind.open(path, SourceOptions(**options))
    raise ValueError(f"no kind of source reads {path}")
