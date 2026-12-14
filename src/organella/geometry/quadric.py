"""Edge-collapse simplification of a triangle mesh by quadric error, for the coarse levels of thin structures.

A port of ``TriangleMesh::SimplifyQuadricDecimation`` from Open3D (https://github.com/isl-org/Open3D, cpp/open3d/geometry/TriangleMeshSimplification.cpp),
after Garland and Heckbert, "Surface Simplification Using Quadric Error Metrics" (1997). Open3D's licence applies to what is taken from it:

    Copyright (c) 2018-2026 www.open3d.org

    Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the
    "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish,
    distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to
    the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions
    of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
    WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS
    BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
    CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Each vertex carries the sum of the squared distances to the planes of its triangles, weighted by their areas; a boundary edge adds the plane
perpendicular to its triangle, so an open edge keeps its place. Edges wait in a queue ordered by what collapsing them costs. The cheapest is
collapsed unless that would flip a triangle, shrink one to under a thousandth of its area, or give a vertex a third triangle with the same
neighbour. A lone triangle, or a piece made of few, is collapsed away whole: small pieces vanish, which a far level does not miss.

A collapsed vertex goes to the best of its edge's two ends and their middle (what Open3D does when the quadric cannot be inverted, which for a
mesh in µm is always: its test of the determinant against 1e-4 depends on the unit). The optimum of the quadric is not used: on a sheet, whose
triangles are nearly one plane, it lies far off the surface and gives spikes.
"""
from __future__ import annotations

import heapq
import math

import numpy as np

# A collapse that leaves a triangle with less than this share of its area is refused (Open3D's degenerate ratio).
MIN_AREA_SHARE = 0.001


Point = tuple[float, ...]


def _plane(a: Point, b: Point, c: Point) -> tuple[float, float, float, float, float]:
    """The unit normal and the offset of the plane through three points, and the triangle's area; all zero for a triangle with no area."""
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
    length = math.sqrt(nx * nx + ny * ny + nz * nz)
    if length == 0.0:
        return 0.0, 0.0, 0.0, 0.0, 0.0
    nx, ny, nz = nx / length, ny / length, nz / length
    return nx, ny, nz, -(nx * a[0] + ny * a[1] + nz * a[2]), 0.5 * length


def _quadric(plane: tuple[float, float, float, float, float], weight: float) -> list[float]:
    """The quadric of a plane as (A: xx, xy, xz, yy, yz, zz; b: x, y, z; c): the squared distance to the plane is v.A.v + 2 b.v + c."""
    nx, ny, nz, d, _ = plane
    return [weight * nx * nx, weight * nx * ny, weight * nx * nz, weight * ny * ny, weight * ny * nz, weight * nz * nz,
            weight * d * nx, weight * d * ny, weight * d * nz, weight * d * d]


def _cost(q: list[float], p: Point) -> float:
    return (p[0] * (q[0] * p[0] + q[1] * p[1] + q[2] * p[2]) + p[1] * (q[1] * p[0] + q[3] * p[1] + q[4] * p[2])
            + p[2] * (q[2] * p[0] + q[4] * p[1] + q[5] * p[2]) + 2 * (q[6] * p[0] + q[7] * p[1] + q[8] * p[2]) + q[9])


def simplify(xyz: np.ndarray, faces: np.ndarray, target_faces: int, maximum_error: float = math.inf,
             boundary_weight: float = 1.0) -> tuple[np.ndarray, np.ndarray]:
    """The mesh with collapses made until it has ``target_faces`` triangles, or the cheapest left costs more than ``maximum_error``
    (the summed squared distance to the planes round the two ends, in the square of the mesh's unit times its area), or none is allowed.

    Vertices are (n, 3) and faces (m, 3) indices; the result has the same layout with the vertices that are used."""
    points = [tuple(float(c) for c in row) for row in np.asarray(xyz, dtype=np.float64)]
    triangles = [list(map(int, row)) for row in np.asarray(faces, dtype=np.int64)]
    count = len(triangles)
    if count <= target_faces:
        return np.asarray(xyz), np.asarray(faces)
    at_vertex: list[set[int]] = [set() for _ in points]
    quadrics = [[0.0] * 10 for _ in points]
    sides: dict[tuple[int, int], int] = {}
    areas = []
    for t, (a, b, c) in enumerate(triangles):
        for v in (a, b, c):
            at_vertex[v].add(t)
        plane = _plane(points[a], points[b], points[c])
        areas.append(plane[4])
        q = _quadric(plane, plane[4])
        for v in (a, b, c):
            quadrics[v] = [x + y for x, y in zip(quadrics[v], q, strict=True)]
        for u, w in ((a, b), (b, c), (c, a)):
            key = (u, w) if u < w else (w, u)
            sides[key] = sides.get(key, 0) + 1
    # A boundary edge adds the plane through it perpendicular to its triangle.
    for t, (a, b, c) in enumerate(triangles):
        for u, w, o in ((a, b, c), (b, c, a), (c, a, b)):
            if sides[(u, w) if u < w else (w, u)] != 1:
                continue
            pu, pw, po = points[u], points[w], points[o]
            e1 = (po[0] - pu[0], po[1] - pu[1], po[2] - pu[2])
            e2 = (po[0] - pw[0], po[1] - pw[1], po[2] - pw[2])
            out = (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])
            q = _quadric(_plane(pu, pw, (pu[0] + out[0], pu[1] + out[1], pu[2] + out[2])), areas[t] * boundary_weight)
            for v in (u, w):
                quadrics[v] = [x + y for x, y in zip(quadrics[v], q, strict=True)]
    del sides, areas

    def best(u: int, w: int) -> tuple[float, Point]:
        """The cost of collapsing the edge and where the vertex goes: the least of the two ends and their middle."""
        q = [x + y for x, y in zip(quadrics[u], quadrics[w], strict=True)]
        pu, pw = points[u], points[w]
        middle = ((pu[0] + pw[0]) / 2, (pu[1] + pw[1]) / 2, (pu[2] + pw[2]) / 2)
        cost_middle, cost_u, cost_w = _cost(q, middle), _cost(q, pu), _cost(q, pw)
        cost = min(cost_u, cost_w, cost_middle)
        return cost, (middle if cost == cost_middle else pu if cost == cost_u else pw)

    queue: list[tuple[float, int, int]] = []
    seen: set[tuple[int, int]] = set()
    for a, b, c in triangles:
        for u, w in ((a, b), (b, c), (c, a)):
            key = (u, w) if u < w else (w, u)
            if key not in seen:
                seen.add(key)
                queue.append((best(*key)[0], *key))
    heapq.heapify(queue)
    del seen
    gone_vertex = [False] * len(points)
    gone_triangle = [False] * len(triangles)
    while count > target_faces and queue:
        cost, u, w = heapq.heappop(queue)
        if cost > maximum_error:
            break
        now, place = best(u, w)
        if gone_vertex[u] or gone_vertex[w] or now != cost:
            continue                       # stale: one end is gone, or the edge was queued again at another cost
        # A collapse must not flip a triangle, make one nearly flat, or give a vertex a third triangle with the same neighbour.
        refused = False
        neighbours: dict[int, int] = {}
        for end in (w, u):
            for t in at_vertex[end]:
                if gone_triangle[t]:
                    continue
                tri = triangles[t]
                if u in tri and w in tri:
                    continue
                corners = [points[i] for i in tri]
                before = _plane(*corners)
                moved = list(corners)
                for k in range(3):
                    if tri[k] == end:
                        moved[k] = place
                    else:
                        seen_times = neighbours.get(tri[k], 0)
                        refused |= seen_times >= 2
                        neighbours[tri[k]] = seen_times + 1
                after = _plane(*moved)
                refused |= (before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0
                            or after[4] < MIN_AREA_SHARE * before[4])
                if refused:
                    break
            if refused:
                break
        if refused:
            continue
        for t in at_vertex[w]:
            if gone_triangle[t]:
                continue
            tri = triangles[t]
            if u in tri and w in tri:
                gone_triangle[t] = True
                count -= 1
                continue
            tri[tri.index(w)] = u
            at_vertex[u].add(t)
        points[u] = place
        quadrics[u] = [x + y for x, y in zip(quadrics[u], quadrics[w], strict=True)]
        gone_vertex[w] = True
        for t in at_vertex[u]:
            if gone_triangle[t]:
                continue
            a, b, c = triangles[t]
            for end_a, end_b in ((a, b), (b, c), (c, a)):
                if u in (end_a, end_b):
                    key = (end_a, end_b) if end_a < end_b else (end_b, end_a)
                    heapq.heappush(queue, (best(*key)[0], *key))
    renumber: dict[int, int] = {}
    for v, deleted in enumerate(gone_vertex):
        if not deleted:
            renumber[v] = len(renumber)
    out_faces = np.array([[renumber[v] for v in tri] for t, tri in enumerate(triangles) if not gone_triangle[t]], dtype=np.int64).reshape(-1, 3)
    out_xyz = np.array([points[v] for v in renumber], dtype=np.float64).reshape(-1, 3)
    return out_xyz, out_faces
