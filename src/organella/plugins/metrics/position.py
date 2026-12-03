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

    def measure(self, sample: Sample, settings: Settings, found: Mapping[str, Any]) -> Result:
        edge = np.array(sample.voxel_size.size)
        instances = []
        for s in sample.labelled():
            stats = found["stats"][s.name]
            if not (settings.instances and stats.height):
                continue
            centroids = stats.select(f"c{i}" for i in range(len(edge))).to_numpy() * edge
            closest = cKDTree(centroids).query(centroids, k=2)[0][:, 1] if stats.height > 1 else np.full(stats.height, np.nan)
            instances.append(instance_columns(s.name, stats["id"], instance_distance_to_closest_same_type=closest,
                                              **{f"instance_centroid_{a}": centroids[:, i] for i, a in enumerate(sample.voxel_size.axes)}))
        return Result({RowType.INSTANCE: stacked(instances)})
