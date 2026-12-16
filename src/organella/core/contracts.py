"""The things a run is made of that can be swapped: where samples come from, and the metrics measured on them.

All are protocols: a class that has these members is one, with no base class to inherit. ``plugins/registry.py`` lists the built-in ones
and finds those other packages register.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar, Iterable, Mapping, Protocol

import polars as pl

from organella.core.rows import RowType
from organella.core.sample import Sample
from organella.core.settings import Settings
from organella.core.source import SampleRef, SourceOptions


class SampleSource(Protocol):
    """Where samples come from (a folder of images, a store); opening one is cheap, its arrays stay lazy."""

    def samples(self) -> Iterable[SampleRef]: ...


class SourceKind(Protocol):
    """A kind of source a path can name. ``accepts`` says whether this kind reads the path; ``open`` makes the source."""

    NAME: ClassVar[str]

    @classmethod
    def accepts(cls, path: Path) -> bool: ...

    @classmethod
    def open(cls, path: Path, options: SourceOptions) -> SampleSource: ...


@dataclass(frozen=True)
class Result:
    """What a metric measured on one object of a sample.

    ``rows``: columns it adds, by row type. A frame of the object, entity or instance rows carries their key columns (``RowType.keys``)
    and is joined onto the rows the first metric made; a frame of any other row type is rows of its own.
    ``products``: what it leaves for later metrics and the geometry, by the names in its ``PROVIDES``.
    """

    rows: Mapping[RowType, pl.DataFrame] = field(default_factory=dict)
    products: Mapping[str, Any] = field(default_factory=dict)


class Metric(Protocol):
    """One thing measured on a sample.

    ``NAME`` is what a run asks for it by. ``NEEDS`` names the products of earlier metrics it reads from ``found``; ``PROVIDES`` the
    products it leaves. ``ROWS`` the row types it writes columns or rows to.

    A metric that is not built in also has ``COLUMNS``, a mapping of each column it writes to what it means: a run refuses a column
    nobody describes, and the report shows the text under the column. (The built-in metrics' columns are described in
    ``report.column_descriptions``.)
    """

    NAME: ClassVar[str]
    NEEDS: ClassVar[tuple[str, ...]]
    PROVIDES: ClassVar[tuple[str, ...]]
    ROWS: ClassVar[tuple[RowType, ...]]

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> Mapping[int, Result]:
        """A ``Result`` per object of the sample (``Sample.objects``), all measured together; ``found`` holds the products so far per object."""
        ...
