"""Kerangka gedung dan peta 2D untuk halaman area (spesifikasi 2026-10-21 bagian 5c, 5g)."""

import io
import math

import numpy as np
import pytest
from PIL import Image

from server import floorplan

# 90 derajat di sumbu z, skala 2, geser +1 di x
SIM = {
    "scale": 2.0,
    "rotation_xyzw": [0, 0, math.sqrt(0.5), math.sqrt(0.5)],
    "translation": [1, 0, 0],
}


def test_to_building_scales_rotates_then_translates():
    out = floorplan.to_building(np.array([[1.0, 0, 0], [0, 0, 1.0]]), SIM)
    np.testing.assert_allclose(out, [[1.0, 2.0, 0.0], [1.0, 0.0, 2.0]], atol=1e-9)


def test_to_building_matches_pycolmap_sim3d():
    pycolmap = pytest.importorskip("pycolmap")
    q = np.array([0.1, -0.7, 0.2, 0.68])
    q /= np.linalg.norm(q)
    m = {"scale": 0.43, "rotation_xyzw": q.tolist(), "translation": [3.1, -0.9, 1.34]}
    p = np.array([[0.5, -1.2, 2.0], [3.0, 0.1, -0.4]])
    sim = pycolmap.Sim3d(m["scale"], pycolmap.Rotation3d(q), np.array(m["translation"]))
    np.testing.assert_allclose(floorplan.to_building(p, m), sim * p, atol=1e-6)


def test_floorplan_marks_occupied_cells_and_keeps_the_pixel_rule():
    points = np.array([[1.0, 2.0, 1.0]] * 50 + [[4.0, 4.0, 1.0]])
    png, meta = floorplan.render_floorplan(points, np.array([[0.0, 0.0, 1.3]]))
    img = Image.open(io.BytesIO(png)).convert("L")
    assert img.size == (meta["width"], meta["height"])
    px = int((1.0 - meta["origin_x"]) / meta["res_m"])
    py = meta["height"] - 1 - int((2.0 - meta["origin_y"]) / meta["res_m"])
    assert img.getpixel((px, py)) < 128


def test_floor_points_are_ignored():
    points = np.array([[1.0, 2.0, 0.05]] * 50 + [[4.0, 4.0, 1.0]])
    png, meta = floorplan.render_floorplan(points, np.array([[0.0, 0.0, 1.3]]))
    img = Image.open(io.BytesIO(png)).convert("L")
    px = int((1.0 - meta["origin_x"]) / meta["res_m"])
    py = meta["height"] - 1 - int((2.0 - meta["origin_y"]) / meta["res_m"])
    assert img.getpixel((px, py)) == 255


def test_to_model_inverts_to_building():
    rng = np.random.default_rng(7)
    q = np.array([0.23, -0.51, 0.37, 0.74])
    q /= np.linalg.norm(q)
    m = {"scale": 0.43, "rotation_xyzw": q.tolist(), "translation": [3.1, -0.9, 1.34]}
    pts_model = rng.uniform(-10.0, 10.0, size=(25, 3))

    pts_g = floorplan.to_building(pts_model, m)
    back = floorplan.to_model(pts_g, m)
    np.testing.assert_allclose(back, pts_model, atol=1e-9)

    rot = floorplan.rotation_matrix(m)
    np.testing.assert_allclose(rot @ rot.T, np.eye(3), atol=1e-9)
    np.testing.assert_allclose(np.linalg.det(rot), 1.0, atol=1e-9)
