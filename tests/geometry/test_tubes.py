import numpy as np
import pytest
from scipy import ndimage

from organella.geometry.fit import filled_fits, mesh_fits, tube_fits, tube_voxels
from organella.geometry.tubes import finished_tube, round_ends, section_radii, smoothed_line

VOXEL = (0.1, 0.08, 0.08)


def fitted_tube(binary, origin, voxel, vertices, edges, inscribed):
    """The tube drawn for a rod: its centre line smoothed, its radii the sections' areas, its ends rounded."""
    points, edges, widths = smoothed_line(vertices, edges, inscribed)
    return finished_tube(points, edges, section_radii(binary, origin, voxel, points, edges, widths))


def flat_rod(shape=(30, 40, 90), centre=(15, 20), semi=(3.0, 8.0), x=(18, 72)):
    """A straight rod along x with round ends, whose cross-section is an ellipse (semi-axes in voxels of z and y): with the
    defaults, twice as wide in y as in z in µm. ``x`` is where the straight part starts and ends."""
    z, y, xx = np.indices(shape)
    beyond = np.maximum(np.maximum(x[0] - xx, xx - x[1]), 0) * VOXEL[2] / (semi[1] * VOXEL[1])
    return ((z - centre[0]) / semi[0]) ** 2 + ((y - centre[1]) / semi[1]) ** 2 + beyond ** 2 <= 1


def centre_line(binary, voxel=VOXEL):
    """Nodes every voxel along the rod's axis from tip to tip, in µm (z, y, x), with the distance to the nearest edge as
    inscribed radius: what a skeleton gives."""
    zs, ys, xs = np.nonzero(binary)
    xline = np.arange(xs.min(), xs.max() + 1)
    vertices = np.column_stack([np.full(len(xline), zs.mean()), np.full(len(xline), ys.mean()), xline]) * voxel
    edges = np.column_stack([np.arange(len(xline) - 1), np.arange(1, len(xline))])
    depth = ndimage.distance_transform_edt(binary, sampling=voxel)
    inscribed = depth[tuple(np.rint(vertices / voxel).astype(int).T)]
    return vertices, edges, inscribed


def test_section_radius_is_the_area_of_the_section():
    rod = flat_rod()
    vertices, edges, inscribed = centre_line(rod)
    radii = section_radii(rod, (0, 0, 0), VOXEL, vertices, edges, inscribed)
    area = np.pi * 3.0 * 0.1 * 8.0 * 0.08                      # the ellipse, in µm²
    assert np.median(radii) == pytest.approx(np.sqrt(area / np.pi), rel=0.1)
    assert np.median(radii) > 1.15 * np.median(inscribed)       # the inscribed radius is the narrow width


def test_a_slightly_flat_rod_fits_its_section_tube_not_its_inscribed_one():
    rod = flat_rod(semi=(4.0, 7.0))                             # 0.4 by 0.56 µm
    vertices, edges, inscribed = centre_line(rod)
    assert not tube_fits(rod, (0, 0, 0), VOXEL, vertices, edges, inscribed)
    assert tube_fits(rod, (0, 0, 0), VOXEL, *fitted_tube(rod, (0, 0, 0), VOXEL, vertices, edges, inscribed))


def test_a_rod_twice_as_wide_as_deep_is_no_tube():
    rod = flat_rod()                                            # 0.3 by 0.64 µm: no round section is within a voxel and a half
    vertices, edges, inscribed = centre_line(rod)
    assert not tube_fits(rod, (0, 0, 0), VOXEL, *fitted_tube(rod, (0, 0, 0), VOXEL, vertices, edges, inscribed))


def test_ends_are_pulled_back_by_their_radius():
    vertices = np.column_stack([np.zeros(11), np.zeros(11), np.arange(11.0)])
    edges = np.column_stack([np.arange(10), np.arange(1, 11)])
    radii = np.full(11, 2.0)
    kept, kept_edges, kept_radii = round_ends(vertices, edges, radii)
    assert kept[:, 2].min() == 2.0 and kept[:, 2].max() == 8.0          # the balls at 2 and 8 reach 0 and 10
    assert len(kept_edges) == len(kept) - 1
    short = round_ends(vertices[:3], edges[:2], radii[:3])               # shorter than its radius: left as it is
    assert len(short[0]) == 3


def test_a_tube_too_thin_or_too_fat_does_not_fit():
    rod = flat_rod(semi=(5.0, 5.0))
    vertices, edges, _ = centre_line(rod)
    right = np.full(len(vertices), 5.0 * 0.09)
    for scale, fits in ((1.0, True), (0.6, False), (1.5, False)):
        drawn = tube_voxels(rod.shape, (0, 0, 0), VOXEL, *round_ends(vertices, edges, right * scale))
        assert filled_fits(drawn, rod) is fits


def test_mesh_fit_tells_a_good_mesh_from_a_shrunken_one():
    z, y, x = np.indices((30, 30, 30))
    ball = (z - 15) ** 2 + (y - 15) ** 2 + (x - 15) ** 2 <= 9 ** 2
    from skimage.measure import marching_cubes
    vertices, faces, _, _ = marching_cubes(ball.astype(float), level=0.5)
    vertices = vertices[:, ::-1] * 0.1
    assert mesh_fits(ball, (0, 0, 0), (0.1,) * 3, vertices, faces)
    centre = vertices.mean(axis=0)
    assert not mesh_fits(ball, (0, 0, 0), (0.1,) * 3, centre + 0.7 * (vertices - centre), faces)
