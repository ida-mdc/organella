"""The size of a voxel, and the unit everything measured is in."""
from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass(frozen=True)
class VoxelSize:
    """Edge of one voxel along each array axis, in ``unit``. Everything measured is in this unit, and areas and volumes in its square and cube."""

    size: tuple[float, ...]
    unit: str = "um"

    def __post_init__(self) -> None:
        if not self.size or any(edge <= 0 for edge in self.size):
            raise ValueError(f"voxel size must be positive along every axis, got {self.size}")

    @property
    def ndim(self) -> int:
        return len(self.size)

    @property
    def axes(self) -> str:
        return "zyx"[-self.ndim:]

    @property
    def volume(self) -> float:
        return math.prod(self.size)

    def voxels_within(self, distance: float) -> tuple[int, ...]:
        """Whole voxels along each axis that cover ``distance``."""
        return tuple(math.ceil(distance / edge) for edge in self.size)
