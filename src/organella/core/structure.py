from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

import dask.array as da


class Kind(StrEnum):
    LABEL = "label"
    MASK = "mask"


@dataclass(frozen=True)
class Structure:
    """One segmented thing in a sample: ``label`` separates instances, ``mask`` is a single region."""

    name: str
    kind: Kind
    data: da.Array

    @property
    def foreground(self) -> da.Array:
        return self.data > 0
