import numpy as np
from skimage.measure import marching_cubes

from organella.geometry import quadric
from organella.geometry.fit import topology_defects
from organella.geometry.levels import area, pieces


def sphere(size=40, radius=0.6):
    grid = np.mgrid[-1:1:size * 1j, -1:1:size * 1j, -1:1:size * 1j]
    vertices, faces, _, _ = marching_cubes(np.sqrt((grid ** 2).sum(axis=0)) - radius, level=0.0)
    return (vertices * 0.05).astype(np.float64), faces.astype(np.int64)


def enclosed(vertices, faces):
    a, b, c = (vertices[faces[:, i]] for i in range(3))
    return abs(np.einsum("ij,ij->i", a, np.cross(b, c)).sum()) / 6.0


def test_a_sphere_is_simplified_to_the_target_and_stays_a_closed_surface():
    xyz, faces = sphere()
    smaller, kept = quadric.simplify(xyz, faces, len(faces) // 4)
    assert len(faces) // 4 - 2 <= len(kept) <= len(faces) // 4                           # each collapse takes two triangles
    assert topology_defects(kept) == 0 and pieces(smaller, kept) == 1
    np.testing.assert_allclose(area(smaller, kept), area(xyz, faces), rtol=0.1)
    np.testing.assert_allclose(enclosed(smaller, kept), enclosed(xyz, faces), rtol=0.1)


def test_a_second_piece_does_not_stop_the_first_from_being_simplified():
    xyz, faces = sphere()
    far = np.array([[5.0, 5.0, 5.0], [5.1, 5.0, 5.0], [5.0, 5.1, 5.0]])
    both_xyz, both_faces = np.vstack([xyz, far]), np.vstack([faces, [len(xyz), len(xyz) + 1, len(xyz) + 2]])
    smaller, kept = quadric.simplify(both_xyz, both_faces, len(faces) // 2)
    assert len(kept) <= len(faces) // 2 + 1 and topology_defects(kept) == 0


def test_the_border_of_an_open_sheet_keeps_its_place():
    side = 21
    grid = np.stack(np.meshgrid(np.arange(side), np.arange(side), indexing="ij"), axis=-1).reshape(-1, 2).astype(np.float64)
    xyz = np.column_stack([grid, np.zeros(len(grid))])
    index = np.arange(side * side).reshape(side, side)
    a, b, c, d = index[:-1, :-1].ravel(), index[1:, :-1].ravel(), index[:-1, 1:].ravel(), index[1:, 1:].ravel()
    faces = np.concatenate([np.stack([a, b, c], 1), np.stack([b, d, c], 1)])
    smaller, kept = quadric.simplify(xyz, faces, 20)
    assert len(kept) <= 24 and np.allclose(smaller.min(axis=0), 0) and np.allclose(smaller.max(axis=0)[:2], side - 1)    # still the whole square


def test_nothing_is_collapsed_above_the_error_that_is_allowed_and_the_result_is_repeatable():
    xyz, faces = sphere()
    _, untouched = quadric.simplify(xyz, faces, 4, maximum_error=0.0)
    assert len(untouched) > 0.9 * len(faces)                                          # a sphere has no collapse that costs nothing
    first = quadric.simplify(xyz, faces, len(faces) // 3)
    again = quadric.simplify(xyz, faces, len(faces) // 3)
    assert all(np.array_equal(x, y) for x, y in zip(first, again, strict=True))


def test_a_mesh_at_or_under_the_target_is_returned_as_it_is():
    xyz, faces = sphere(12)
    smaller, kept = quadric.simplify(xyz, faces, len(faces))
    assert np.array_equal(smaller, xyz) and np.array_equal(kept, faces)
