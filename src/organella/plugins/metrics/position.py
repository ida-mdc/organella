"""``position``: where each instance's centroid is, and how far the centroid of the closest other instance of its structure is.

    instance rows  distance_to_closest_same_type, centroid_<axis>
"""
from __future__ import annotations

from typing import Any, Mapping

import numpy as np
from scipy.spatial import cKDTree

from organella.core import RowType, Sample
from organella.core.contracts import Result
from organella.core.rows import instance_columns, stacked
from organella.core.settings import Settings


class Position:
    NAME = "position"
    NEEDS = ("stats",)
    PROVIDES = ()
    ROWS = (RowType.INSTANCE,)

    def measure(self, sample: Sample, settings: Settings, found: Mapping[int, Mapping[str, Any]]) -> dict[int, Result]:
        return {cell: self._of(sample, settings, found[cell]["stats"]) for cell in sample.objects.ids}

    @staticmethod
    def _of(sample: Sample, settings: Settings, all_stats: Mapping[str, Any]) -> Result:
        edge = np.array(sample.voxel_size.size)
        instances = []
        for s in sample.labelled():
            stats = all_stats[s.name]
            if not (settings.instances and stats.height):
                continue
            centroids = stats.select(f"c{i}" for i in range(len(edge))).to_numpy() * edge
            closest = nearest_other(centroids, settings.reach) if stats.height > 1 else np.full(stats.height, np.nan)
            instances.append(instance_columns(s.name, stats["id"], instance_distance_to_closest_same_type=closest,
                                              **{f"instance_centroid_{a}": centroids[:, i] for i, a in enumerate(sample.voxel_size.axes)}))
        return Result({RowType.INSTANCE: stacked(instances)})


def nearest_other(centroids: np.ndarray, reach: float | None) -> np.ndarray:
    """Distance from each centroid to the nearest other; with a ``reach``, a farther one reads as the reach, as every distance does."""
    bound = np.inf if reach is None else reach
    found = cKDTree(centroids).query(centroids, k=2, distance_upper_bound=bound)[0][:, 1]
    return np.where(np.isinf(found), bound, found) if reach is not None else found
