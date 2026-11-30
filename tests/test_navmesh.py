"""Uji modul murni server/navmesh.py dan ekstraksi area_api.plan_bounds."""

import hashlib
import json
import struct
import threading
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine

from server import area_api, navmesh, uploads, walkable
from server.db import Area, MapVersion
from tests.conftest import make_building
from tests.test_area_api import camera_path, fake_localizer


def _make_glb(gltf: dict, *, magic: bytes = b"glTF", version: int = 2, chunk_type: bytes = b"JSON"):
    """Bentuk berkas GLB sintetis di memori dengan chunk JSON berpadding spasi ke kelipatan 4."""
    raw_json = json.dumps(gltf).encode("utf-8")
    pad = (-len(raw_json)) % 4
    chunk_data = raw_json + b" " * pad
    total_len = 12 + 8 + len(chunk_data)
    header = struct.pack("<4sII", magic, version, total_len)
    chunk_hdr = struct.pack("<I4s", len(chunk_data), chunk_type)
    return header + chunk_hdr + chunk_data


def _triangle_gltf(
    pos_min: list[float] | None = None,
    pos_max: list[float] | None = None,
    nodes: list[dict] | None = None,
) -> dict:
    accessor: dict = {"componentType": 5126, "count": 3, "type": "VEC3"}
    if pos_min is not None:
        accessor["min"] = pos_min
    if pos_max is not None:
        accessor["max"] = pos_max
    gltf: dict = {
        "asset": {"version": "2.0"},
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [accessor],
    }
    if nodes is not None:
        gltf["nodes"] = nodes
    return gltf


def test_validate_bake_accepts_matching_grid():
    exp = navmesh.expected_grid((0.0, 0.0, 4.0, 2.0))
    payload = walkable.encode(exp)
    payload["origin"] = [exp.origin[0] + 5e-7, exp.origin[1] - 5e-7]
    g = navmesh.validate_bake(payload, exp)
    assert (g.width, g.height, g.cell_m) == (exp.width, exp.height, exp.cell_m)
    assert g.origin == exp.origin
    assert g.cell_m == exp.cell_m


@pytest.mark.parametrize(
    "key,value",
    [
        ("frame", "model"),
        ("units", "cm"),
        ("cell_m", 0.2),
        ("width", 1),
        ("height", 1),
        ("origin", [9.0, 9.0]),
        ("bits", "AA=="),
        ("bits", "!!!not-base64!!!"),
    ],
)
def test_validate_bake_rejects(key, value):
    exp = navmesh.expected_grid((0.0, 0.0, 4.0, 2.0))
    payload = walkable.encode(exp)
    payload[key] = value
    with pytest.raises(ValueError):
        navmesh.validate_bake(payload, exp)


def test_validate_bake_missing_key():
    exp = navmesh.expected_grid((0.0, 0.0, 4.0, 2.0))
    payload = walkable.encode(exp)
    del payload["bits"]
    with pytest.raises(ValueError, match="missing bits"):
        navmesh.validate_bake(payload, exp)


def test_validate_bake_accepts_web_encoded_grid():
    # pasangan tes "encodeBits matches server encode" di Task 6
    exp = walkable.Grid((0.0, 0.0), 0.1, 5, 3, np.zeros((3, 5), dtype=bool))
    g = navmesh.validate_bake(
        {
            "frame": "building",
            "units": "m",
            "cell_m": 0.1,
            "origin": [0.0, 0.0],
            "width": 5,
            "height": 3,
            "bits": "zQ4=",
        },
        exp,
    )
    assert g.cells.astype(int).tolist() == [[1, 0, 1, 1, 0], [0, 1, 1, 0, 1], [1, 1, 0, 0, 0]]


def test_islands_sorted_by_area():
    # Baris teks pertama = y tertinggi: pulau 6 sel di kiri (col 0..2, row 1..2),
    # pulau 2 sel di kanan bawah (col 4..5, row 0).
    g = walkable.grid_from_rows(
        [
            "...###",
            "...###",
            "####..",
        ],
        cell_m=0.5,
        origin=(1.0, 2.0),
    )
    res = navmesh.islands(g)
    assert [item["cells"] for item in res] == [6, 2]
    assert res[0]["area_m2"] == 1.5
    assert res[0]["center"] == [1.75, 3.0]
    assert res[1]["area_m2"] == 0.5
    assert res[1]["center"] == [3.5, 2.25]


def test_islands_matches_reference_on_noisy_grid():
    cells = np.random.default_rng(0).random((289, 364)) > 0.55
    g = walkable.Grid((-35.4, -11.0), 0.1, 364, 289, cells)

    labels = walkable.components(g)
    ref: list[dict] = []
    cell_area = g.cell_m * g.cell_m
    for label in range(1, int(labels.max()) + 1):
        rows, cols = np.nonzero(labels == label)
        count = int(rows.size)
        cx = round(float(g.origin[0] + (cols.mean() + 0.5) * g.cell_m), 3)
        cy = round(float(g.origin[1] + (rows.mean() + 0.5) * g.cell_m), 3)
        ref.append({"cells": count, "area_m2": round(count * cell_area, 4), "center": [cx, cy]})
    ref.sort(key=lambda item: (-item["cells"], item["center"][0], item["center"][1]))

    assert navmesh.islands(g) == ref


def test_glb_bounds_reads_position_minmax():
    gltf = {
        "asset": {"version": "2.0"},
        "nodes": [
            {
                "matrix": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                "rotation": [0, 0, 0, 1],
                "scale": [1, 1, 1],
                "translation": [0, 0, 0],
            }
        ],
        "meshes": [
            {"primitives": [{"attributes": {"POSITION": 0}}]},
            {"primitives": [{"attributes": {"POSITION": 1}}]},
        ],
        "accessors": [
            {
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "min": [-2.0, 0.0, -5.0],
                "max": [1.0, 2.5, -1.0],
            },
            {
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "min": [-1.0, -0.5, -3.0],
                "max": [4.0, 3.0, 0.5],
            },
        ],
    }
    bmin, bmax = navmesh.glb_bounds(_make_glb(gltf))
    assert bmin == [-2.0, -0.5, -5.0]
    assert bmax == [4.0, 3.0, 0.5]


@pytest.mark.parametrize(
    "node",
    [
        {"matrix": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1]},
        {"rotation": [0, 0.7071068, 0, 0.7071068]},
        {"scale": [2.0, 1.0, 1.0]},
        {"translation": [0.0, 0.5, 0.0]},
    ],
)
def test_glb_bounds_rejects_node_transform(node):
    glb = _make_glb(_triangle_gltf([0.0, 0.0, 0.0], [1.0, 1.0, 1.0], nodes=[node]))
    with pytest.raises(ValueError):
        navmesh.glb_bounds(glb)


def test_glb_bounds_rejects_not_glb():
    with pytest.raises(ValueError):
        navmesh.glb_bounds(b"not a glb")
    with pytest.raises(ValueError):
        navmesh.glb_bounds(_make_glb(_triangle_gltf([0, 0, 0], [1, 1, 1]), version=1))
    with pytest.raises(ValueError):
        navmesh.glb_bounds(_make_glb(_triangle_gltf([0, 0, 0], [1, 1, 1]), chunk_type=b"BIN\x00"))
    with pytest.raises(ValueError):
        navmesh.glb_bounds(_make_glb(_triangle_gltf(None, None)))


def test_coverage_maps_axes():
    # G (1, 2, 1.3) -> GLB (1, 1.3, -2), masuk kotak min (0, 0, -3) max (2, 2, 0).
    assert navmesh.coverage([0.0, 0.0, -3.0], [2.0, 2.0, 0.0], [[1.0, 2.0, 1.3]], pad_m=0.0) == 1.0
    # Satu di dalam, satu jauh di luar -> 0,5.
    cams = [[1.0, 2.0, 1.3], [10.0, 2.0, 1.3]]
    assert navmesh.coverage([0.0, 0.0, -3.0], [2.0, 2.0, 0.0], cams, pad_m=0.5) == 0.5


def test_coverage_empty_is_zero():
    assert navmesh.coverage([0.0, 0.0, -3.0], [2.0, 2.0, 0.0], []) == 0.0


def test_file_sha256_matches_hashlib(tmp_path):
    data = b"eutopos-mesh-data" * 1000
    p = tmp_path / "sample.glb"
    p.write_bytes(data)
    assert navmesh.file_sha256(p) == hashlib.sha256(data).hexdigest()


def test_mesh_path():
    assert navmesh.mesh_path("/maps/floor10/v1") == Path("/maps/floor10/v1") / "mesh.glb"


def test_plan_bounds_matches_previous_grid(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'pb.db'}"
    engine = create_engine(url)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.commit()
        s.add(
            MapVersion(area_id="floor10", version=1, path=str(tmp_path / "v1"), status="published")
        )
        s.commit()

    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("EUTOPOS_DEV_NO_AUTH", "1")
    monkeypatch.delenv("CF_ACCESS_TEAM_DOMAIN", raising=False)
    monkeypatch.delenv("CF_ACCESS_AUD", raising=False)

    app = FastAPI()
    app.include_router(uploads.router)
    app.include_router(area_api.router)
    loc = fake_localizer(camera_path())
    app.state.localizer, app.state.area_id, app.state.map_version = loc, "floor10", 1
    app.state.lock = threading.Lock()
    area_api.clear_cache()

    with TestClient(app) as client:
        api_grid = client.get("/api/areas/floor10/walkable").json()

    expected = walkable.make_grid(area_api.plan_bounds("floor10", loc))
    assert list(expected.origin) == api_grid["origin"]
    assert expected.cell_m == api_grid["cell_m"]
    assert expected.width == api_grid["width"]
    assert expected.height == api_grid["height"]
    engine.dispose()
