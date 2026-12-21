"""A tube built from an instance's centre line and its voxels.

The centre line is smoothed out of the voxel lattice, then each node gets the radius of a disc as large as the instance's
cross-section there (not the largest ball that fits inside, which is the narrowest width of a section that is not round).
Each end is pulled back by its radius, so the ball drawn there closes the tube where the instance ends instead of
shrinking to a point.
"""
from __future__ import annotations


import numpy as np

from organella.geometry.payloads import Floats
from organella.plugins.metrics.skeletons import smooth_centre_line

# Directions sampled around a node, in the plane across the centre line.
SECTION_RAYS = 16
# How far a ray goes, in multiples of the node's own inscribed radius plus one voxel: past this, the section runs on into
# another part of the instance, not outward.
SECTION_REACH = 4.0
# Nodes whose rays are sampled together, to bound memory: nodes x rays x steps samples at a time.
NODES_PER_BATCH = 256


def _neighbours(count: int, edges: np.ndarray) -> list[list[int]]:
    around: list[list[int]] = [[] for _ in range(count)]
    for a, b in edges:
        around[a].append(int(b))
        around[b].append(int(a))
    return around


def _tangents(vertices: np.ndarray, around: list[list[int]]) -> np.ndarray:
    """Unit direction of the centre line at each node: from one neighbour to the other, or towards the only one."""
    tangents = np.zeros_like(vertices)
    for i, near in enumerate(around):
        if len(near) >= 2:
            tangents[i] = vertices[near[0]] - vertices[near[1]]
        elif near:
            tangents[i] = vertices[near[0]] - vertices[i]
    length = np.linalg.norm(tangents, axis=1)
    tangents[length == 0] = (1.0, 0.0, 0.0)
    return tangents / np.maximum(length, 1e-12)[:, None]


def section_radii(binary: np.ndarray, origin_zyx: Floats, voxel_edge: Floats, vertices: np.ndarray,
                  edges: np.ndarray, inscribed: np.ndarray, nodes: np.ndarray | None = None) -> np.ndarray:
    """Per node (µm, z, y, x), the radius of a disc of the area of the instance's cross-section across the centre line there; of the
    ``nodes`` given (indices, all by default) when the voxels are only those round them.

    Rays leave the node in SECTION_RAYS directions in that plane and stop at the first background voxel; the area is
    half the mean of their squared lengths times 2π, so the radius is the root mean square length."""
    spacing, origin = np.asarray(voxel_edge, float), np.asarray(origin_zyx, float)
    nodes = np.arange(len(vertices)) if nodes is None else np.asarray(nodes, dtype=np.intp)
    tangents = _tangents(vertices, _neighbours(len(vertices), edges))
    # Two unit vectors across each tangent.
    helper = np.where(np.abs(tangents[:, [0]]) < 0.9, [[1.0, 0.0, 0.0]], [[0.0, 1.0, 0.0]])
    across = np.cross(tangents, helper)
    across /= np.linalg.norm(across, axis=1, keepdims=True)
    other = np.cross(tangents, across)
    angles = np.linspace(0.0, 2.0 * np.pi, SECTION_RAYS, endpoint=False)
    step = spacing.min() / 2.0
    reach = SECTION_REACH * np.asarray(inscribed, float)[nodes] + spacing.max()
    steps = np.arange(1, int(np.ceil(reach.max() / step)) + 1) * step
    shape = np.array(binary.shape)
    across, other, vertices = across[nodes], other[nodes], vertices[nodes]
    radii = np.empty(len(nodes))
    for start in range(0, len(nodes), NODES_PER_BATCH):
        part = slice(start, start + NODES_PER_BATCH)
        directions = (np.cos(angles)[None, :, None] * across[part, None, :]
                      + np.sin(angles)[None, :, None] * other[part, None, :])                  # nodes, rays, 3
        points = vertices[part, None, None, :] + steps[None, None, :, None] * directions[:, :, None, :]
        index = np.rint(points / spacing - origin).astype(np.intp)
        valid = np.all((index >= 0) & (index < shape), axis=-1)
        inside = np.zeros(valid.shape, bool)
        inside[valid] = binary[tuple(index[valid].T)]
        # The first step outside ends the ray; a ray still inside at its end has the full reach.
        out = ~inside | (steps[None, None, :] > reach[part, None, None])
        first = np.where(out.any(axis=-1), out.argmax(axis=-1), len(steps) - 1)
        lengths = np.maximum(steps[first] - step / 2.0, step / 2.0)
        radii[part] = np.sqrt(np.mean(lengths ** 2, axis=1))
    return radii


def round_ends(vertices: np.ndarray, edges: np.ndarray, radii: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Each end pulled back along its branch to the first node at least its own radius from the tip.

    The ball drawn at that node then reaches the old tip. A branch too short to pull back keeps its end."""
    around = _neighbours(len(vertices), edges)
    dropped: set[int] = set()
    for tip in (i for i, near in enumerate(around) if len(near) == 1):
        walked, before, node, passed = 0.0, -1, tip, [tip]
        while True:
            onward = [n for n in around[node] if n != before]
            if len(onward) != 1:
                passed = []          # the other end or a junction came first: the branch is shorter than its radius
                break
            walked += float(np.linalg.norm(vertices[onward[0]] - vertices[node]))
            before, node = node, onward[0]
            if walked >= radii[node]:
                break
            passed.append(node)
        dropped.update(passed)
    if not dropped:
        return vertices, edges, radii
    keep = np.ones(len(vertices), bool)
    keep[list(dropped)] = False
    renumber = np.cumsum(keep) - 1
    kept = np.array([(renumber[a], renumber[b]) for a, b in edges if keep[a] and keep[b]], dtype=np.int64).reshape(-1, 2)
    # Two ends pulled back past each other leave nodes with no edge: keep the line as it was.
    if len(kept) == 0 or np.bincount(kept.ravel(), minlength=int(keep.sum())).min() == 0:
        return vertices, edges, radii
    return vertices[keep], kept, radii[keep]


def smoothed_line(vertices: np.ndarray, edges: np.ndarray, inscribed: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """An instance's centre line (µm, z, y, x): its nodes as stored, which are smoothed already, its edges and an inscribed width per
    node, smoothed along the line in the way the line was."""
    edges = np.asarray(edges, dtype=np.int64)
    _, widths = smooth_centre_line(np.asarray(vertices, float), edges, np.asarray(inscribed, float))
    return np.asarray(vertices, float), edges, np.asarray(widths, float)


def finished_tube(points: np.ndarray, edges: np.ndarray, radii: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The tube drawn for an instance from its smoothed centre line and a section radius per node, its ends rounded."""
    return round_ends(points, edges, radii)
