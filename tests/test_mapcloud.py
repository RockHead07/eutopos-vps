"""Awan titik peta dalam kerangka gedung untuk editor Unity (spesifikasi 2026-10-21 bagian 7a)."""

import math
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server import mapcloud

# 90 derajat di sumbu z, skala 2, geser +1 di x
SIM = {
    "scale": 2.0,
    "rotation_xyzw": [0, 0, math.sqrt(0.5), math.sqrt(0.5)],
    "translation": [1, 0, 0],
}


def test_to_building_scales_rotates_then_translates():
    out = mapcloud.to_building(np.array([[1.0, 0, 0], [0, 0, 1.0]]), SIM)
    np.testing.assert_allclose(out, [[1.0, 2.0, 0.0], [1.0, 0.0, 2.0]], atol=1e-9)


def test_to_building_matches_pycolmap_sim3d():
    pycolmap = pytest.importorskip("pycolmap")
    q = np.array([0.1, -0.7, 0.2, 0.68])
    q /= np.linalg.norm(q)
    m = {"scale": 0.43, "rotation_xyzw": q.tolist(), "translation": [3.1, -0.9, 1.34]}
    p = np.array([[0.5, -1.2, 2.0], [3.0, 0.1, -0.4]])
    sim = pycolmap.Sim3d(m["scale"], pycolmap.Rotation3d(q), np.array(m["translation"]))
    np.testing.assert_allclose(mapcloud.to_building(p, m), sim * p, atol=1e-6)


class FakeImage:
    def __init__(self, center):
        self.center = np.array(center, dtype=float)

    def projection_center(self):
        return self.center


def client_with(localizer, area="floor10", version=3):
    app = FastAPI()
    app.include_router(mapcloud.router)
    app.state.localizer, app.state.area_id, app.state.map_version = localizer, area, version
    return TestClient(app)


def fake_localizer(align):
    model = SimpleNamespace(
        points3D={1: SimpleNamespace(xyz=np.array([1.0, 0, 0]), color=np.array([255, 0, 10]))},
        images={1: FakeImage([0, 0, 0])},
    )
    return SimpleNamespace(model=model, align=align)


def test_mapcloud_without_active_map_is_503():
    assert client_with(None, area=None, version=None).get("/mapcloud").status_code == 503


def test_mapcloud_before_alignment_is_409():
    r = client_with(fake_localizer(None)).get("/mapcloud")
    assert r.status_code == 409 and "aligned" in r.json()["detail"]


def test_mapcloud_returns_points_colors_and_cameras():
    r = client_with(fake_localizer({"meter_from_model": SIM})).get("/mapcloud")
    assert r.status_code == 200
    assert r.json() == {
        "area_id": "floor10",
        "map_version": 3,
        "frame": "building",
        "units": "m",
        "points": [[1.0, 2.0, 0.0, 255, 0, 10]],
        "cameras": [[1.0, 0.0, 0.0]],
    }
