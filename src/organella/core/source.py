"""What is handed from a source to a run: a sample named before it is opened, and the reading options the command line gave."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Mapping, Sequence

from organella.core.sample import Sample


@dataclass(frozen=True)
class SampleRef:
    """A sample named before it is opened, so one that cannot be opened is a failure of its own."""

    id: str
    open: Callable[[], Sample]
    signature: str = ""   # what the sample's rows depend on beyond the settings (its files, how they are read); see ``process``
    # Its arrays are read from a store by whoever computes a chunk of them. A sample read into memory here (TIFF files) would be sent to
    # the workers inside the task graph instead, which is why a cluster does not take its chunks one by one.
    workers_read: bool = False


@dataclass(frozen=True)
class SourceOptions:
    """What the command line says about reading, for whichever kind of source takes the path; a kind uses the fields it knows."""

    groups: Sequence[str] = ()
    object_mask: str | None = None
    voxel_size: tuple[float, ...] | None = None
    unit: str = "um"
    cache_bytes: int | None = None
    entities: frozenset[str] = frozenset()
    label_map: Mapping[int, str] | None = None
    label_map_entity: str | None = None
    chunk_edge: int | None = None
