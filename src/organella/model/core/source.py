"""Where samples come from."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterable, Protocol

from organella.model.core.sample import Sample


@dataclass(frozen=True)
class SampleRef:
    """A sample named before it is opened, so one that cannot be opened is a failure of its own."""

    id: str
    open: Callable[[], Sample]
    signature: str = ""   # what the sample's rows depend on beyond the settings (its files, how they are read); see ``process``


class SampleSource(Protocol):
    """Where samples come from (a folder of images, a store); opening one is cheap, its arrays stay lazy."""

    def samples(self) -> Iterable[SampleRef]: ...
