"""``elongation``: how much longer than wide each instance and each mask is, from the second moments of its voxels.

    entity rows    aspect_ratio_major_minor (of a mask)
    instance rows  aspect_ratio_major_minor
"""
from __future__ import annotations

from typing import Any, Mapping

import numpy as np
import polars as pl

from organella.core import Kind, RowType, Sample
from organella.core.contracts import Result
from organella.core.rows import instance_columns, stacked
from organella.core.settings import Settings

# Below this share of the longest axis' variance an axis is rounding noise, not a shape.
DEGENERATE = 1e-9


class Elongation:
    NAME = "elongation"
    NEEDS = ("stats",)
    PROVIDES = ()
    ROWS = (RowType.ENTITY, RowType.INSTANCE)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> dict[int, Result]:
        return {cell: self._of(sample, settings, found[cell]["stats"]) for cell in sample.objects.ids}

    @staticmethod
    def _of(sample: Sample, settings: Settings, stats: Mapping[str, pl.DataFrame]) -> Result:
        edge = np.array(sample.voxel_size.size)
        masks = [{"entity_name": s.name, "aspect_ratio_major_minor": float(aspect_ratio(covariance(stats[s.name], edge))[0])}
                 for s in sample.structures.values() if s.kind is Kind.MASK and stats[s.name].height]
        instances = [instance_columns(s.name, stats[s.name]["id"],
                                      instance_aspect_ratio_major_minor=aspect_ratio(covariance(stats[s.name], edge)))
                     for s in sample.labelled() if settings.instances and stats[s.name].height]
        return Result({RowType.ENTITY: pl.DataFrame(masks), RowType.INSTANCE: stacked(instances)})


def aspect_ratio(covariance: np.ndarray) -> np.ndarray:
    """Longest principal axis over shortest, from covariances ``(n, ndim, ndim)``; NaN for a degenerate shape."""
    eigenvalues = np.linalg.eigvalsh(covariance)
    shortest, longest = eigenvalues[:, 0], eigenvalues[:, -1]
    flat = shortest <= longest * DEGENERATE  # a point, a line or a plane has no shortest axis to divide by
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(flat, np.nan, np.sqrt(longest / shortest))


def covariance(stats: pl.DataFrame, edge: np.ndarray) -> np.ndarray:
    """Covariances ``(n, ndim, ndim)`` of each row's voxel volume, in µm².

    The voxels' centres give the spread between them; each voxel is itself a cube of that edge, whose own variance is edge²/12
    along its axis. Without it a block 2 voxels thick would read as 1 voxel thick, and a one-voxel-thick sheet as having no thickness."""
    ndim = len(edge)
    found = np.empty((stats.height, ndim, ndim))
    for i in range(ndim):
        for j in range(i, ndim):
            found[:, i, j] = found[:, j, i] = stats[f"v{i}{j}"].to_numpy() * edge[i] * edge[j]
        found[:, i, i] += edge[i] ** 2 / 12.0
    return found
