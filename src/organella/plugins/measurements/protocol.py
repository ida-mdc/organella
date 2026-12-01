"""What a measurement is to the run that calls it."""
from __future__ import annotations

from typing import ClassVar, Mapping, Protocol

import polars as pl

from organella.core import RowType, Sample
from organella.core.findings import Shared
from organella.core.settings import Settings


class Measurement(Protocol):
    """One thing measured on a sample, as rows by type. One pass may feed several row types. ``NAME`` is what a run is asked for it by."""

    NAME: ClassVar[str]

    def measure(self, sample: Sample, settings: Settings, shared: Shared) -> Mapping[RowType, pl.DataFrame]: ...
