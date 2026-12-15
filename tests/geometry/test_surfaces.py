import numpy as np
import pytest

from organella.geometry.shapes import ellipsoid_of
from organella.geometry import surfaces
from organella.geometry.fit import ellipsoid_fits, topology_defects
from organella.geometry.surfaces import choose_surface, generate_mesh_levels, generate_outline, instance_sigma, sigma_for_shape
from test_payloads import decode
from concurrent.futures import ThreadPoolExecutor


def generate_mesh(binary, origin, voxel, **options):
    """The finest mesh payload alone."""
    return generate_mesh_levels(binary, origin, voxel, **options)[0]


def enclosed_volume(vertices, faces):
    a, b, c = (vertices[faces[:, i]] for i in range(3))
    return abs(np.einsum("ij,ij->i", a, np.cross(b, c)).sum()) / 6.0


def test_sphere_mesh_has_its_volume():
    z, y, x = np.indices((30, 30, 30))
    binary = (z - 15) ** 2 + (y - 15) ** 2 + (x - 15) ** 2 <= 10 ** 2
    voxel = (0.1, 0.1, 0.1)
    payload = generate_mesh(binary, (0, 0, 0), voxel)
    vertices, indices, _ = decode(payload)
    faces = indices.reshape(-1, 3).astype(np.int64)
    expected = binary.sum() * 0.1 ** 3
    assert enclosed_volume(vertices, faces) == pytest.approx(expected, rel=0.08)


def test_mesh_sits_at_the_instance():
    binary = np.zeros((20, 20, 20), bool)
    binary[5:15, 5:15, 5:15] = True
    vertices, _, _ = decode(generate_mesh(binary, (100, 200, 300), (0.1, 0.2, 0.3), smooth_sigma=0))
    low, high = vertices.min(axis=0), vertices.max(axis=0)       # x, y, z in µm
    assert low[0] == pytest.approx((300 + 5) * 0.3, abs=0.4) and high[2] == pytest.approx((100 + 15) * 0.1, abs=0.2)


def test_speck_has_no_mesh_square_has_outline():
    assert generate_mesh(np.ones((2, 2, 1), bool), (0, 0, 0), (0.1,) * 3) == b""
    square = np.zeros((20, 20), bool)
    square[5:15, 5:15] = True
    vertices, indices, _ = decode(generate_outline(square, (0, 0), (0.1, 0.1)), per_index=2)
    pairs = indices.reshape(-1, 2)
    assert len(vertices) == len(pairs) and sorted(pairs[:, 1].tolist()) == list(range(len(pairs)))   # one closed ring
    assert np.allclose(vertices[:, 2], 0, atol=1e-3) and vertices[:, 0].min() == pytest.approx(0.45, abs=0.06)


@pytest.mark.parametrize("sphericity,aspect,branches,skeleton,volume,expected", [
    (0.9, 1.2, 1, True, 0.1, "ellipsoid"), (0.9, 1.2, None, False, 0.1, "ellipsoid"),
    (0.5, 6.0, 1, True, 0.1, "tube"), (0.5, 6.0, 1, False, 0.1, "mesh"), (0.5, 6.0, 0, True, 0.1, "mesh"),
    (0.9, 3.5, 1, True, 0.1, "tube"), (0.9, 3.5, 1, False, 0.1, "mesh"), (0.4, 1.5, 3, True, 0.1, "mesh"),
    (float("nan"), 1.2, 1, True, 0.1, "mesh"), (0.9, 0.0, 1, True, 0.1, "mesh"),
    (0.9, 1.2, None, False, 200.0, "mesh"), (0.9, 1.2, None, False, None, "mesh"),
])
def test_the_surface_kind_follows_the_measured_shape(sphericity, aspect, branches, skeleton, volume, expected):
    assert choose_surface(sphericity, aspect, branches, skeleton, volume) == expected


def test_smoothing_scales_with_roundness():
    assert sigma_for_shape(1.0, 0.6) > sigma_for_shape(0.2, 0.1)
    assert sigma_for_shape(float("nan"), 0.5) == pytest.approx(0.9)
    assert instance_sigma(0, 1.0, 0.6) == 0.0 and instance_sigma((0.7, 0, 0.7), 1.0, 0.6)[1] == 0.0


def test_threaded_meshes_equal_serial_meshes():
    """Mesh decimation shares state between threads: without a lock around it some meshes came back wrong."""

    rng = np.random.default_rng(11)
    masks = []
    for _ in range(64):
        n = int(rng.choice([30, 44, 60]))
        z, y, x = np.indices((n, n, n))
        radius, stretch = float(rng.uniform(0.25, 0.42) * n), float(rng.choice([1.0, 1.6]))
        masks.append((((z - n / 2) / stretch) ** 2 + (y - n / 2) ** 2 + (x - n / 2) ** 2 <= radius ** 2) | (rng.random((n, n, n)) > 0.999))
    job = lambda mask: generate_mesh(mask, (0, 0, 0), (0.03, 0.032, 0.032))
    alone = [job(m) for m in masks]
    for _ in range(3):
        with ThreadPoolExecutor(8) as pool:
            assert list(pool.map(job, masks)) == alone


def _own_ellipsoid(mask: np.ndarray, voxel=(0.1, 0.1, 0.1)) -> bytes:
    """The ellipsoid of a mask's own moments, as the measurement writes it."""
    points = np.argwhere(mask).astype(float)
    return ellipsoid_of(np.cov(points.T, bias=True), points.mean(axis=0), np.array(voxel), len(points))


def test_ellipsoid_fit_good_and_bad():
    z, y, x = np.indices((40, 40, 40))
    blob = ((z - 20) / 12.0) ** 2 + ((y - 20) / 8.0) ** 2 + ((x - 20) / 6.0) ** 2 <= 1
    cube = np.zeros((40, 40, 40), bool)
    cube[8:32, 8:32, 8:32] = True
    assert ellipsoid_fits(blob, (0, 0, 0), (0.1,) * 3, _own_ellipsoid(blob))
    assert not ellipsoid_fits(cube, (0, 0, 0), (0.1,) * 3, _own_ellipsoid(cube))
    assert not ellipsoid_fits(blob, (0, 0, 0), (0.1,) * 3, b"")


def test_fit_ignores_box_position():
    """The part of the ellipsoid outside the instance's box counts too: a box cut tight around the voxels gives the same answer."""
    z, y, x = np.indices((40, 40, 40))
    blob = ((z - 20) / 10.0) ** 2 + ((y - 20) / 7.0) ** 2 + ((x - 20) / 5.0) ** 2 <= 1
    payload = _own_ellipsoid(blob)
    assert ellipsoid_fits(blob, (0, 0, 0), (0.1,) * 3, payload)
    assert ellipsoid_fits(blob[9:32, 12:29, 14:27], (9, 12, 14), (0.1,) * 3, payload)


def test_smoothed_small_mesh_keeps_its_volume():
    """Heavy smoothing pulls a small blob's level-0 surface far inwards; the surface is taken where the voxel count is kept."""
    z, y, x = np.indices((14, 14, 14))
    binary = (z - 7) ** 2 + (y - 7) ** 2 + (x - 7) ** 2 <= 2.6 ** 2
    vertices, indices, _ = decode(generate_mesh(binary, (0, 0, 0), (0.1,) * 3, smooth_sigma=1.4, target_reduction=0))
    assert enclosed_volume(vertices, indices.reshape(-1, 3).astype(np.int64)) == pytest.approx(binary.sum() * 0.1 ** 3, rel=0.2)


def test_a_small_smoothing_option_never_smooths_more_than_it_says():
    from organella.geometry.surfaces import instance_sigma
    for option in (0.05, 0.1, 0.5, 2.0):
        for sphericity, fill in ((1.0, 0.6), (0.2, 0.05), (float("nan"), float("nan"))):
            assert 0 < instance_sigma(option, sphericity, fill) <= 2 * option + 1e-12
    assert instance_sigma(0, 1.0, 0.6) == 0.0


@pytest.mark.parametrize("volume,unit,in_um3", [(0.1, "um", 0.1), (1e8, "nm", 0.1), (1e-10, "mm", 0.1), (5.0, "furlong", 5.0), (None, "nm", None)])
def test_a_volume_is_read_in_um3_whatever_unit_the_run_is_in(volume, unit, in_um3):
    from organella.geometry.rows import volume_in_um3
    assert volume_in_um3(volume, unit) == pytest.approx(in_um3) if in_um3 is not None else volume_in_um3(volume, unit) is None


def test_topology_defects_count_an_edge_of_three_triangles_and_a_flipped_neighbour():
    tetrahedron = np.array([[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]])
    assert topology_defects(tetrahedron) == 0
    assert topology_defects(tetrahedron[:3]) == 0                                   # an open edge is a cut, not a defect
    flipped = tetrahedron.copy()
    flipped[0] = flipped[0][::-1]
    assert topology_defects(flipped) == 3                                            # the three edges it shares with its neighbours
    fin = np.vstack([tetrahedron, [[0, 1, 4]]])
    assert topology_defects(fin) >= 1                                                # a third triangle on the edge 0-1


def test_the_finest_mesh_of_a_tangled_network_is_still_a_surface():
    from scipy import ndimage
    network = ndimage.gaussian_filter(np.random.default_rng(1).normal(size=(64, 64, 64)), 2) > 0.15
    payload, _ = generate_mesh_levels(network, (0, 0, 0), (0.016,) * 3, min_vertices=10 ** 9)
    vertices, indices, _ = decode(payload)
    assert topology_defects(indices.reshape(-1, 3).astype(np.int64)) == 0            # simplified by 0.8 it had edges of three triangles


def test_a_simplification_that_breaks_the_surface_is_halved_until_it_does_not(monkeypatch):
    xyz = np.zeros((4, 3), dtype=np.float32)
    faces = np.array([[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]])
    asked = []
    def decimated(xyz, faces, reduction, **options):
        asked.append(reduction)
        return xyz, (np.array([[0, 1, 2], [0, 1, 3], [0, 1, 4]]) if reduction > 0.3 else faces)      # three triangles on one edge, until 0.3
    monkeypatch.setattr(surfaces, "decimated", decimated)
    surfaces._decimated_as_a_surface(xyz, faces, 0.8)
    assert asked == [0.8, 0.4, 0.2]
