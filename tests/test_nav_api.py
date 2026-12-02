"""Uji API editor navigasi 3D: objek, pengaturan, mesh, check, dan bake (Task 4)."""

import hashlib
import json
import math
import threading

import numpy as np
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine

from server import area_api, auth, nav_api, navmesh, uploads, walkable
from server.db import Area, AreaNav, MapVersion, NavBake, NavObject, PublishedGraph
from tests.conftest import make_building
from tests.test_area_api import camera_path, fake_localizer
from tests.test_navmesh import _make_glb, _triangle_gltf


def _valid_plane(revision: int = 0, **overrides) -> dict:
    base = {
        "revision": revision,
        "name": "Tambal 1",
        "shape": "plane",
        "role": "walkable",
        "occluder": False,
        "center": [1.0, 2.0, -0.24],
        "size": [2.0, 1.5, 0.0],
        "yaw_deg": 15.0,
    }
    base.update(overrides)
    return base


def _valid_box(revision: int = 0, **overrides) -> dict:
    base = {
        "revision": revision,
        "name": "Penghalang 1",
        "shape": "box",
        "role": "obstacle",
        "occluder": False,
        "center": [3.0, 1.0, 0.8],
        "size": [1.0, 1.0, 2.0],
        "yaw_deg": 0.0,
    }
    base.update(overrides)
    return base


def _write_mesh(map_dir) -> tuple[bytes, str]:
    glb = _make_glb(_triangle_gltf([0.0, 0.0, -5.0], [8.0, 3.0, 2.0]))
    dst = navmesh.mesh_path(map_dir)
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(glb)
    return glb, hashlib.sha256(glb).hexdigest()


def _as_guest(client, monkeypatch):
    monkeypatch.setenv("EUTOPOS_ADMINS", "boss@x.id")
    client.app.dependency_overrides[auth.current_user] = lambda: "tamu@x.id"


@pytest.fixture
def client(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'nav.db'}"
    engine = create_engine(url)
    SQLModel.metadata.create_all(engine)
    map_dir = tmp_path / "maps" / "floor10" / "job-1"
    map_dir.mkdir(parents=True)
    with Session(engine) as s:
        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.add(Area(id="floor9", name="Lantai 9", building_id=bld.id))
        s.commit()
        s.add(MapVersion(area_id="floor10", version=1, path=str(map_dir), status="published"))
        s.commit()

    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("EUTOPOS_DEV_NO_AUTH", "1")
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path / "maps"))
    monkeypatch.delenv("CF_ACCESS_TEAM_DOMAIN", raising=False)
    monkeypatch.delenv("CF_ACCESS_AUD", raising=False)

    app = FastAPI()
    app.include_router(uploads.router)
    app.include_router(area_api.router)
    app.include_router(nav_api.router)
    st = app.state
    st.localizer, st.area_id, st.map_version = fake_localizer(camera_path()), "floor10", 1
    st.lock = threading.Lock()
    area_api.clear_cache()

    with TestClient(app) as c:
        c.map_dir = map_dir
        c.engine = engine
        yield c
    engine.dispose()


def test_settings_report_camera_z_median(client):
    url = "/api/areas/floor10/nav-settings"
    settings = client.get(url)
    assert settings.status_code == 200
    assert settings.json()["camera_z_median"] == 1.3

    updated = client.patch(url, json={"revision": settings.json()["revision"]})
    assert updated.status_code == 200
    assert updated.json()["camera_z_median"] == 1.3

    client.app.state.localizer = fake_localizer([])
    assert client.get(url).json()["camera_z_median"] is None


def test_nav_objects_crud_bumps_revision(client):
    r0 = client.get("/api/areas/floor10/nav-objects")
    assert r0.status_code == 200
    assert r0.json() == {"objects": [], "revision": 0}

    r1 = client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=0))
    assert r1.status_code == 201
    body1 = r1.json()
    assert body1["revision"] == 1
    oid = body1["object"]["id"]
    assert body1["object"]["name"] == "Tambal 1"
    assert body1["object"]["center"] == [1.0, 2.0, -0.24]
    assert body1["object"]["size"] == [2.0, 1.5, 0.0]

    r2 = client.patch(
        f"/api/areas/floor10/nav-objects/{oid}",
        json={"revision": 1, "name": "Tambal Baru", "yaw_deg": -45.0},
    )
    assert r2.status_code == 200
    assert r2.json()["revision"] == 2
    assert r2.json()["object"]["name"] == "Tambal Baru"
    assert r2.json()["object"]["yaw_deg"] == -45.0

    r_list = client.get("/api/areas/floor10/nav-objects")
    assert r_list.status_code == 200
    assert r_list.json()["revision"] == 2
    assert len(r_list.json()["objects"]) == 1

    r3 = client.delete(f"/api/areas/floor10/nav-objects/{oid}?revision=2")
    assert r3.status_code == 200
    assert r3.json() == {"revision": 3}

    r_end = client.get("/api/areas/floor10/nav-objects")
    assert r_end.json() == {"objects": [], "revision": 3}


def test_stale_revision_conflicts(client):
    r1 = client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=0))
    assert r1.status_code == 201
    oid = r1.json()["object"]["id"]

    # Klien kedua mengirim revisi lama (0): ditolak 409, data tidak berubah.
    stale_post = client.post("/api/areas/floor10/nav-objects", json=_valid_box(revision=0))
    assert stale_post.status_code == 409
    assert "stale revision" in stale_post.json()["detail"]

    stale_patch = client.patch(
        f"/api/areas/floor10/nav-objects/{oid}", json={"revision": 0, "name": "Harus Ditolak"}
    )
    assert stale_patch.status_code == 409
    assert "stale revision" in stale_patch.json()["detail"]

    stale_del = client.delete(f"/api/areas/floor10/nav-objects/{oid}?revision=0")
    assert stale_del.status_code == 409
    assert "stale revision" in stale_del.json()["detail"]

    stale_set = client.patch(
        "/api/areas/floor10/nav-settings", json={"revision": 0, "source": "scan"}
    )
    assert stale_set.status_code == 409
    assert "stale revision" in stale_set.json()["detail"]

    objs = client.get("/api/areas/floor10/nav-objects").json()
    assert objs["revision"] == 1
    assert len(objs["objects"]) == 1
    assert objs["objects"][0]["name"] == "Tambal 1"


@pytest.mark.parametrize(
    "overrides",
    [
        {"name": "   "},
        {"name": "a" * 81},
        {"shape": "sphere"},
        {"role": "lava"},
        {"center": [1.0, 2.0]},
        {"center": [float("nan"), 0.0, 0.0]},
        {"size": [1.0, 1.0]},
        {"size": [0.0, 1.0, 0.0]},
        {"size": [-1.0, 1.0, 0.0]},
        {"size": [101.0, 1.0, 0.0]},
        {"size": [1.0, 0.0, 0.0]},
        {"size": [1.0, 101.0, 0.0]},
        {"size": [1.0, 1.0, 0.5]},  # plane harus sz == 0
        {"shape": "box", "role": "obstacle", "size": [1.0, 1.0, 0.0]},
        {"shape": "box", "role": "obstacle", "size": [1.0, 1.0, 21.0]},
        {"shape": "box", "role": "obstacle", "size": [1.0, 1.0, float("inf")]},
        {"yaw_deg": -361.0},
        {"yaw_deg": 361.0},
        {"yaw_deg": float("nan")},
        {"shape": "box", "role": "walkable", "size": [1.0, 1.0, 1.0]},
        {"shape": "plane", "role": "obstacle", "size": [1.0, 1.0, 0.0]},
        {"shape": "plane", "role": "no_walk", "size": [1.0, 1.0, 0.0]},
        {"shape": "plane", "role": "ignore", "size": [1.0, 1.0, 0.0]},
        {"occluder": "yes"},
    ],
)
def test_nav_object_rejects_invalid(client, overrides):
    payload = _valid_plane(revision=0, **overrides)
    # json.dumps dengan allow_nan=True memungkinkan pengujian NaN/Inf tanpa gagal di klien.
    raw = json.dumps(payload, allow_nan=True)
    r = client.post(
        "/api/areas/floor10/nav-objects",
        content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code == 422


def test_patch_validates_merged_object(client):
    r1 = client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=0))
    oid = r1.json()["object"]["id"]

    # Mengubah shape plane+walkable menjadi box membuat kombinasi box+walkable tidak valid -> 422.
    bad = client.patch(
        f"/api/areas/floor10/nav-objects/{oid}",
        json={"revision": 1, "shape": "box", "size": [2.0, 1.5, 1.0]},
    )
    assert bad.status_code == 422

    # Plane diubah role menjadi none tetap sah (none untuk keduanya).
    ok = client.patch(f"/api/areas/floor10/nav-objects/{oid}", json={"revision": 1, "role": "none"})
    assert ok.status_code == 200
    assert ok.json()["revision"] == 2
    assert ok.json()["object"]["role"] == "none"


def test_object_from_other_area_404(client):
    with Session(client.engine) as s:
        other = NavObject(
            area_id="floor9",
            name="Objek Lantai 9",
            shape="box",
            role="obstacle",
            cx=0.0,
            cy=0.0,
            cz=0.5,
            sx=1.0,
            sy=1.0,
            sz=1.0,
            yaw_deg=0.0,
            created_by="admin@x.id",
        )
        s.add(other)
        s.commit()
        other_id = other.id

    rp = client.patch(
        f"/api/areas/floor10/nav-objects/{other_id}", json={"revision": 0, "name": "Curi"}
    )
    assert rp.status_code == 404

    rd = client.delete(f"/api/areas/floor10/nav-objects/{other_id}?revision=0")
    assert rd.status_code == 404


def test_non_admin_cannot_write(client, monkeypatch):
    _, sha = _write_mesh(client.map_dir)
    r1 = client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=0))
    oid = r1.json()["object"]["id"]
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))

    _as_guest(client, monkeypatch)

    assert (
        client.post("/api/areas/floor10/nav-objects", json=_valid_box(revision=1)).status_code
        == 403
    )
    assert (
        client.patch(
            f"/api/areas/floor10/nav-objects/{oid}", json={"revision": 1, "name": "Tamu"}
        ).status_code
        == 403
    )
    assert client.delete(f"/api/areas/floor10/nav-objects/{oid}?revision=1").status_code == 403
    assert (
        client.patch(
            "/api/areas/floor10/nav-settings", json={"revision": 1, "source": "scan"}
        ).status_code
        == 403
    )
    assert (
        client.put(
            "/api/areas/floor10/bake",
            json={
                "grid": walkable.encode(exp),
                "revision": 1,
                "mesh_sha256": sha,
                "settings": {},
                "recast_version": "0.44.0",
                "floor_z": 0.0,
            },
        ).status_code
        == 403
    )


def test_settings_defaults_and_grid(client):
    r = client.get("/api/areas/floor10/nav-settings")
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "scan"
    assert body["revision"] == 0
    assert body["floor_z_override"] is None
    assert body["params"] == {
        "agent_radius_m": 0.2,
        "agent_height_m": 1.8,
        "step_height_m": 0.1,
        "max_slope_deg": 15.0,
        "cell_height_m": 0.05,
    }
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    assert body["grid"] == {
        "origin": [exp.origin[0], exp.origin[1]],
        "cell_m": exp.cell_m,
        "width": exp.width,
        "height": exp.height,
    }
    assert body["mesh"] == {"available": False, "sha256": None}

    # Setelah mesh ada, GET melaporkan available=True dan sha256 cocok.
    _, sha = _write_mesh(client.map_dir)
    r2 = client.get("/api/areas/floor10/nav-settings")
    assert r2.json()["mesh"] == {"available": True, "sha256": sha}


def test_switch_to_mesh_requires_mesh(client):
    r_fail = client.patch("/api/areas/floor10/nav-settings", json={"revision": 0, "source": "mesh"})
    assert r_fail.status_code == 409
    assert "no mesh for the active version" in r_fail.json()["detail"]
    assert client.get("/api/areas/floor10/nav-settings").json()["revision"] == 0

    _, sha = _write_mesh(client.map_dir)
    r_ok = client.patch(
        "/api/areas/floor10/nav-settings",
        json={
            "revision": 0,
            "source": "mesh",
            "floor_z_override": -0.25,
            "params": {"agent_radius_m": 0.25},
        },
    )
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["source"] == "mesh"
    assert body["revision"] == 1
    assert body["floor_z_override"] == -0.25
    assert body["params"]["agent_radius_m"] == 0.25
    assert body["mesh"] == {"available": True, "sha256": sha}


@pytest.mark.parametrize(
    "patch_body",
    [
        {"source": "invalid"},
        {"floor_z_override": float("nan")},
        {"params": {"unknown_param": 1.0}},
        {"params": {"agent_radius_m": 0.04}},
        {"params": {"agent_radius_m": 1.01}},
        {"params": {"agent_height_m": 0.49}},
        {"params": {"agent_height_m": 2.51}},
        {"params": {"step_height_m": -0.01}},
        {"params": {"step_height_m": 0.51}},
        {"params": {"max_slope_deg": -1.0}},
        {"params": {"max_slope_deg": 60.1}},
        {"params": {"cell_height_m": 0.009}},
        {"params": {"cell_height_m": 0.21}},
    ],
)
def test_settings_params_out_of_range_422(client, patch_body):
    raw = json.dumps({"revision": 0, **patch_body}, allow_nan=True)
    r = client.patch(
        "/api/areas/floor10/nav-settings",
        content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code == 422


def test_mesh_served_with_sha(client):
    glb, sha = _write_mesh(client.map_dir)
    r = client.get("/api/areas/floor10/mesh.glb")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("model/gltf-binary")
    assert r.headers["x-mesh-sha256"] == sha
    assert r.content == glb


def test_mesh_missing_404(client):
    r = client.get("/api/areas/floor10/mesh.glb")
    assert r.status_code == 404


def test_check_matches_room_warnings(client):
    client.post("/api/areas/floor10/rooms", json={"name": "Lab Dekat", "x": 1.0, "y": 1.0})
    client.post("/api/areas/floor10/rooms", json={"name": "Lab Jauh", "x": 5.5, "y": 3.5})

    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    cells = np.zeros((exp.height, exp.width), dtype=bool)
    # Buat pulau besar di sekitar (1, 1) dan pulau kecil terpisah di sekitar (5.5, 3.5).
    c1 = math.floor((1.0 - exp.origin[0]) / exp.cell_m)
    r1 = math.floor((1.0 - exp.origin[1]) / exp.cell_m)
    cells[r1 - 3 : r1 + 4, c1 - 3 : c1 + 4] = True
    c2 = math.floor((5.5 - exp.origin[0]) / exp.cell_m)
    r2 = math.floor((3.5 - exp.origin[1]) / exp.cell_m)
    cells[r2 : r2 + 2, c2 : c2 + 2] = True
    g = walkable.Grid(exp.origin, exp.cell_m, exp.width, exp.height, cells)

    resp = client.post("/api/areas/floor10/walkable/check", json={"grid": walkable.encode(g)})
    assert resp.status_code == 200
    body = resp.json()

    with Session(client.engine) as s:
        rooms = area_api._rooms(s, "floor10")
        assert s.get(NavBake, "floor10") is None  # check tidak menyimpan draf bake
    assert body["warnings"] == walkable.room_warnings(g, rooms)
    assert body["islands"] == navmesh.islands(g)
    assert len(body["islands"]) == 2


def test_check_reports_room_issues(client):
    room = client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 6.0, "y": 4.0})
    assert room.status_code == 201
    grid = _baked_corridor_grid(client, 0.0, 0.0, 1.0, 1.0)
    response = client.post(
        "/api/areas/floor10/walkable/check", json={"grid": walkable.encode(grid)}
    )
    assert response.status_code == 200
    _, distance = walkable.anchor(grid, (6.0, 4.0))
    assert response.json()["room_issues"] == [
        {
            "room_id": room.json()["id"],
            "name": "Lab",
            "kind": "far",
            "distance_m": round(distance, 1),
        }
    ]


def test_check_rejects_wrong_geometry_422(client):
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    bad = walkable.encode(exp)
    bad["width"] = exp.width + 1
    r = client.post("/api/areas/floor10/walkable/check", json={"grid": bad})
    assert r.status_code == 422


def test_bake_saved_and_rejects_wrong_mesh_sha(client):
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    payload = {
        "grid": walkable.encode(exp),
        "revision": 0,
        "mesh_sha256": "0" * 64,
        "settings": {"agent_radius_m": 0.2},
        "recast_version": "0.44.0",
        "floor_z": -0.2435,
    }
    # Belum ada mesh -> 409.
    assert client.put("/api/areas/floor10/bake", json=payload).status_code == 409

    _, sha = _write_mesh(client.map_dir)
    # SHA salah -> 409 "mesh changed: bake again".
    bad_sha = client.put("/api/areas/floor10/bake", json=payload)
    assert bad_sha.status_code == 409
    assert "mesh changed: bake again" in bad_sha.json()["detail"]

    # SHA benar -> 200 dan tersimpan di NavBake.
    payload["mesh_sha256"] = sha
    ok = client.put("/api/areas/floor10/bake", json=payload)
    assert ok.status_code == 200
    body = ok.json()
    assert "baked_at" in body
    assert body["warnings"] == []
    assert body["islands"] == []

    with Session(client.engine) as s:
        row = s.get(NavBake, "floor10")
        assert row is not None
        assert row.mesh_sha256 == sha
        assert row.nav_revision == 0
        assert row.recast_version == "0.44.0"
        assert row.floor_z == -0.2435


def test_bake_stores_server_params_not_client_settings(client):
    """Metadata bake mencatat parameter area yang berlaku, bukan isi kiriman klien."""
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    _, sha = _write_mesh(client.map_dir)
    payload = {
        "grid": walkable.encode(exp),
        "revision": 0,
        "mesh_sha256": sha,
        "settings": {"agent_radius_m": 0.9},
        "recast_version": "0.44.0",
        "floor_z": -0.2435,
    }
    assert client.put("/api/areas/floor10/bake", json=payload).status_code == 200
    with Session(client.engine) as s:
        assert s.get(NavBake, "floor10").settings == {
            "agent_radius_m": 0.2,
            "agent_height_m": 1.8,
            "step_height_m": 0.10,
            "max_slope_deg": 15.0,
            "cell_height_m": 0.05,
        }


def test_bake_rejects_stale_revision(client):
    _, sha = _write_mesh(client.map_dir)
    client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=0))
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    r = client.put(
        "/api/areas/floor10/bake",
        json={
            "grid": walkable.encode(exp),
            "revision": 0,
            "mesh_sha256": sha,
            "settings": {},
            "recast_version": "0.44.0",
            "floor_z": 0.0,
        },
    )
    assert r.status_code == 409
    assert "stale revision" in r.json()["detail"]


def test_bake_does_not_bump_revision(client):
    _, sha = _write_mesh(client.map_dir)
    client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=0))
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    r = client.put(
        "/api/areas/floor10/bake",
        json={
            "grid": walkable.encode(exp),
            "revision": 1,
            "mesh_sha256": sha,
            "settings": {},
            "recast_version": "0.44.0",
            "floor_z": -0.24,
        },
    )
    assert r.status_code == 200
    assert client.get("/api/areas/floor10/nav-settings").json()["revision"] == 1


def test_unaligned_area_409(client):
    client.app.state.localizer = fake_localizer(camera_path(), align=None)
    assert client.get("/api/areas/floor10/nav-objects").status_code == 409
    assert client.get("/api/areas/floor10/nav-settings").status_code == 409
    assert client.get("/api/areas/floor10/mesh.glb").status_code == 409


def _baked_corridor_grid(client, x0: float, y0: float, x1: float, y1: float) -> walkable.Grid:
    """Buat grid walkable persegi panjang di kerangka G dalam ukuran expected_grid."""
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))
    cells = np.zeros((exp.height, exp.width), dtype=bool)
    c0 = max(0, math.floor((min(x0, x1) - exp.origin[0]) / exp.cell_m))
    c1 = min(exp.width - 1, math.floor((max(x0, x1) - exp.origin[0]) / exp.cell_m))
    r0 = max(0, math.floor((min(y0, y1) - exp.origin[1]) / exp.cell_m))
    r1 = min(exp.height - 1, math.floor((max(y0, y1) - exp.origin[1]) / exp.cell_m))
    cells[r0 : r1 + 1, c0 : c1 + 1] = True
    return walkable.Grid(exp.origin, exp.cell_m, exp.width, exp.height, cells)


def _setup_mesh_and_bake(client, grid: walkable.Grid) -> tuple[str, int]:
    """Pasang mesh, pindah sumber ke mesh (rev 1), dan simpan bake (rev 1)."""
    _, sha = _write_mesh(client.map_dir)
    r_sw = client.patch("/api/areas/floor10/nav-settings", json={"revision": 0, "source": "mesh"})
    assert r_sw.status_code == 200
    rev = r_sw.json()["revision"]
    r_bake = client.put(
        "/api/areas/floor10/bake",
        json={
            "grid": walkable.encode(grid),
            "revision": rev,
            "mesh_sha256": sha,
            "settings": {"agent_radius_m": 0.2},
            "recast_version": "0.44.0",
            "floor_z": -0.24,
        },
    )
    assert r_bake.status_code == 200
    return sha, rev


def test_publish_uses_bake_when_source_mesh(client):
    client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 2.0, "y": 2.0})
    baked = _baked_corridor_grid(client, 1.0, 1.0, 3.0, 3.0)
    _setup_mesh_and_bake(client, baked)

    pub = client.post("/api/areas/floor10/publish-graph", json={})
    assert pub.status_code == 200

    with Session(client.engine) as s:
        row = s.get(PublishedGraph, "floor10")
        assert row is not None
        assert row.graph["edges"]  # graf jalur scan tetap diterbitkan untuk APK lama
        assert row.walkable["bits"] == walkable.encode(baked)["bits"]
        assert len(row.walkable["targets"]) == 1
        assert row.walkable["targets"][0]["name"] == "Lab"


def test_nav_published_empty_then_after_publish(client, monkeypatch):
    url = "/api/areas/floor10/nav-published"
    before = client.get(url)
    assert before.status_code == 200
    assert before.json() == {"walkable": None, "published_at": None}

    client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 2.0, "y": 2.0})
    baked = _baked_corridor_grid(client, 1.0, 1.0, 3.0, 3.0)
    _setup_mesh_and_bake(client, baked)
    published = client.post("/api/areas/floor10/publish-graph", json={})
    assert published.status_code == 200

    _as_guest(client, monkeypatch)
    after = client.get(url)
    assert after.status_code == 200
    assert after.json() == {
        "walkable": walkable.encode(baked),
        "published_at": published.json()["published_at"],
    }
    assert client.get("/api/areas/floor9/nav-published").status_code == 409


def test_publish_rejects_stale_bake_after_object_change(client):
    client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 2.0, "y": 2.0})
    baked = _baked_corridor_grid(client, 1.0, 1.0, 3.0, 3.0)
    _, rev = _setup_mesh_and_bake(client, baked)

    # Tambah objek menaikkan nav_revision -> bake menjadi basi.
    r_obj = client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=rev))
    assert r_obj.status_code == 201

    pub = client.post("/api/areas/floor10/publish-graph", json={})
    assert pub.status_code == 409
    assert "bake is stale: bake again" in pub.json()["detail"]


def test_publish_rejects_bake_for_other_mesh(client):
    client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 2.0, "y": 2.0})
    baked = _baked_corridor_grid(client, 1.0, 1.0, 3.0, 3.0)
    _setup_mesh_and_bake(client, baked)

    # Ganti isi mesh.glb dengan berkas lain setelah bake.
    other_glb = _make_glb(_triangle_gltf([-1.0, 0.0, -6.0], [9.0, 3.5, 3.0]))
    navmesh.mesh_path(client.map_dir).write_bytes(other_glb)

    pub = client.post("/api/areas/floor10/publish-graph", json={})
    assert pub.status_code == 409
    assert "bake is stale: bake again" in pub.json()["detail"]


def test_publish_rejects_missing_bake_when_source_mesh(client):
    client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 2.0, "y": 2.0})
    _write_mesh(client.map_dir)
    r_sw = client.patch("/api/areas/floor10/nav-settings", json={"revision": 0, "source": "mesh"})
    assert r_sw.status_code == 200

    pub = client.post("/api/areas/floor10/publish-graph", json={})
    assert pub.status_code == 409
    assert "bake is stale: bake again" in pub.json()["detail"]


def test_scan_source_unchanged(client):
    client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 3.0, "y": 0.2})

    with Session(client.engine) as s:
        assert s.get(AreaNav, "floor10") is None
        expected_scan = area_api._grid(s, "floor10", client.app.state.localizer)
        expected_warnings = walkable.room_warnings(expected_scan, area_api._rooms(s, "floor10"))

    resp = client.get("/api/areas/floor10/walkable")
    assert resp.status_code == 200
    body = resp.json()
    encoded_scan = walkable.encode(expected_scan)
    for key, val in encoded_scan.items():
        assert body[key] == val
    assert body["walkable_cells"] == int(expected_scan.cells.sum())
    assert body["warnings"] == expected_warnings
    assert body["strokes"] == []
    assert body["source"] == "scan"
    assert body["revision"] == 0
    assert body["bake_state"] is None

    pub = client.post("/api/areas/floor10/publish-graph", json={})
    assert pub.status_code == 200
    with Session(client.engine) as s:
        row = s.get(PublishedGraph, "floor10")
        assert row is not None
        assert row.walkable["bits"] == encoded_scan["bits"]


def test_route_uses_bake(client):
    # Ruangan di (1.5, 3.0): jauh dari jalur kamera L (x 0..6, y=0; x=6, y 0..4), tetapi ada di
    # koridor hasil bake (x 1..4, y 2..4) bersama titik awal (3.5, 3.0).
    room = client.post("/api/areas/floor10/rooms", json={"name": "Ruang Atas", "x": 1.5, "y": 3.0})
    rid = room.json()["id"]
    baked = _baked_corridor_grid(client, 1.0, 2.5, 4.0, 3.5)
    _, rev = _setup_mesh_and_bake(client, baked)

    r_ok = client.post("/api/areas/floor10/route", json={"from": [3.5, 3.0], "room_id": rid})
    assert r_ok.status_code == 200
    assert r_ok.json()["status"] == "ok"
    assert r_ok.json()["points"][0] == [3.5, 3.0]
    assert r_ok.json()["points"][-1] == [1.5, 3.0]
    assert r_ok.json()["length_m"] == pytest.approx(2.0, abs=0.05)

    # Buat bake basi -> POST /route harus 409.
    client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=rev))
    r_stale = client.post("/api/areas/floor10/route", json={"from": [3.5, 3.0], "room_id": rid})
    assert r_stale.status_code == 409
    assert "bake is stale: bake again" in r_stale.json()["detail"]


def test_bake_is_stale_when_grid_geometry_changes(client, monkeypatch):
    client.post("/api/areas/floor10/rooms", json={"name": "Lab", "x": 2.0, "y": 2.0})
    baked = _baked_corridor_grid(client, 1.0, 1.0, 3.0, 3.0)
    _setup_mesh_and_bake(client, baked)

    # Ubah plan_bounds sehingga geometri grid yang diharapkan berubah setelah bake.
    orig_bounds = area_api.plan_bounds("floor10", client.app.state.localizer)
    shifted = (orig_bounds[0] + 1.0, orig_bounds[1], orig_bounds[2] + 1.0, orig_bounds[3])
    monkeypatch.setattr(area_api, "plan_bounds", lambda area_id, loc: shifted)

    w = client.get("/api/areas/floor10/walkable")
    assert w.status_code == 200
    assert w.json()["bake_state"] == "stale"

    pub = client.post("/api/areas/floor10/publish-graph", json={})
    assert pub.status_code == 409
    assert "bake is stale: bake again" in pub.json()["detail"]


def test_get_walkable_reports_source_and_bake_state(client):
    # Sumber scan awal: bake_state null.
    w0 = client.get("/api/areas/floor10/walkable")
    assert w0.status_code == 200
    assert w0.json()["source"] == "scan"
    assert w0.json()["revision"] == 0
    assert w0.json()["bake_state"] is None

    # Pindah ke mesh tanpa draf -> missing, grid kosong sesuai expected_grid, tidak 409.
    _, sha = _write_mesh(client.map_dir)
    client.patch("/api/areas/floor10/nav-settings", json={"revision": 0, "source": "mesh"})
    exp = navmesh.expected_grid(area_api.plan_bounds("floor10", client.app.state.localizer))

    w1 = client.get("/api/areas/floor10/walkable")
    assert w1.status_code == 200
    b1 = w1.json()
    assert b1["source"] == "mesh"
    assert b1["revision"] == 1
    assert b1["bake_state"] == "missing"
    assert b1["walkable_cells"] == 0
    assert (b1["width"], b1["height"], b1["cell_m"]) == (exp.width, exp.height, exp.cell_m)
    assert b1["origin"] == [exp.origin[0], exp.origin[1]]

    # Simpan bake -> fresh.
    baked = _baked_corridor_grid(client, 1.0, 1.0, 2.0, 2.0)
    client.put(
        "/api/areas/floor10/bake",
        json={
            "grid": walkable.encode(baked),
            "revision": 1,
            "mesh_sha256": sha,
            "settings": {},
            "recast_version": "0.44.0",
            "floor_z": -0.24,
        },
    )
    w2 = client.get("/api/areas/floor10/walkable")
    assert w2.status_code == 200
    assert w2.json()["bake_state"] == "fresh"
    assert w2.json()["walkable_cells"] == int(baked.cells.sum())

    # Ubah objek -> stale, GET /walkable tetap 200 dengan grid draf terakhir.
    client.post("/api/areas/floor10/nav-objects", json=_valid_plane(revision=1))
    w3 = client.get("/api/areas/floor10/walkable")
    assert w3.status_code == 200
    assert w3.json()["revision"] == 2
    assert w3.json()["bake_state"] == "stale"
    assert w3.json()["bits"] == walkable.encode(baked)["bits"]


def test_first_write_race_returns_409(client, monkeypatch):
    # Dua Session pada database yang sama untuk area tanpa baris AreaNav:
    # sesi A melihat AreaNav=None, lalu sesi B lebih dulu membuat dan menaikkan revisi ke 1;
    # saat sesi A menyisipkan baris pertama dan memanggil flush(), IntegrityError diubah jadi 409.
    with Session(client.engine) as sa, Session(client.engine) as sb:
        assert sa.get(AreaNav, "floor10") is None

        # Simulasikan celah balapan tepat setelah cek `get(...) is None` pada sesi A.
        orig_get = sa.get
        raced = {"done": False}

        def get_with_race(entity, ident, *args, **kwargs):
            val = orig_get(entity, ident, *args, **kwargs)
            if entity is AreaNav and not raced["done"]:
                raced["done"] = True
                assert val is None
                nav_api._bump_revision(sb, "floor10", 0)
                sb.commit()
            return val

        monkeypatch.setattr(sa, "get", get_with_race)
        with pytest.raises(HTTPException) as exc:
            nav_api._bump_revision(sa, "floor10", 0)
        assert exc.value.status_code == 409
        assert "stale revision" in exc.value.detail

    with Session(client.engine) as sc:
        nav = sc.get(AreaNav, "floor10")
        assert nav is not None
        assert nav.nav_revision == 1


def test_mesh_glb_immutable_when_sha_matches(client):
    glb, sha = _write_mesh(client.map_dir)
    r = client.get(f"/api/areas/floor10/mesh.glb?sha={sha}")
    assert r.status_code == 200
    cc = r.headers["cache-control"]
    assert "private" in cc and "immutable" in cc and "max-age=31536000" in cc
    assert r.headers["etag"] == f'"{sha}"'
    assert r.headers["x-mesh-sha256"] == sha
    assert r.headers["x-mesh-size"] == str(len(glb))
    assert r.content == glb


@pytest.mark.parametrize("query", ["", "?sha=stale000"])
def test_mesh_glb_no_cache_when_sha_missing_or_stale(client, query):
    glb, sha = _write_mesh(client.map_dir)
    r = client.get(f"/api/areas/floor10/mesh.glb{query}")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["etag"] == f'"{sha}"'
    assert r.headers["x-mesh-size"] == str(len(glb))


def test_mesh_glb_gzip_when_accepted(client):
    import gzip

    glb, sha = _write_mesh(client.map_dir)
    with client.stream(
        "GET",
        f"/api/areas/floor10/mesh.glb?sha={sha}",
        headers={"Accept-Encoding": "gzip"},
    ) as r:
        assert r.status_code == 200
        assert r.headers.get("content-encoding") == "gzip"
        assert "accept-encoding" in r.headers.get("vary", "").lower()
        assert r.headers["x-mesh-size"] == str(len(glb))
        raw = b"".join(r.iter_raw())
    assert gzip.decompress(raw) == glb

    plain = client.get(
        f"/api/areas/floor10/mesh.glb?sha={sha}",
        headers={"Accept-Encoding": "identity"},
    )
    assert plain.status_code == 200
    assert "content-encoding" not in plain.headers
    assert plain.headers["x-mesh-size"] == str(len(glb))
    assert plain.content == glb


def test_mesh_glb_304_when_etag_matches(client):
    _, sha = _write_mesh(client.map_dir)
    r = client.get(
        "/api/areas/floor10/mesh.glb",
        headers={"If-None-Match": f'"{sha}"'},
    )
    assert r.status_code == 304
    assert r.content == b""
    assert r.headers["etag"] == f'"{sha}"'
    assert r.headers["cache-control"] == "no-cache"


def test_mesh_glb_gzip_cache_follows_file_change(client):
    import gzip

    glb1, sha1 = _write_mesh(client.map_dir)
    with client.stream(
        "GET",
        "/api/areas/floor10/mesh.glb",
        headers={"Accept-Encoding": "gzip"},
    ) as r1:
        assert r1.status_code == 200
        assert r1.headers["x-mesh-sha256"] == sha1
        raw1 = b"".join(r1.iter_raw())
    assert gzip.decompress(raw1) == glb1

    # Ganti berkas mesh dengan isi dan ukuran berbeda agar cache gzip mengikuti berkas baru.
    gltf2 = _triangle_gltf([-1.0, 0.0, -6.0], [9.0, 3.5, 3.0])
    gltf2["asset"]["extras"] = {"note": "updated-mesh-version-2"}
    glb2 = _make_glb(gltf2)
    assert len(glb2) != len(glb1)
    sha2 = hashlib.sha256(glb2).hexdigest()
    navmesh.mesh_path(client.map_dir).write_bytes(glb2)

    with client.stream(
        "GET",
        "/api/areas/floor10/mesh.glb",
        headers={"Accept-Encoding": "gzip"},
    ) as r2:
        assert r2.status_code == 200
        assert r2.headers["x-mesh-sha256"] == sha2
        assert r2.headers["etag"] == f'"{sha2}"'
        assert r2.headers["x-mesh-size"] == str(len(glb2))
        raw2 = b"".join(r2.iter_raw())
    assert gzip.decompress(raw2) == glb2
