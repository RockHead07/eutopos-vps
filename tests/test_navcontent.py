"""Konten navigasi NavMesh per area (spesifikasi eutopos-mobile 2026-10-21 bagian 5 dan 7)."""

import copy
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server import navcontent

GOOD = {
    "schema": 1,
    "frame": "building",
    "units": "m",
    "agent": {"radius_m": 0.25, "height_m": 1.8, "step_height_m": 0.2, "max_slope_deg": 10},
    "floor": {
        "vertices": [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]],
        "triangles": [[0, 1, 2], [0, 2, 3]],
    },
    "targets": [
        {"id": "T01", "name": "Pintu Lab", "x": 3.2, "y": 1.1, "z": 0.0},
        {"id": "T02", "name": "Uji P02", "at_point": "P02"},
    ],
    "reference_points": [{"id": "P01", "x": 1.0, "y": 0.5}, {"id": "P02", "x": 3.0, "y": 2.5}],
}


def broken(path, value):
    c = copy.deepcopy(GOOD)
    obj = c
    for key in path[:-1]:
        obj = obj[key]
    obj[path[-1]] = value
    return c


def test_valid_content_is_returned_unchanged():
    assert navcontent.validate(copy.deepcopy(GOOD)) == GOOD


@pytest.mark.parametrize(
    ("content", "words"),
    [
        (broken(["schema"], 2), "schema"),
        (broken(["frame"], "model"), "frame"),
        (broken(["units"], "cm"), "units"),
        (broken(["agent", "radius_m"], 0), "radius_m"),
        (broken(["agent", "height_m"], "1.8"), "height_m"),
        (broken(["floor", "triangles"], []), "triangles"),
        (broken(["floor", "vertices", 1], [4, 0]), "vertices"),
        (broken(["floor", "vertices", 1], [4, 0, True]), "vertices"),
        (broken(["floor", "triangles", 0], [0, 1, 9]), "indeks"),
        (broken(["floor", "triangles", 0], [0, 0, 1]), "sama"),
        (broken(["targets", 1, "id"], "T01"), "ganda"),
        (broken(["targets", 0, "id"], ""), "id"),
        (broken(["targets", 0, "name"], ""), "name"),
        (broken(["targets", 1, "x"], 1.0), "salah satu"),
        (broken(["targets", 1, "at_point"], "P09"), "P09"),
        (broken(["reference_points", 1, "id"], "P01"), "ganda"),
        (broken(["reference_points", 0, "x"], None), "bukan angka"),
        ("bukan objek", "objek"),
    ],
)
def test_invalid_content_is_rejected_with_the_reason(content, words):
    with pytest.raises(ValueError, match=words):
        navcontent.validate(content)


def test_target_without_position_or_point_is_rejected():
    c = copy.deepcopy(GOOD)
    del c["targets"][1]["at_point"]
    with pytest.raises(ValueError, match="salah satu"):
        navcontent.validate(c)


def test_free_target_needs_all_three_coordinates():
    c = copy.deepcopy(GOOD)
    del c["targets"][0]["z"]
    with pytest.raises(ValueError, match="T01"):
        navcontent.validate(c)


@pytest.mark.parametrize("area", ["../etc", "a/b", "..", "", "."])
def test_content_path_refuses_area_ids_that_leave_the_maps_folder(area):
    with pytest.raises(ValueError):
        navcontent.content_path(Path("/maps"), area)


def test_content_path_is_per_area(tmp_path):
    assert navcontent.content_path(tmp_path, "floor10") == tmp_path / "floor10" / "navcontent.json"


def client_for(tmp_path, monkeypatch, area="floor10", version=3):
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path))
    app = FastAPI()
    app.include_router(navcontent.router)
    app.state.area_id, app.state.map_version = area, version
    return TestClient(app)


def write_content(tmp_path, area, data):
    (tmp_path / area).mkdir(parents=True, exist_ok=True)
    (tmp_path / area / "navcontent.json").write_text(json.dumps(data), encoding="utf-8")


def test_navcontent_serves_the_active_area(tmp_path, monkeypatch):
    write_content(tmp_path, "floor10", GOOD)
    r = client_for(tmp_path, monkeypatch).get("/navcontent")
    assert r.status_code == 200
    assert r.json() == {"area_id": "floor10", "map_version": 3, "content": GOOD}


def test_navcontent_missing_file_is_404(tmp_path, monkeypatch):
    r = client_for(tmp_path, monkeypatch).get("/navcontent")
    assert r.status_code == 404 and "floor10" in r.json()["detail"]


def test_navcontent_without_active_map_is_503(tmp_path, monkeypatch):
    r = client_for(tmp_path, monkeypatch, area=None, version=None).get("/navcontent")
    assert r.status_code == 503


def test_navcontent_broken_file_is_500_with_reason(tmp_path, monkeypatch):
    write_content(tmp_path, "floor10", broken(["targets", 1, "at_point"], "P09"))
    r = client_for(tmp_path, monkeypatch).get("/navcontent")
    assert r.status_code == 500 and "P09" in r.json()["detail"]


def write_points(tmp_path, body):
    csv = tmp_path / "rp.csv"
    csv.write_text("point,x_m,y_m\n" + body, encoding="utf-8")
    return csv


def test_reference_points_come_from_the_csv(tmp_path):
    csv = write_points(tmp_path, "P01,1.0,0.5\nP02,3.5,2.5\n")
    out = navcontent.with_reference_points(copy.deepcopy(GOOD), csv)
    assert out["reference_points"] == [
        {"id": "P01", "x": 1.0, "y": 0.5},
        {"id": "P02", "x": 3.5, "y": 2.5},
    ]
    assert out["targets"] == GOOD["targets"]


def test_with_reference_points_does_not_change_its_input(tmp_path):
    c = copy.deepcopy(GOOD)
    navcontent.with_reference_points(c, write_points(tmp_path, "P01,9,9\nP02,9,8\n"))
    assert c == GOOD


def test_csv_without_a_bound_point_is_rejected(tmp_path):
    with pytest.raises(ValueError, match="P02"):
        navcontent.with_reference_points(copy.deepcopy(GOOD), write_points(tmp_path, "P01,1,1\n"))


def test_csv_comma_decimal_names_the_line(tmp_path):
    csv = write_points(tmp_path, "P01,1,5,0.5\nP02,3,2.5\n")
    with pytest.raises(ValueError, match="baris 2"):
        navcontent.with_reference_points(copy.deepcopy(GOOD), csv)


def test_navcontent_not_json_is_500(tmp_path, monkeypatch):
    (tmp_path / "floor10").mkdir()
    (tmp_path / "floor10" / "navcontent.json").write_text("{bukan json", encoding="utf-8")
    assert client_for(tmp_path, monkeypatch).get("/navcontent").status_code == 500
