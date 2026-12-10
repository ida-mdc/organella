"""Distance fields: the distance in the report's unit from every voxel to the nearest voxel of a target, as a lazy array."""
from __future__ import annotations

import dask.array as da
import numpy as np
import SimpleITK as sitk
from typing import Sequence

from organella.core import VoxelSize


def reach_cap(reach: float) -> np.float32:
    """The reach as the distance field stores it. Every comparison with the field uses this one number."""
    return np.float32(reach)


def longest_distance(shape: Sequence[int], voxel_size: VoxelSize) -> float:
    """The diagonal of the volume: no two voxels are farther apart, so no distance inside it reaches this."""
    return float(np.linalg.norm(np.array(shape) * np.array(voxel_size.size)))


def distance_to(target: da.Array, voxel_size: VoxelSize, reach: float | None) -> da.Array:
    """µm from every voxel to the nearest ``target`` voxel, in float32.

    With a reach, each chunk is read with a halo of the reach and anything farther reads as the cap. Without one the volume is
    transformed as a single block and every distance is exact; where there is no target at all every voxel reads as the diagonal.
    """
    if reach is None:
        diagonal = np.float32(longest_distance(target.shape, voxel_size))

        def whole(volume: np.ndarray) -> np.ndarray:
            if not volume.any():
                return np.full(volume.shape, diagonal, dtype=np.float32)
            return distance_to_voxels(volume, voxel_size.size)

        return target.rechunk(-1).map_blocks(whole, dtype=np.float32).rechunk(target.chunks)
    cap = reach_cap(reach)

    def per_chunk(chunk: np.ndarray) -> np.ndarray:
        if not chunk.any():
            return np.full(chunk.shape, cap, dtype=np.float32)
        return np.minimum(distance_to_voxels(chunk, voxel_size.size), cap)

    # A halo longer than the volume holds nothing past its edge, so it is cut to the volume.
    halo = tuple(min(h, n) for h, n in zip(voxel_size.voxels_within(reach), target.shape, strict=True))
    field = target.map_overlap(per_chunk, depth=halo, boundary=0, dtype=np.float32)
    return field.rechunk(target.chunks)  # overlap rechunks a trailing chunk shorter than the halo


def distance_to_voxels(target: np.ndarray, spacing_phys: Sequence[float]) -> np.ndarray:
    """µm from every voxel to the nearest True voxel of ``target``, float32; 0 on and inside the target.

    ITK's Maurer transform: exact and multi-threaded inside; ``edt`` holds the GIL.
    The edge of the array is not a target. The array must have a target voxel in it.
    """
    image = sitk.GetImageFromArray(np.ascontiguousarray(target, dtype=np.uint8))
    image.SetSpacing(tuple(float(s) for s in reversed(spacing_phys)))  # ITK orders x, y, z
    signed = sitk.SignedMaurerDistanceMap(image, insideIsPositive=False, squaredDistance=False, useImageSpacing=True)
    return np.maximum(sitk.GetArrayFromImage(signed), 0.0)
