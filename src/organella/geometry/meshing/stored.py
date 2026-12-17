"""The mesh of each label that a geometry file keeps: the label's pieces of one level of the tiles, joined."""
from __future__ import annotations

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from collections import OrderedDict
from typing import Sequence

from organella.geometry.fit import MAX_EDGE_VOXELS
from organella.geometry.levels import MIN_COARSE_AREA, Level, area
from organella.geometry.tileset import read_glb_with_ids

# Decoded tiles a level keeps while its labels are assembled one at a time: the tiles a label crosses are mostly next to each other.
DECODED_TILES = 64
# A label of at most this many vertices at its finest level is stored there whole; a bigger one keeps a coarser level.
SMALL_STORED_VERTICES = 6_000
# Two vertices of one label this close, in samples of the level, are one: the tiles are Draco streams whose positions are rounded to
# 1 / 16384 of the tile, which is 128 / 16384 of a sample, so two copies of a border vertex are less than that apart.
WELD_SAMPLES = 0.012
# A level's surface is at most half its sample from the voxels' (a sample is 2^level voxels), so a surface that must lie within ``MAX_EDGE_VOXELS`` of them
# comes from a level whose sample is at most twice that: the stored mesh is never from a coarser one.
DEEPEST_STORED = int(np.log2(2 * MAX_EDGE_VOXELS))


def _welded(xyz: np.ndarray, faces: np.ndarray, piece: np.ndarray, tolerance: float) -> tuple[np.ndarray, np.ndarray]:
    """One mesh from pieces that were made apart: vertices of different pieces (``piece`` gives each vertex's) within ``tolerance`` (µm) become
    one. Two vertices of one piece stay two, as a piece can have two copies of a vertex where its label's parts meet at a point. A face left with
    a vertex twice is dropped."""
    pairs = cKDTree(xyz).query_pairs(tolerance, output_type="ndarray")
    pairs = pairs[piece[pairs[:, 0]] != piece[pairs[:, 1]]] if len(pairs) else pairs
    if not len(pairs):
        return xyz, faces
    _, group = connected_components(coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(xyz), len(xyz))), directed=False)
    faces = group[faces]
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    return xyz[np.unique(group, return_index=True)[1]], faces


class LabelMeshes:
    """Each label's mesh (vertices in µm, faces) in the tiles of ``level``, the pieces from different tiles welded where the tiles meet. A label is
    assembled when it is asked for, from the tiles that hold it, so only one label's pieces and a few decoded tiles are held at a time."""

    def __init__(self, level: Level) -> None:
        self.level = level
        self.holding: dict[int, list[int]] = {}
        self.unknown: list[int] = []        # tiles that do not say which labels they hold
        for f, fragment in enumerate(level.fragments):
            if fragment.labels:
                for label in fragment.labels:
                    self.holding.setdefault(label, []).append(f)
            else:
                self.unknown.append(f)
        self._decoded: OrderedDict[int, tuple] = OrderedDict()

    def _tile(self, f: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        if f not in self._decoded:
            xyz, faces, ids = read_glb_with_ids(self.level.fragments[f].tile)
            self._decoded[f] = (xyz, faces, ids[faces[:, 0]])
            if len(self._decoded) > DECODED_TILES:
                self._decoded.popitem(last=False)
        self._decoded.move_to_end(f)
        return self._decoded[f]

    def labels(self) -> list[int]:
        """The labels the tiles hold."""
        return sorted({*self.holding, *(int(v) for f in self.unknown for v in np.unique(self._tile(f)[2]))})

    def get(self, label: int) -> tuple[np.ndarray, np.ndarray] | None:
        found = []
        for f in [*self.holding.get(label, []), *self.unknown]:
            xyz, faces, owner = self._tile(f)
            mine = faces[owner == label]
            if len(mine):
                used, local = np.unique(mine, return_inverse=True)
                found.append((xyz[used], local.reshape(-1, 3)))
        if not found:
            return None
        starts = np.cumsum([0] + [len(x) for x, _ in found])[:-1]
        piece = np.concatenate([np.full(len(x), k) for k, (x, _) in enumerate(found)])
        return _welded(np.concatenate([x for x, _ in found]), np.concatenate([f + s for (_, f), s in zip(found, starts, strict=True)]), piece,
                       WELD_SAMPLES * self.level.error_phys)


def stored_surfaces(levels: list[Level], count: int, limit: int = 0, areas: Sequence[float | None] | None = None
                    ) -> list[tuple[np.ndarray, np.ndarray]]:
    """For each of ``count`` labels, the mesh the geometry file keeps, a part of one level's tiles.

    With ``areas`` (what each label's surface measures, in the units of the mesh squared) a label of at most ``SMALL_STORED_VERTICES`` keeps its
    finest surface, a bigger one the coarsest stored level where it keeps at least ``MIN_COARSE_AREA`` of that, else its finest; no level past
    ``DEEPEST_STORED`` is stored. Without, it is the finest level with at most ``limit`` vertices, past ``DEEPEST_STORED`` too if none before it
    is, else the coarsest (0 asks for it), and a label that has nothing there is taken from the next coarser level that has it, else the next
    finer."""
    if areas is not None or not limit or any(sum(f.vertices for f in level.fragments) <= limit for level in levels[:DEEPEST_STORED + 1]):
        levels = levels[:DEEPEST_STORED + 1]
    meshes = [LabelMeshes(level) for level in levels]

    def at(level: int) -> LabelMeshes:
        return meshes[level]

    found: dict[int, tuple[np.ndarray, np.ndarray]] = {}
    if areas is None:
        start = next((i for i, level in enumerate(levels) if limit and sum(f.vertices for f in level.fragments) <= limit), len(levels) - 1)
        for level in [*range(start, len(levels)), *reversed(range(start))]:
            for i in at(level).labels():
                if i < count and i not in found and (mesh := at(level).get(i)) is not None:
                    found[i] = mesh
    else:
        for i in range(count):
            finest = at(0).get(i)
            if finest is not None and len(finest[0]) <= SMALL_STORED_VERTICES:
                found[i] = finest
                continue
            wanted = areas[i]
            for level in reversed(range(len(levels))):
                piece = at(level).get(i)
                if piece is not None and (finest is None or not wanted or not wanted > 0 or area(*piece) >= MIN_COARSE_AREA * wanted):
                    found[i] = piece
                    break
    return [found.get(i, (np.zeros((0, 3), np.float32), np.zeros((0, 3), np.int64))) for i in range(count)]
