"""What every sample goes through before it is measured."""
from __future__ import annotations

from dataclasses import replace

import dask
import dask.array as da
import numpy as np

from organella.plugins.metrics.sizes import counts_and_centroids
from organella.core.settings import Settings
from organella.core import Kind, Sample


def prepared(sample: Sample, settings: Settings) -> Sample:
    sample = _on_one_chunk_grid(sample, settings.chunk_edge)
    sample = _clipped_to_region(sample) if settings.clip_to_object_mask else sample
    return _without_specks(sample, settings.min_voxels, settings.min_volume)


def _on_one_chunk_grid(sample: Sample, edge: int) -> Sample:
    """Lazy arrays only combine when their chunks line up."""
    return replace(sample, structures={
        name: replace(s, data=s.data.rechunk(edge)) for name, s in sample.structures.items()
    })


def _clipped_to_region(sample: Sample) -> Sample:
    """Measured structures stop at the object boundary; the mask itself is left as it is."""
    if sample.object_mask is None:
        return sample
    region = sample.region
    return replace(sample, structures={
        name: s if name == sample.object_mask else replace(s, data=da.where(region, s.data, 0))
        for name, s in sample.structures.items()
    })


def _without_specks(sample: Sample, minimum: int, minimum_volume: float = 0.0) -> Sample:
    """Labels of fewer than ``minimum`` voxels, or of less than ``minimum_volume`` in the report's unit, counted after clipping, become
    background. Costs one more pass over each label structure."""
    if minimum <= 1 and minimum_volume <= 0:
        return sample
    voxel_volume = sample.voxel_size.volume
    structures = {}
    for name, s in sample.structures.items():
        if s.kind is not Kind.LABEL:
            structures[name] = s
            continue
        found = dask.compute(counts_and_centroids(s.data))[0]
        small = found.filter((found["count"] < minimum) | (found["count"] * voxel_volume < minimum_volume))["id"].to_numpy()
        structures[name] = replace(s, data=s.data.map_blocks(_zeroed, small, dtype=s.data.dtype)) if small.size else s  # type: ignore[arg-type]
    return replace(sample, structures=structures)


def _zeroed(chunk: np.ndarray, ids: np.ndarray) -> np.ndarray:
    return np.where(np.isin(chunk, ids), 0, chunk).astype(chunk.dtype)
