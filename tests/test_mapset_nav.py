"""Uji endpoint GET /v2/nav dan /v2/occluder.bin untuk MapSet."""

import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlmodel import Session

from server import db, mapset_nav, walkable
from server.db import NavBake, PublishedGraph
from server.mapset_math import Pose4
from tests.test_mapset_api import client as client
from tests.test_mapset_grid import rect
from tests.test_mapset_serving import maps as maps

FIXTURES = Path(__file__).parent / "fixtures"
DUMMY_GRAPH = {
    "frame": "building",
    "units": "m",
    "nodes": [{"id": "P01", "x": 0.0, "y": 0.0}, {"id": "P02", "x": 1.0, "y": 0.0}],
    "edges": [["P01", "P02"]],
    "targets": [{"node": "P02", "name": "Tujuan"}],
}


def _set_pose(admin_client, entry, *, revision: int, tx=0.0, ty=0.0, tz=0.0, yaw_deg=0.0):
    r = admin_client.put(
        f"/api/map-set-entries/{entry['id']}/pose",
        json={"tx": tx, "ty": ty, "tz": tz, "yaw_deg": yaw_deg, "revision": revision},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _seed_nav(engine, area_id: str, grid: walkable.Grid, targets: list[dict], floor_z: float = 0.0):
    with Session(engine) as s:
        pub = s.get(PublishedGraph, area_id) or PublishedGraph(
            area_id=area_id, graph=DUMMY_GRAPH, published_by="test"
        )
        pub.walkable = {**walkable.encode(grid), "targets": targets}
        s.add(pub)
        bake = s.get(NavBake, area_id) or NavBake(
            area_id=area_id,
            grid=walkable.encode(grid),
            nav_revision=0,
            mesh_sha256="",
            settings={},
            recast_version="0.44.0",
            floor_z=floor_z,
            baked_by="test",
        )
        bake.floor_z = floor_z
        s.add(bake)
        s.commit()


@pytest.fixture
def nav_env(client, maps, monkeypatch):
    """Aplikasi uji dengan router /v2/nav, dua anggota selantai berbentuk L."""
    monkeypatch.setenv("EUTOPOS_MAPSET", "test-set")
    _set_pose(client, maps.entry, revision=1, tx=4.0, ty=0.0, tz=0.0, yaw_deg=90.0)
    assert maps.refresh()
    _seed_nav(
        client.engine,
        "origin",
        rect(4, 1),
        [{"id": "R1", "name": "Ruang Induk", "x": 0.55, "y": 0.55}],
        floor_z=0.0,
    )
    _seed_nav(
        client.engine,
        "member",
        rect(4, 1),
        [{"id": "R2", "name": "Ruang Anggota", "x": 3.55, "y": 0.45}],
        floor_z=0.0,
    )
    api = FastAPI()
    api.include_router(mapset_nav.router)
    api.state.map_set = maps.map_set
    api.state.map_set_error = maps.map_set_error
    with TestClient(api) as nav_client:
        yield nav_client, api, client, maps
    db._engine.cache_clear()


def test_nav_merges_members_on_one_floor(nav_env):
    from server.app import app as main_app

    nav_client, _, _, _ = nav_env
    assert main_app.url_path_for("get_nav") == "/v2/nav"
    r = nav_client.get("/v2/nav")
    assert r.status_code == 200
    body = r.json()
    assert body["contract_version"] == 2
    assert body["map_set"] == "test-set"
    assert len(body["floors"]) == 1
    floor = body["floors"][0]
    assert floor["floor_id"] == "origin"
    assert floor["label"] == "Origin"
    assert floor["area_ids"] == ["origin", "member"]
    assert floor["walkable"]["frame"] == "building"
    assert floor["issues"] == []
    assert body["issues"] == []

    by_id = {t["id"]: t for t in floor["walkable"]["targets"]}
    assert by_id["R1"] == {
        "id": "R1",
        "name": "Ruang Induk",
        "x": 0.55,
        "y": 0.55,
        "area_id": "origin",
    }
    assert by_id["R2"] == {
        "id": "R2",
        "name": "Ruang Anggota",
        "x": 3.55,
        "y": 3.55,
        "area_id": "member",
    }
    grid = walkable.decode(floor["walkable"])
    route = walkable.plan_route(
        grid,
        (by_id["R1"]["x"], by_id["R1"]["y"]),
        (by_id["R2"]["x"], by_id["R2"]["y"]),
    )
    assert route is not None
    assert 4.9 <= route["length_m"] <= 5.4


def test_nav_splits_floors(nav_env):
    nav_client, api, admin_client, maps = nav_env
    _set_pose(admin_client, maps.entry, revision=2, tx=0.0, ty=0.0, tz=4.0, yaw_deg=0.0)
    assert maps.refresh()
    api.state.map_set = maps.map_set

    r = nav_client.get("/v2/nav")
    assert r.status_code == 200
    floors = r.json()["floors"]
    assert len(floors) == 2
    assert [f["floor_id"] for f in floors] == ["origin", "member"]
    assert [f["floor_z"] for f in floors] == [0.0, 4.0]
    assert [t["id"] for t in floors[0]["walkable"]["targets"]] == ["R1"]
    assert [t["id"] for t in floors[1]["walkable"]["targets"]] == ["R2"]


def test_member_without_published_grid_is_reported(nav_env):
    nav_client, _, admin_client, _ = nav_env
    with Session(admin_client.engine) as s:
        s.delete(s.get(PublishedGraph, "member"))
        s.commit()

    body = nav_client.get("/v2/nav").json()
    assert body["issues"] == [{"kind": "no_walkable", "area_id": "member"}]
    assert len(body["floors"]) == 1 and body["floors"][0]["area_ids"] == ["origin"]
    members = {m["area_id"]: m for m in body["members"]}
    assert members["origin"]["floor_id"] == "origin"
    assert members["member"]["floor_id"] is None


def test_member_without_bake_is_reported(nav_env):
    nav_client, _, admin_client, _ = nav_env
    with Session(admin_client.engine) as s:
        s.delete(s.get(NavBake, "member"))
        s.commit()

    body = nav_client.get("/v2/nav").json()
    assert body["issues"] == [{"kind": "no_floor_z", "area_id": "member"}]
    assert len(body["floors"]) == 1 and body["floors"][0]["area_ids"] == ["origin"]
    members = {m["area_id"]: m for m in body["members"]}
    assert members["member"]["floor_id"] is None
    assert members["member"]["floor_z"] is None
    assert members["member"]["occluder"] is False


def test_corrupt_grid_is_reported(nav_env):
    nav_client, _, admin_client, _ = nav_env
    with Session(admin_client.engine) as s:
        pub = s.get(PublishedGraph, "member")
        pub.walkable = {"frame": "building", "width": 10, "height": 10, "bits": "AA=="}
        s.add(pub)
        s.commit()

    body = nav_client.get("/v2/nav").json()
    assert body["issues"] == [{"kind": "invalid_walkable", "area_id": "member"}]
    assert len(body["floors"]) == 1 and body["floors"][0]["area_ids"] == ["origin"]
    members = {m["area_id"]: m for m in body["members"]}
    assert members["member"]["floor_id"] is None


def test_nav_uses_served_pose(nav_env):
    nav_client, _, admin_client, maps = nav_env
    before = nav_client.get("/v2/nav").json()
    # Simpan pose baru di database tanpa menyegarkan ServedSet.
    _set_pose(admin_client, maps.entry, revision=2, tx=99.0, ty=50.0, tz=8.0, yaw_deg=180.0)
    after = nav_client.get("/v2/nav").json()
    assert after == before
    members = {m["area_id"]: m for m in after["members"]}
    assert members["member"]["pose"] == {"tx": 4.0, "ty": 0.0, "tz": 0.0, "yaw_deg": 90.0}


def test_far_members_report_grid_too_large(nav_env):
    nav_client, api, admin_client, maps = nav_env
    _set_pose(admin_client, maps.entry, revision=2, tx=300.0, ty=300.0, tz=0.0, yaw_deg=0.0)
    assert maps.refresh()
    api.state.map_set = maps.map_set

    r = nav_client.get("/v2/nav")
    assert r.status_code == 200
    floor = r.json()["floors"][0]
    assert floor["walkable"] is None
    assert floor["issues"] == [{"kind": "grid_too_large"}]


def test_nav_etag_changes_with_published_grid(nav_env):
    nav_client, _, admin_client, _ = nav_env
    first = nav_client.get("/v2/nav")
    assert first.status_code == 200
    etag = first.headers["etag"]
    rev = first.json()["revision"]
    assert etag == f'"{rev}"'
    assert first.headers["cache-control"] == "no-cache"

    not_mod = nav_client.get("/v2/nav", headers={"If-None-Match": etag})
    assert not_mod.status_code == 304
    assert not_mod.content == b""

    # Terbitkan ulang grid anggota dengan sel berubah di luar zona tumpang tindih.
    cells = np.ones((10, 40), dtype=bool)
    cells[0, 39] = False
    updated = walkable.Grid((0.0, 0.0), walkable.CELL_M, 40, 10, cells)
    _seed_nav(
        admin_client.engine,
        "member",
        updated,
        [{"id": "R2", "name": "Ruang Anggota", "x": 3.55, "y": 0.45}],
        floor_z=0.0,
    )
    second = nav_client.get("/v2/nav", headers={"If-None-Match": etag})
    assert second.status_code == 200
    assert second.json()["revision"] != rev
    assert second.headers["etag"] == f'"{second.json()["revision"]}"'


def test_nav_is_404_when_off_and_503_while_loading(nav_env, monkeypatch):
    nav_client, api, _, _ = nav_env
    empty = replace(api.state.map_set, members=())
    for served, error, detail in [
        (None, None, "map set is loading"),
        (None, "map set not found", "map set not found"),
        (empty, None, "no map set member is ready"),
    ]:
        api.state.map_set = served
        api.state.map_set_error = error
        r = nav_client.get("/v2/nav")
        assert r.status_code == 503 and r.json()["detail"] == detail

    monkeypatch.delenv("EUTOPOS_MAPSET")
    r = nav_client.get("/v2/nav")
    assert r.status_code == 404 and r.json()["detail"] == "map set mode is off"


def test_nav_fixture_matches_server_response(nav_env):
    nav_client, api, _, _ = nav_env
    # Kunci revisi MapSet agar fixture stabil terhadap urutan id/pose.
    fixed_members = tuple(
        replace(
            m,
            plan=replace(
                m.plan,
                pose=Pose4(0.0, 0.0, 0.0, 0.0)
                if m.plan.area_id == "origin"
                else Pose4(4.0, 0.0, 0.0, 90.0),
            ),
        )
        for m in api.state.map_set.members
    )
    api.state.map_set = replace(api.state.map_set, members=fixed_members, revision="abcdef123456")
    r = nav_client.get("/v2/nav")
    assert r.status_code == 200
    assert r.json() == json.loads((FIXTURES / "nav_v2_response.json").read_text(encoding="utf-8"))


def test_occluder_uses_member_version(nav_env, tmp_path):
    from server import occluder
    from tests.test_mapset_api import add_version
    from tests.test_occluder import write_occluder_mesh

    nav_client, api, admin_client, _ = nav_env
    # Versi v1 pada app.state adalah 1, sedangkan anggota melayani versi 2 dengan mesh berbeda.
    api.state.map_version = 1
    v1_dir = tmp_path / "member"
    v2_dir = tmp_path / "member-v2"
    v2_dir.mkdir()
    write_occluder_mesh(v1_dir, offset=0.0)
    write_occluder_mesh(v2_dir, offset=5.0)
    with Session(admin_client.engine) as s:
        v2 = add_version(s, "member", version=2, status="candidate")
        v2.path = str(v2_dir)
        s.add(v2)
        s.commit()
        v2_id = v2.id

    updated = tuple(
        replace(m, plan=replace(m.plan, version_id=v2_id, map_version=2, path=v2_dir))
        if m.plan.area_id == "member"
        else m
        for m in api.state.map_set.members
    )
    api.state.map_set = replace(api.state.map_set, members=updated)

    r = nav_client.get(
        "/v2/occluder.bin", params={"area_id": "member"}, headers={"Accept-Encoding": "identity"}
    )
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/octet-stream"
    decoded = occluder.decode_eocc(r.content)
    assert decoded.positions[:, 0].min() == pytest.approx(5.0, abs=0.05)

    # Pastikan /v2/nav juga melaporkan occluder=True untuk anggota ini.
    members = {m["area_id"]: m for m in nav_client.get("/v2/nav").json()["members"]}
    assert members["member"]["occluder"] is True
    assert members["member"]["map_version"] == 2


def test_occluder_etag_and_gzip(nav_env, tmp_path):
    import gzip
    from hashlib import sha256

    from tests.test_occluder import write_occluder_mesh

    nav_client, _, _, _ = nav_env
    write_occluder_mesh(tmp_path / "member", offset=1.0)
    with nav_client.stream(
        "GET", "/v2/occluder.bin", params={"area_id": "member"}, headers={"Accept-Encoding": "gzip"}
    ) as r:
        assert r.status_code == 200
        assert r.headers["content-encoding"] == "gzip"
        assert r.headers["vary"] == "Accept-Encoding"
        raw = gzip.decompress(b"".join(r.iter_raw()))
        etag = r.headers["etag"]
        assert etag == f'"{sha256(raw).hexdigest()}"'
    r = nav_client.get(
        "/v2/occluder.bin", params={"area_id": "member"}, headers={"Accept-Encoding": "gzip;q=0"}
    )
    assert r.status_code == 200 and r.content == raw
    assert "content-encoding" not in r.headers and r.headers["etag"] == etag
    r = nav_client.get(
        "/v2/occluder.bin", params={"area_id": "member"}, headers={"If-None-Match": f"W/{etag}"}
    )
    assert r.status_code == 304 and r.content == b""
    assert r.headers["etag"] == etag and r.headers["vary"] == "Accept-Encoding"


def test_occluder_rejects_area_outside_set(nav_env):
    nav_client, _, _, _ = nav_env
    r = nav_client.get("/v2/occluder.bin", params={"area_id": "outside"})
    assert r.status_code == 404
    assert r.json()["detail"] == "area is not a served map set member"


def test_occluder_without_mesh_is_404(nav_env):
    nav_client, _, _, _ = nav_env
    r = nav_client.get("/v2/occluder.bin", params={"area_id": "member"})
    assert r.status_code == 404
    assert r.json()["detail"] == "occluder not available"
    members = {m["area_id"]: m for m in nav_client.get("/v2/nav").json()["members"]}
    assert members["member"]["occluder"] is False


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("origin", []),
        ("origin", [1.0]),
        ("origin", [10**400, 0]),
        ("cell_m", 10**400),
        ("width", 10**400),
    ],
)
def test_unreadable_grid_metadata_is_reported(nav_env, key, value):
    nav_client, _, client, _ = nav_env
    with Session(client.engine) as s:
        graph = s.get(PublishedGraph, "member")
        graph.walkable = {**graph.walkable, key: value}
        s.commit()
    response = nav_client.get("/v2/nav")
    assert response.status_code == 200
    body = response.json()
    assert {"kind": "invalid_walkable", "area_id": "member"} in body["issues"]
    assert body["floors"][0]["area_ids"] == ["origin"]
    assert body["floors"][0]["walkable"]


def test_preview_matches_served_nav(nav_env):
    nav_client, _, client, _ = nav_env
    preview = client.get("/api/map-sets/1/nav")
    assert preview.status_code == 200
    assert preview.json() == {**nav_client.get("/v2/nav").json(), "skipped": []}


def test_preview_works_when_mapset_mode_is_off(nav_env, monkeypatch):
    nav_client, app, client, _ = nav_env
    expected = nav_client.get("/v2/nav").json()
    monkeypatch.delenv("EUTOPOS_MAPSET")
    app.state.map_set = None
    assert nav_client.get("/v2/nav").status_code == 404
    preview = client.get("/api/map-sets/1/nav")
    assert preview.status_code == 200
    assert preview.json() == {**expected, "skipped": []}


def test_preview_uses_saved_pose_immediately(nav_env):
    nav_client, _, client, maps = nav_env
    before = nav_client.get("/v2/nav").json()
    _set_pose(client, maps.entry, revision=2, tx=5.0, yaw_deg=90)
    preview = client.get("/api/map-sets/1/nav")
    assert preview.status_code == 200
    targets = preview.json()["floors"][0]["walkable"]["targets"]
    assert next(t for t in targets if t["id"] == "R2")["x"] == 4.55
    assert nav_client.get("/v2/nav").json() == before


def test_preview_lists_skipped_member(nav_env, tmp_path):
    from tests.test_mapset_api import add_version

    _, _, client, _ = nav_env
    with Session(client.engine) as s:
        v = add_version(s, "member", 2, "candidate")
        v.path = str(tmp_path)
        vid = v.id
        s.commit()
        db.publish(s, vid)
    preview = client.get("/api/map-sets/1/nav")
    assert preview.status_code == 200
    assert preview.json()["skipped"] == [
        {"area_id": "member", "label": "Member", "reason": "version_changed"}
    ]
    assert preview.json()["floors"][0]["area_ids"] == ["origin"]


@pytest.fixture
def managed_env(nav_env, tmp_path, monkeypatch):
    from server import navgraph
    from tests import test_mapset_content_api as content

    nav, api, _, _ = nav_env
    c = content.building.__wrapped__(nav_env, tmp_path, monkeypatch)
    api.include_router(navgraph.router)
    api.state.area_id = "origin"
    api.state.map_version = 1
    return nav, c, content


def _response(nav, path):
    r = nav.get(path)
    assert r.status_code == 200, r.text
    return r.content, r.headers.get("etag")


def test_managed_setup_identical_and_v1_unchanged(managed_env):
    nav, c, t = managed_env
    paths = ["/navgraph", "/occluder.bin", "/v2/nav"]
    before = [_response(nav, path) for path in paths]
    t.setup(c)
    assert [_response(nav, path) for path in paths] == before
    t.publish(c)
    assert [_response(nav, path) for path in paths[:2]] == before[:2]


def test_managed_fixture_draft_and_revert(managed_env):
    nav, c, t = managed_env
    t.setup(c)
    assert t.ops(c, t.put(category="lab", aliases=["L"])).status_code == 200
    first = t.publish(c)["publication"]
    original, etag = _response(nav, "/v2/nav")
    body = json.loads(original)
    assert [(f["floor_id"], f["label"]) for f in body["floors"]] == [(t.B, "B"), (t.A, "A")]
    assert body["floors"][1]["walkable"]["targets"] == [
        dict(id=t.C, name="Lab", x=0.5, y=0.5, category="lab", aliases=["L"], area_id=None)
    ]
    assert [(m["floor_id"], m["floor_z"]) for m in body["members"]] == [
        (t.A, 0),
        (t.A, 0),
        (t.B, 4),
    ]
    assert body == json.loads(
        (FIXTURES / "nav_v2_managed_response.json").read_text(encoding="utf8")
    )
    assert t.ops(c, t.put(name="New"), t.assign(3, t.A), rev=2).status_code == 200
    assert _response(nav, "/v2/nav") == (original, etag)
    t.publish(c)
    assert _response(nav, "/v2/nav")[1] != etag
    assert (
        c.post(t.URL + "/revert", json=dict(revision=3, publication_id=first["id"])).status_code
        == 200
    )
    assert _response(nav, "/v2/nav") == (original, etag)


def test_managed_removed_entry_preserves_grid(managed_env):
    nav, c, t = managed_env
    t.setup(c)
    t.publish(c)
    before = nav.get("/v2/nav").json()
    r = c.delete("/api/map-set-entries/2", headers={"Content-Type": "application/json"})
    assert r.status_code == 204
    after = json.loads(_response(nav, "/v2/nav")[0])
    assert [m["area_id"] for m in after["members"]] == ["origin", "third"]
    assert [f["walkable"] for f in after["floors"]] == [f["walkable"] for f in before["floors"]]
    assert nav.get("/v2/occluder.bin?area_id=member").status_code == 404


def test_managed_occluder_uses_published_inverse_pose(managed_env):
    from server.occluder import decode_eocc

    nav, c, t = managed_env
    path = "/v2/occluder.bin?area_id=member"
    assert decode_eocc(_response(nav, path)[0]).indices.size == 3
    t.setup(c)
    box = t.box(t.A)
    # Pusat muka G (1/3,0,2/3) masuk hanya bila yaw ikut dibalik.
    box["value"].update(center=[4, 0, 1], size=[1, 0.1, 2])
    assert t.ops(c, box).status_code == 200
    t.publish(c)
    data = _response(nav, path)
    assert decode_eocc(data[0]).indices.size == 0
    assert decode_eocc(_response(nav, "/v2/occluder.bin?area_id=origin")[0]).indices.size == 3
    assert t.ops(c, t.remove(t.F, "object"), rev=2).status_code == 200
    assert _response(nav, path) == data


def test_managed_reused_entry_id_does_not_inherit_placement(managed_env, nav_env, tmp_path):
    nav, c, t = managed_env
    _, api, _, state = nav_env
    t.setup(c)
    t.publish(c)
    r = c.delete("/api/map-set-entries/3", headers={"Content-Type": "application/json"})
    assert r.status_code == 204
    with Session(c.engine) as s:
        s.get(db.Area, "outside").building_id = c.building_id
        s.commit()
    t.write_occluder_mesh(tmp_path / "outside")
    entry = t.add_member(c, 1, "outside")
    assert entry["id"] == 3
    _set_pose(c, entry, revision=0)
    assert state.refresh()
    api.state.map_set = state.map_set
    body = nav.get("/v2/nav").json()
    new = next(m for m in body["members"] if m["area_id"] == "outside")
    assert new["floor_id"] is None and new["floor_z"] is None and not new["occluder"]
    assert nav.get("/v2/occluder.bin?area_id=outside").status_code == 404


def test_featured_snapshot_etag_and_revert(managed_env):
    nav, c, t = managed_env
    t.setup(c)
    assert t.ops(c, t.put(category="lab", aliases=["L"])).status_code == 200
    p1 = t.publish(c)["publication"]
    v1_before = [_response(nav, path) for path in ("/navgraph", "/occluder.bin")]
    p1_bytes, p1_etag = _response(nav, "/v2/nav")
    target_p1 = json.loads(p1_bytes)["floors"][1]["walkable"]["targets"][0]
    assert "featured" not in target_p1

    # Draf diubah menjadi featured=True tanpa publish: respons publik dan ETag tetap identik.
    assert t.ops(c, t.put(category="lab", aliases=["L"], featured=True), rev=2).status_code == 200
    assert c.get(t.URL).json()["pois"][0]["featured"] is True
    assert _response(nav, "/v2/nav") == (p1_bytes, p1_etag)
    not_mod = nav.get("/v2/nav", headers={"If-None-Match": p1_etag})
    assert not_mod.status_code == 304 and not_mod.content == b""

    # Publish P2 menambahkan featured=True dan mengubah ETag.
    t.publish(c)
    p2_resp = nav.get("/v2/nav", headers={"If-None-Match": p1_etag})
    assert p2_resp.status_code == 200
    assert p2_resp.headers["etag"] != p1_etag
    target_p2 = p2_resp.json()["floors"][1]["walkable"]["targets"][0]
    assert target_p2 == {**target_p1, "featured": True}

    # Revert ke P1 memulihkan byte dan ETag P1, sementara draf tetap featured=True.
    revert = c.post(t.URL + "/revert", json=dict(revision=3, publication_id=p1["id"]))
    assert revert.status_code == 200
    assert _response(nav, "/v2/nav") == (p1_bytes, p1_etag)
    assert c.get(t.URL).json()["pois"][0]["featured"] is True
    assert [_response(nav, path) for path in ("/navgraph", "/occluder.bin")] == v1_before


def test_featured_unpublish_choice(managed_env):
    nav, c, t = managed_env
    t.setup(c)
    assert t.ops(c, t.put(category="lab", aliases=["L"], featured=True)).status_code == 200
    p1 = t.publish(c)["publication"]
    v1_before = [_response(nav, path) for path in ("/navgraph", "/occluder.bin")]
    p1_bytes, p1_etag = _response(nav, "/v2/nav")
    assert json.loads(p1_bytes)["floors"][1]["walkable"]["targets"][0]["featured"] is True

    # Matikan pilihan lalu publish: kunci featured hilang, snapshot P1 tidak diubah.
    assert t.ops(c, t.put(category="lab", aliases=["L"], featured=False), rev=2).status_code == 200
    t.publish(c)
    p2_bytes, p2_etag = _response(nav, "/v2/nav")
    assert p2_etag != p1_etag
    target_p2 = json.loads(p2_bytes)["floors"][1]["walkable"]["targets"][0]
    assert "featured" not in target_p2
    assert [_response(nav, path) for path in ("/navgraph", "/occluder.bin")] == v1_before
    # Verifikasi snapshot P1 tetap menyimpan featured=True tanpa ditulis ulang.
    with Session(c.engine) as s:
        row_p1 = s.get(db.MapSetPublication, p1["id"])
        assert row_p1.payload["floors"][1]["walkable"]["targets"][0]["featured"] is True
