"""What a measurement is to the run that calls it."""
from __future__ import annotations

from typing import Mapping, Protocol

import polars as pl

from organella.model.core import RowType, Sample
from organella.model.core.findings import Shared
from organella.model.core.settings import Settings


class Measurement(Protocol):
    """One thing measured on a sample, as rows by type. One pass may feed several row types."""

    def measure(self, sample: Sample, settings: Settings, shared: Shared) -> Mapping[RowType, pl.DataFrame]: ...
