"""The metrics and kinds of source a run knows: the built-in ones, then those other installed packages register.

A package adds to them with an entry point whose value is a function returning a list of them::

    [project.entry-points."organella.metrics"]
    mine = "my_package:metrics"           # -> [MyMetric, ...] (classes with NAME, NEEDS, PROVIDES, ROWS, COLUMNS and ``measure``; see core.contracts.Metric)

    [project.entry-points."organella.sources"]
    mine = "my_package:sources"           # -> [MySource, ...] (classes with NAME, ``accepts`` and ``open``; see core.contracts.SourceKind)

A package that fails to load is logged and left out. The built-in metrics come first, in the order a run takes them, then the registered
ones; a registered one with the same NAME as a built-in one takes its place. Kinds of source are tried registered first, then store, then folder.
"""
from __future__ import annotations

import importlib.metadata
import logging
from pathlib import Path
from typing import Any, Sequence

from organella.core.contracts import Metric, SampleSource, SourceKind
from organella.core.source import SourceOptions

log = logging.getLogger(__name__)
METRICS_GROUP = "organella.metrics"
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


def metrics(without: Sequence[str] = ()) -> tuple[Metric, ...]:
    """The metrics of a run in the order it takes them, all but the ones named in ``without``."""
    from organella.plugins.metrics import BUILT_IN
    by_name: dict[str, Any] = {m.NAME: m for m in BUILT_IN}
    for kind in registered(METRICS_GROUP):
        by_name[kind.NAME] = kind
    unknown = set(without) - set(by_name)
    if unknown:
        raise ValueError(f"no metric called {', '.join(sorted(unknown))}; there are {', '.join(by_name)}")
    return tuple(kind() for name, kind in by_name.items() if name not in without)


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
