"""Where samples come from."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Callable, ClassVar, Iterable, Mapping, Protocol, Sequence

from organella.core.sample import Sample


@dataclass(frozen=True)
class SampleRef:
    """A sample named before it is opened, so one that cannot be opened is a failure of its own."""

    id: str
    open: Callable[[], Sample]
    signature: str = ""   # what the sample's rows depend on beyond the settings (its files, how they are read); see ``process``


class SampleSource(Protocol):
    """Where samples come from (a folder of images, a store); opening one is cheap, its arrays stay lazy."""

    def samples(self) -> Iterable[SampleRef]: ...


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


class SourceKind(Protocol):
    """A kind of source a path can name. ``accepts`` says whether this kind reads the path; ``open`` makes the source."""

    NAME: ClassVar[str]

    @classmethod
    def accepts(cls, path: Path) -> bool: ...

    @classmethod
    def open(cls, path: Path, options: SourceOptions) -> SampleSource: ...
