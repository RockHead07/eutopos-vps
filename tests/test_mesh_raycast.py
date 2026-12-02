"""Uji raycast Embree (butuh trimesh dan embreex di image mesh)."""

import numpy as np
import pytest

pytest.importorskip("trimesh")
pytest.importorskip("embreex")

from server import mesh_geometry, mesh_raycast


def _wall_at_x(x: float = 2.0):
    vertices = np.array(
        [
            [x, -2.0, -2.0],
            [x, 2.0, -2.0],
            [x, 2.0, 2.0],
            [x, -2.0, 2.0],
        ],
        dtype=np.float64,
    )
    faces = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int64)
    return vertices, faces


def test_first_hit_matches_plane_distance():
    vertices, faces = _wall_at_x(2.0)
    cast = mesh_raycast.first_hit(vertices, faces)

    eye = np.array([0.0, 0.0, 0.0], dtype=np.float64)
    dirs = np.array([[1.0, 0.0, 0.0], [-1.0, 0.0, 0.0]], dtype=np.float64)
    hits = cast(eye, dirs)

    assert hits.dtype == np.float64
    assert abs(hits[0] - 2.0) < 1e-9
    assert np.isinf(hits[1])


def test_visible_counts_occluded_by_wall():
    vertices, faces = _wall_at_x(2.0)
    cast = mesh_raycast.first_hit(vertices, faces)

    rot = np.array(
        [
            [0.0, -1.0, 0.0],
            [0.0, 0.0, -1.0],
            [1.0, 0.0, 0.0],
        ],
        dtype=float,
    )
    k = np.array(
        [
            [500.0, 0.0, 320.0],
            [0.0, 500.0, 240.0],
            [0.0, 0.0, 1.0],
        ],
        dtype=float,
    )
    camera = {"eye": np.array([0.0, 0.0, 0.0]), "R": rot, "K": k, "width": 640, "height": 480}
    targets = np.array(
        [
            [1.5, 0.0, 0.0],  # di depan dinding
            [3.0, 0.0, 0.0],  # terhalang dinding
        ]
    )

    counts = mesh_geometry.visible_counts(
        [camera], targets, cast, near=0.5, far=6.0, tol=0.05, need=3
    )
    assert counts.dtype == np.uint16
    assert counts.tolist() == [1, 0]


def test_save_ply_then_load_mesh_round_trip(tmp_path):
    vertices, faces = _wall_at_x(2.0)
    ply_path = tmp_path / "wall.ply"
    mesh_raycast.save_ply(ply_path, vertices, faces)
    assert ply_path.is_file() and ply_path.stat().st_size > 0
    loaded_v, loaded_f = mesh_raycast.load_mesh(ply_path)
    assert loaded_v.dtype == np.float64
    assert loaded_f.dtype == np.int64
    np.testing.assert_allclose(loaded_v, vertices, atol=1e-6)
    np.testing.assert_array_equal(loaded_f, faces)
