"""The two things a run is made of that can be swapped: where samples come from, and what is measured on them.

Both are protocols: a class that has these members is one, with no base class to inherit. ``plugins/registry.py`` lists the built-in ones
and finds those other packages register.
"""
from __future__ import annotations

from pathlib import Path
from typing import ClassVar, Iterable, Mapping, Protocol

import polars as pl

from organella.core.findings import Shared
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


class Measurement(Protocol):
    """One thing measured on a sample, as rows by type. One pass may feed several row types. ``NAME`` is what a run is asked for it by."""

    NAME: ClassVar[str]

    def measure(self, sample: Sample, settings: Settings, shared: Shared) -> Mapping[RowType, pl.DataFrame]: ...
