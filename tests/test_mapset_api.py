import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select

from server import auth, mapset_api
from server.db import (
    Alignment,
    Area,
    Building,
    MapSetEntry,
    MapSetPose,
    MapSetRegistration,
    MapVersion,
    NavLink,
    publish,
)
from tests.conftest import make_building

ADMIN = "admin@example.test"
JSON = {"content-type": "application/json"}
ALIGN = {
    "meter_from_model": {
        "scale": 1.0,
        "rotation_xyzw": [0, 0, 0, 1],
        "translation": [0, 0, 0],
    },
    "reference_points": 4,
    "residual_median_m": 0.0,
}


def add_version(s, area_id, version=1, status="published"):
    row = MapVersion(
        area_id=area_id, version=version, path=f"synthetic-{area_id}-{version}", status=status
    )
    s.add(row)
    s.flush()
    s.add(
        Alignment(
            map_version_id=row.id,
            params=ALIGN,
            status="applied",
            stats={},
            source="fit",
            created_by=ADMIN,
        )
    )
    return row


@pytest.fixture
def client(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'mapset.db'}"
    engine = create_engine(url)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        building = make_building(s)
        other = Building(org_id=building.org_id, slug="other", name="Other")
        s.add(other)
        s.flush()
        for area, building_id in (
            ("origin", building.id),
            ("member", building.id),
            ("third", building.id),
            ("outside", other.id),
        ):
            s.add(Area(id=area, name=area.title(), building_id=building_id))
            s.flush()
            add_version(s, area)
        s.commit()
        building_id = building.id
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("EUTOPOS_DEV_NO_AUTH", "1")
    monkeypatch.setenv("EUTOPOS_ADMINS", ADMIN)
    monkeypatch.delenv("CF_ACCESS_TEAM_DOMAIN", raising=False)
    monkeypatch.delenv("CF_ACCESS_AUD", raising=False)
    app = FastAPI()
    app.include_router(mapset_api.router)
    app.dependency_overrides[auth.current_user] = lambda: ADMIN
    with TestClient(app) as c:
        c.engine, c.building_id = engine, building_id
        yield c
    engine.dispose()


def create_group(client):
    r = client.post(
        f"/api/buildings/{client.building_id}/map-sets",
        json={
            "slug": "test-set",
            "name": "Test Set",
            "origin_area_id": "origin",
            "origin_label": "Origin",
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


def add_member(client, group_id, area_id="member"):
    r = client.post(
        f"/api/map-sets/{group_id}/entries", json={"area_id": area_id, "label": "Member"}
    )
    assert r.status_code == 201, r.text
    return r.json()


def save_pose(client, entry, revision=0, tx=2.0):
    return client.put(
        f"/api/map-set-entries/{entry['id']}/pose",
        json={"tx": tx, "ty": 1, "tz": 3, "yaw_deg": 4, "revision": revision},
    )


def test_create_map_set_makes_locked_identity_origin(client):
    group = create_group(client)
    [origin] = group["entries"]
    assert origin["is_origin"]
    assert origin["freshness"] == "ok"
    assert origin["applied"]["source"] == "origin"
    assert all(origin["applied"][key] == 0 for key in ("tx", "ty", "tz", "yaw_deg"))
    listing = client.get(f"/api/buildings/{client.building_id}/map-sets").json()
    assert listing[0]["entry_count"] == 1


def test_origin_pose_cannot_be_changed(client):
    group = create_group(client)
    r = save_pose(client, group["entries"][0])
    assert r.status_code == 409
    assert r.json()["detail"] == "origin is locked"


def test_area_from_other_building_is_rejected(client):
    group = create_group(client)
    r = client.post(
        f"/api/map-sets/{group['id']}/entries", json={"area_id": "outside", "label": "Outside"}
    )
    assert r.status_code == 409


def test_area_already_member_is_rejected(client):
    group = create_group(client)
    add_member(client, group["id"])
    r = client.post(
        f"/api/map-sets/{group['id']}/entries", json={"area_id": "member", "label": "Duplicate"}
    )
    assert r.status_code == 409


def test_manual_pose_saves_and_bumps_revision(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    assert save_pose(client, entry).status_code == 200
    current = client.get(f"/api/map-sets/{group['id']}").json()["entries"][1]
    assert current["revision"] == 1
    assert [current["applied"][k] for k in ("tx", "ty", "tz", "yaw_deg")] == [2, 1, 3, 4]
    assert save_pose(client, entry, revision=1).status_code == 200
    assert len(client.get(f"/api/map-set-entries/{entry['id']}/poses").json()) == 2


def test_stale_revision_is_rejected(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    assert save_pose(client, entry, tx=2).status_code == 200
    assert save_pose(client, entry, tx=12).status_code == 409
    current = client.get(f"/api/map-sets/{group['id']}").json()["entries"][1]
    assert current["applied"]["tx"] == 2


def test_freshness_reports_version_changed_after_cli_publish(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    assert save_pose(client, entry).status_code == 200
    with Session(client.engine) as s:
        v = add_version(s, "member", 2, "candidate")
        vid = v.id
        s.commit()
        publish(s, vid)
    r = client.get(f"/api/map-sets/{group['id']}")
    assert r.status_code == 200
    assert r.json()["entries"][1]["freshness"] == "version_changed"
    with Session(client.engine) as s:
        s.delete(s.get(MapVersion, vid))
        s.commit()
    r = client.get(f"/api/map-sets/{group['id']}")
    assert r.status_code == 200
    assert r.json()["entries"][1]["freshness"] == "no_published_version"


def test_revert_restores_previous_pose(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    first = save_pose(client, entry, tx=2).json()["applied"]
    assert save_pose(client, entry, revision=1, tx=8).status_code == 200
    r = client.post(f"/api/map-set-poses/{first['id']}/revert", json={"revision": 2})
    assert r.status_code == 200
    assert r.json()["applied"]["tx"] == 2
    assert r.json()["applied"]["source"] == "revert"
    assert r.json()["revision"] == 3


def test_delete_map_set_removes_everything(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    pose = save_pose(client, entry).json()["applied"]
    with Session(client.engine) as s:
        s.add(
            MapSetRegistration(
                entry_id=entry["id"],
                map_version_id=pose["map_version_id"],
                status="done",
                result_pose_id=pose["id"],
                created_by=ADMIN,
            )
        )
        s.add(
            NavLink(
                map_set_id=group["id"],
                name="Test Stairs",
                kind="stairs",
                a_area_id="origin",
                ax=0,
                ay=0,
                az=0,
                b_area_id="member",
                bx=1,
                by=2,
                bz=3,
                created_by=ADMIN,
            )
        )
        s.commit()
    assert client.delete(f"/api/map-sets/{group['id']}", headers=JSON).status_code == 204
    with Session(client.engine) as s:
        for model in (MapSetEntry, MapSetPose, MapSetRegistration, NavLink):
            assert s.exec(select(model)).first() is None


def test_removing_entry_removes_legacy_links(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    with Session(client.engine) as s:
        ends = dict(a_area_id="origin", ax=0, ay=0, az=0, b_area_id="member", bx=1, by=2, bz=3)
        s.add(NavLink(map_set_id=group["id"], name="Old", kind="stairs", created_by=ADMIN, **ends))
        s.commit()
    assert client.delete(f"/api/map-set-entries/{entry['id']}", headers=JSON).status_code == 204
    with Session(client.engine) as s:
        assert s.exec(select(NavLink)).first() is None


def test_write_requires_json_and_admin(client):
    path = f"/api/buildings/{client.building_id}/map-sets"
    assert (
        client.post(path, content="bad", headers={"content-type": "text/plain"}).status_code == 415
    )
    client.app.dependency_overrides[auth.current_user] = lambda: "user@example.test"
    assert client.post(path, json={}).status_code == 403


def test_pose_history_includes_applied_at(client):
    from datetime import datetime, timedelta

    group = create_group(client)
    entry = add_member(client, group["id"])
    saved = save_pose(client, entry)
    assert saved.status_code == 200, saved.text
    applied = saved.json()["applied"]
    with Session(client.engine) as s:
        s.add(
            MapSetPose(
                entry_id=entry["id"],
                map_version_id=applied["map_version_id"],
                align_hash="synthetic",
                tx=0,
                ty=0,
                tz=0,
                yaw_deg=0,
                source="registration",
                status="proposed",
                created_by=ADMIN,
            )
        )
        s.commit()

    response = client.get(f"/api/map-set-entries/{entry['id']}/poses")
    assert response.status_code == 200, response.text
    history = {row["status"]: row for row in response.json()}
    assert datetime.fromisoformat(history["applied"]["applied_at"]).utcoffset() == timedelta(0)
    assert history["proposed"]["applied_at"] is None


def test_area_map_set_reports_membership(client):
    group = create_group(client)
    member = add_member(client, group["id"])
    common = {key: group[key] for key in ("id", "slug", "name")}
    for area, entry, is_origin in (
        ("origin", group["entries"][0], True),
        ("member", member, False),
    ):
        response = client.get(f"/api/areas/{area}/map-set")
        assert response.status_code == 200, response.text
        assert response.json() == {**common, "entry_id": entry["id"], "is_origin": is_origin}
    outside = client.get("/api/areas/outside/map-set")
    assert outside.status_code == 200 and outside.json() is None
    assert client.get("/api/areas/missing/map-set").status_code == 404


def test_mapset_assets_use_each_published_version_without_switching_service(
    client, tmp_path, monkeypatch
):
    from hashlib import sha256

    from server.db import NavBake, NavObject, PublishedGraph, Room

    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path))
    group = create_group(client)
    member = add_member(client, group["id"])
    served = object()
    client.app.state.area_id = "origin"
    client.app.state.map_version = 1
    client.app.state.localizer = served
    grid = {"cell_m": 0.2, "origin": [1, 2], "width": 1, "height": 1, "bits": "AQ=="}
    content = {"origin": b"glb origin", "member": b"glb member"}
    with Session(client.engine) as s:
        version = add_version(s, "member", 2, "candidate")
        version_id = version.id
        publish(s, version_id, by=ADMIN)
        for area_id, data in content.items():
            row = s.exec(
                select(MapVersion).where(
                    MapVersion.area_id == area_id, MapVersion.status == "published"
                )
            ).one()
            folder = tmp_path / area_id / str(row.version)
            folder.mkdir(parents=True)
            (folder / "mesh.glb").write_bytes(data)
            row.path = str(folder)
            s.add(row)
        s.add(PublishedGraph(area_id="member", graph={}, walkable=grid, published_by=ADMIN))
        s.add(Room(area_id="member", name="Test room", x=1, y=2, created_by=ADMIN))
        s.add(
            NavObject(
                area_id="member",
                name="Test obstacle",
                shape="box",
                role="obstacle",
                cx=1,
                cy=2,
                cz=3,
                sx=1,
                sy=1,
                sz=1,
                yaw_deg=0,
                created_by=ADMIN,
            )
        )
        digest = sha256(content["member"]).hexdigest()
        s.add(
            NavBake(
                area_id="member",
                grid=grid,
                nav_revision=0,
                mesh_sha256=digest,
                settings={},
                recast_version="synthetic",
                floor_z=3.5,
                baked_by=ADMIN,
            )
        )
        s.commit()

    for entry in (group["entries"][0], member):
        area_id = entry["area_id"]
        url = f"/api/map-set-entries/{entry['id']}"
        metadata = client.get(f"{url}/assets")
        assert metadata.status_code == 200, metadata.text
        body = metadata.json()
        sha = sha256(content[area_id]).hexdigest()
        assert body["mesh"] == {"available": True, "sha256": sha}
        if area_id == "member":
            assert body["map_version_id"] == version_id
            assert body["floor_z"] == 3.5
            assert body["walkable"] == grid
            assert [r["name"] for r in body["rooms"]] == ["Test room"]
            assert [o["name"] for o in body["objects"]] == ["Test obstacle"]
        mesh_url = f"{url}/mesh.glb?version_id={body['map_version_id']}&sha={sha}"
        mesh = client.get(mesh_url)
        assert mesh.status_code == 200, mesh.text
        assert mesh.content == content[area_id]
        assert mesh.headers["etag"] == f'"{sha}"'
        assert client.get(mesh_url, headers={"If-None-Match": f'"{sha}"'}).status_code == 304

    assert (
        client.get(f"/api/map-set-entries/{member['id']}/mesh.glb?version_id=1").status_code == 404
    )
    assert client.app.state.area_id == "origin"
    assert client.app.state.map_version == 1
    assert client.app.state.localizer is served


def test_mapset_assets_keep_member_without_mesh_and_reject_outside_maps(
    client, tmp_path, monkeypatch
):
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path / "maps"))
    group = create_group(client)
    member = add_member(client, group["id"])
    version_id = member["published_version"]["id"]
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "mesh.glb").write_bytes(b"not a permitted mesh")
    with Session(client.engine) as s:
        version = s.get(MapVersion, version_id)
        version.path = str(outside)
        s.commit()

    url = f"/api/map-set-entries/{member['id']}"
    result = client.get(f"{url}/assets")
    assert result.status_code == 200, result.text
    assert result.json()["mesh"] == {"available": False, "sha256": None}
    assert client.get(f"{url}/mesh.glb?version_id={version_id}").status_code == 404


def test_preview_unknown_map_set_is_404(client):
    response = client.get("/api/map-sets/999/nav")
    assert response.status_code == 404
    assert response.json()["detail"] == "map set not found"
