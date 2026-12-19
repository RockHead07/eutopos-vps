"""Draf dan terbitan dalam kerangka M, hanya dengan masukan sintetis."""

from uuid import UUID

import pytest
from fastapi import APIRouter
from sqlmodel import Session, select
from starlette.routing import Mount

from server import auth, db, mapset_registration
from server.app import app
from tests.test_mapset_api import ADMIN, JSON, add_member
from tests.test_mapset_api import client as client
from tests.test_mapset_grid import rect
from tests.test_mapset_nav import _seed_nav, _set_pose
from tests.test_mapset_nav import nav_env as nav_env
from tests.test_mapset_registration import RELATION, FakeLocalizer, fake_frames, registered
from tests.test_mapset_serving import change_alignment
from tests.test_mapset_serving import maps as maps
from tests.test_occluder import write_occluder_mesh

URL = "/api/map-sets/1/content"
A, B, C, D, E, F = (str(UUID(int=i)) for i in range(1, 7))


@pytest.fixture
def building(nav_env, tmp_path, monkeypatch):
    _, api, c, state = nav_env
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path))
    # Dashboard hasil build dipasang di "/" bila web/out ada, misalnya di image Docker.
    c.app.include_router(APIRouter(routes=[r for r in app.routes if not isinstance(r, Mount)]))
    third = add_member(c, 1, "third")
    _set_pose(c, third, revision=0, tz=4)
    _seed_nav(c.engine, "third", rect(4, 1), [])
    for area in ("origin", "member", "third"):
        write_occluder_mesh(tmp_path / area)
    assert state.refresh()
    api.state.map_set = state.map_set
    return c


def setup_body():
    return {
        "revision": 0,
        "floors": [
            dict(id=A, name="A", order_index=1, entry_ids=[1, 2]),
            dict(id=B, name="B", order_index=0, entry_ids=[3]),
        ],
    }


def setup(c):
    r = c.post(URL + "/setup", json=setup_body())
    assert r.status_code == 200, r.text
    return r.json()


def old_rows(c):
    with Session(c.engine) as s:
        return [
            [v.model_dump() for v in s.exec(select(cls))]
            for cls in (db.Room, db.NavObject, db.PublishedGraph)
        ]


def room(area, name, x, y):
    return db.Room(area_id=area, name=name, x=x, y=y, created_by=ADMIN)


def old_object():
    return db.NavObject(
        area_id="member",
        name="Box",
        shape="box",
        role="ignore",
        cx=3.55,
        cy=0.45,
        cz=1,
        sx=1,
        sy=2,
        sz=3,
        yaw_deg=120,
        created_by=ADMIN,
    )


def test_content_proposal_is_read_only(building):
    c = building
    r = c.get(URL)
    assert r.status_code == 200
    body = r.json()
    assert not body["managed"] and body["revision"] == 0 and body["floors"] == []
    assert [(f["entry_ids"], f["floor_z"]) for f in body["setup"]["floors"]] == [
        ([1, 2], 0),
        ([3], 4),
    ]
    assert all(m["usable"] and m["mesh_sha256"] for m in body["members"])
    with Session(c.engine) as s:
        s.delete(s.get(db.NavBake, "member"))
        s.commit()
    assert c.get(URL).json()["setup"]["unplaced"] == [2]
    with Session(c.engine) as s:
        assert not s.exec(select(db.MapSetFloor)).all()
        assert all(e.floor_id is None for e in s.exec(select(db.MapSetEntry)))


@pytest.mark.parametrize("distance", [0.6, 5])
def test_setup_import_in_m(building, distance):
    c = building
    with Session(c.engine) as s:
        s.add_all(
            [
                room("origin", "Lift", 3.55 + distance, 3.55),
                room("member", "lift", 3.55, 0.45),
                room("member", "Lab", 3.55, 0.45),
                room("member", "Invalid", float("inf"), 0),
                old_object(),
            ]
        )
        s.commit()
    old = old_rows(c)
    assert c.get(URL).json()["setup"]["counts"] == {"pois": 4, "objects": 1}
    result = setup(c)
    assert result["managed"] and result["revision"] == 1 and result["setup"] is None
    assert old_rows(c) == old
    item = result["import"]["2"]
    assert item["skipped"][0]["name"] == "Invalid"
    names = {p["name"]: p for p in result["pois"]}
    assert [names["Lab"][k] for k in ("x", "y")] == pytest.approx([3.55, 3.55])
    assert result["objects"][0]["center"] == pytest.approx([3.55, 3.55, 1])
    assert result["objects"][0]["yaw_deg"] == -150
    if distance < 1:
        assert set(names) == {"Lab", "Lift"} and item["merged"] == ["lift"]
    else:
        assert set(names) == {"Lab", "Lift", "lift 2"}
        assert item["renamed"] == [{"from": "lift", "to": "lift 2"}]
    r = c.post(URL + "/setup", json=setup_body())
    assert r.status_code == 409 and r.json()["detail"] == "content already set up"


def test_setup_rejects_invalid_members_and_non_admin(building):
    c = building
    other = other_group(c)
    for entry in (1, other):
        data = setup_body()
        data["floors"][1]["entry_ids"].append(entry)
        assert c.post(URL + "/setup", json=data).status_code == 422
    assert c.post(URL + "/setup", content="{}").status_code == 415
    c.app.dependency_overrides[auth.current_user] = lambda: "reader"
    assert c.post(URL + "/setup", json=setup_body()).status_code == 403
    assert c.get(URL).json()["revision"] == 0


def other_group(c):
    with Session(c.engine) as s:
        group = db.MapSet(
            building_id=s.get(db.Area, "outside").building_id,
            slug="other",
            name="Other",
            origin_area_id="outside",
            created_by=ADMIN,
        )
        s.add(group)
        s.flush()
        entry = db.MapSetEntry(map_set_id=group.id, area_id="outside", label="Other")
        s.add(entry)
        s.commit()
        return entry.id


def test_setup_skips_stale_pose(building):
    c = building
    change_alignment(c.engine)
    with Session(c.engine) as s:
        s.add(old_object())
        s.commit()
    body = setup(c)
    member = body["members"][1]
    assert member["floor_id"] == A and not member["usable"]
    assert not body["objects"]
    assert body["import"]["2"]["skipped"][0]["reason"] == member["reason"]


def put(key=C, name="Lab", floor=A, **extra):
    return dict(
        op="put", kind="poi", id=key, value=dict(floor_id=floor, name=name, x=0.5, y=0.5, **extra)
    )


def remove(key, kind="poi"):
    return dict(op="delete", kind=kind, id=key)


def assign(entry, floor, **extra):
    return dict(op="assign", entry_id=entry, floor_id=floor, **extra)


def ops(c, *items, rev=1):
    return c.post(URL + "/ops", json=dict(revision=rev, ops=items))


def test_ops_replace_delete_restore(building):
    c = building
    assert ops(c, put()).status_code == 409
    setup(c)
    assert ops(c).status_code == 422
    assert ops(c, *[put()] * 201).status_code == 422
    assert ops(c, put(category="lab"), put(name="A")).json() == {"revision": 2}
    assert c.get(URL).json()["pois"][0]["category"] == "other"
    assert ops(c, remove(C), rev=2).json() == {"revision": 3}
    assert ops(c, put(), rev=3).json() == {"revision": 4}
    assert c.get(URL).json()["pois"][0]["id"] == C


def test_ops_rollback_and_stale_revision(building):
    c = building
    setup(c)
    r = ops(c, put(), put(D, "Bad", category="bad"))
    assert r.status_code == 422 and "ops[1]" in r.json()["detail"]
    data = c.get(URL).json()
    assert data["revision"] == 1 and not data["pois"]
    r = ops(c, put(), rev=0)
    assert r.status_code == 409 and r.json()["detail"] == "stale revision"


def test_ops_concurrent_sessions(building):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    c = building
    setup(c)
    start = Barrier(2)

    def write(key):
        start.wait(timeout=5)
        return ops(c, put(key, key)).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(write, [C, D], timeout=15)) == [200, 409]
    data = c.get(URL).json()
    assert len(data["pois"]) == 1 and data["revision"] == 2


def test_ops_final_names_only(building):
    c = building
    setup(c)
    assert ops(c, put(), put(D, "LAB")).status_code == 409
    assert ops(c, put(), put(D, "B"), put(E, "LAB", B)).status_code == 200
    assert ops(c, put(C, "B"), put(D, "Lab"), rev=2).status_code == 200
    assert {p["id"]: p["name"] for p in c.get(URL).json()["pois"]} == {C: "B", D: "Lab", E: "LAB"}


def box(floor=B):
    return dict(
        op="put",
        id=F,
        kind="object",
        value=dict(
            floor_id=floor,
            name="Box",
            role="ignore",
            shape="box",
            center=[4, 0.33, 1],
            size=[1, 1, 3],
            yaw_deg=90,
        ),
    )


def test_ops_floor_guards_and_assignment(building):
    c = building
    setup(c)
    drop = remove(B, "floor")
    assert ops(c, drop).status_code == 409
    assert ops(c, assign(3, None), put(floor=B), drop).status_code == 409
    assert ops(c, assign(3, None), box(), drop).status_code == 409
    assert ops(c, assign(3, None), drop).status_code == 200
    assert ops(c, assign(1, None), assign(2, None), remove(A, "floor"), rev=2).status_code == 409
    with Session(c.engine) as s:
        s.add(room("third", "Old", 1, 2))
        s.commit()
    assert (
        ops(
            c, assign(3, A, import_content=True), assign(3, A, import_content=True), rev=2
        ).status_code
        == 200
    )
    assert len(c.get(URL).json()["pois"]) == 1


def test_ops_other_set_hidden(building):
    c = building
    setup(c)
    key = other_group(c)
    data = setup_body()
    data["floors"] = [dict(id=E, name="Other", order_index=0, entry_ids=[key])]
    assert c.post("/api/map-sets/2/content/setup", json=data).status_code == 200
    for op in [
        assign(key, A),
        assign(2, E),
        put(floor=E),
        remove(E, "floor"),
        dict(op="put", kind="floor", id=E, value={"name": "X", "order_index": 0}),
    ]:
        assert ops(c, op).status_code == 404


def draft(c):
    from server import walkable

    data = c.get(URL).json()
    floors = []
    for f in data["floors"]:
        members = [
            {k: m[k] for k in ("entry_id", "version_id", "pose_id", "mesh_sha256", "floor_z")}
            for m in data["members"]
            if m["floor_id"] == f["id"] and m["usable"]
        ]
        floors.append(
            dict(
                floor_id=f["id"],
                floor_z=members[0]["floor_z"] if members else None,
                grid=walkable.encode(rect(1, 1)) if members else None,
                members=members,
            )
        )
    return dict(revision=data["revision"], floors=floors)


def publish(c, data=None):
    r = c.post(URL + "/publish", json=data or draft(c))
    assert r.status_code == 200, r.text
    return r.json()


def test_publish_history(building):
    c = building
    setup(c)
    data = draft(c)
    for i in range(1, 22):
        info = publish(c, data)["publication"]
        assert info["id"] == i and info["active"]
        if i in (1, 2, 21):
            rows = c.get(URL).json()["publications"]
            assert [p["id"] for p in rows] == list(range(i, max(0, i - 20), -1))
            assert [p["id"] for p in rows if p["active"]] == [i]


def test_publish_changed_inputs_keeps_active(building, tmp_path):
    c = building
    setup(c)
    first = publish(c)["publication"]
    for key, value in [
        ("version_id", 99),
        ("pose_id", 99),
        ("mesh_sha256", "wrong"),
        ("floor_z", 1),
    ]:
        data = draft(c)
        data["floors"][1]["members"][0][key] = value
        r = c.post(URL + "/publish", json=data)
        assert r.status_code == 409 and r.json()["detail"] == "map inputs changed"
    data = draft(c)
    data["floors"][1]["members"].pop()
    assert c.post(URL + "/publish", json=data).status_code == 409
    data = draft(c)
    assert c.post(URL + "/check", json=data).status_code == 200
    write_occluder_mesh(tmp_path / "member", offset=1)
    assert c.post(URL + "/publish", json=data).status_code == 409
    data = draft(c)
    _set_pose(c, {"id": 2}, revision=2, tx=8)
    assert c.post(URL + "/publish", json=data).status_code == 409
    assert c.get(URL).json()["publications"] == [first]


def test_publish_grid_and_blockers(building):
    from server import walkable

    c = building
    setup(c)
    data = draft(c)
    for origin in [[0], [10**400, 0], [1e200, 0]]:
        data["floors"][0]["grid"]["origin"] = origin
        assert c.post(URL + "/publish", json=data).status_code == 422
    grid = rect(2, 1)
    grid.cells[:] = False
    data["floors"][0]["grid"] = walkable.encode(grid)
    check = c.post(URL + "/check", json=data).json()
    assert check["blocking"] == [dict(kind="no_walkable", floor_id=B)]
    r = c.post(URL + "/publish", json=data)
    assert r.status_code == 409 and r.json() == dict(
        detail="content cannot be published", blocking=check["blocking"]
    )
    assert not c.get(URL).json()["publications"]


def test_publish_warnings_and_check_read_only(building):
    from server import walkable

    c = building
    setup(c)
    change_alignment(c.engine)
    poi = put()
    poi["value"]["x"] = 10
    assert ops(c, assign(3, None), poi).status_code == 200
    before = c.get(URL).json()
    data = draft(c)
    assert not data["floors"][0]["grid"]
    grid = rect(4, 1)
    grid.cells[:, 20:30] = False
    data["floors"][1]["grid"] = walkable.encode(grid)
    check = c.post(URL + "/check", json=data).json()
    assert c.get(URL).json() == before
    assert not check["blocking"]
    assert {v["kind"] for v in check["warnings"]} == {
        "empty_floor",
        "island",
        "target_far",
        "target_disconnected",
        "member_skipped",
        "member_unplaced",
    }
    assert next(v for v in check["warnings"] if v["kind"] == "member_skipped")["reason"]
    assert publish(c, data)["warnings"] == check["warnings"]


def test_publish_revert_isolated(building):
    c = building
    setup(c)
    first = publish(c)["publication"]
    assert ops(c, put()).status_code == 200
    publish(c)
    key = other_group(c)
    with Session(c.engine) as s:
        s.add(
            db.MapSetPublication(
                map_set_id=s.get(db.MapSetEntry, key).map_set_id,
                content_revision=1,
                payload={},
                published_by=ADMIN,
                active=True,
            )
        )
        s.commit()
    for rev, pid, status in [(1, 1, 409), (2, 3, 404), (2, 1, 200)]:
        assert (
            c.post(URL + "/revert", json=dict(revision=rev, publication_id=pid)).status_code
            == status
        )
    data = c.get(URL).json()
    assert data["revision"] == 2 and data["pois"][0]["id"] == C
    assert [p for p in data["publications"] if p["active"]] == [first]


def test_publish_delete_content(building):
    c = building
    with Session(c.engine) as s:
        s.add_all([room("member", "Lab", 0, 1), old_object()])
        s.commit()
    before = old_rows(c)
    setup(c)
    publish(c)
    c.app.dependency_overrides[auth.current_user] = lambda: "reader"
    assert c.request("DELETE", URL, json={"revision": 1}).status_code == 403
    c.app.dependency_overrides[auth.current_user] = lambda: ADMIN
    assert c.request("DELETE", URL, json={"revision": 1}).status_code == 204
    after = c.get(URL).json()
    assert not after["managed"] and after["revision"] == 2
    assert not any(after[k] for k in ("floors", "pois", "objects", "publications"))
    assert all(m["floor_id"] is None for m in after["members"])
    assert old_rows(c) == before


def test_publish_new_mesh_ignores_stale_bake_height(building, tmp_path):
    c = building
    setup(c)
    previous = draft(c)
    old_sha = previous["floors"][1]["members"][0]["mesh_sha256"]
    with Session(c.engine) as s:
        s.get(db.NavBake, "origin").mesh_sha256 = old_sha
        s.commit()
    first = publish(c, previous)["publication"]
    write_occluder_mesh(tmp_path / "origin", offset=3)
    assert c.post(URL + "/publish", json=previous).status_code == 409
    assert c.get(URL).json()["publications"] == [first]

    fresh = draft(c)
    floor = fresh["floors"][1]
    assert floor["members"][0]["mesh_sha256"] != old_sha
    floor["members"][0]["floor_z"] = floor["floor_z"] = 0.25
    assert c.post(URL + "/check", json=fresh).status_code == 200
    assert publish(c, fresh)["publication"]["id"] != first["id"]
    assert c.get(URL).json()["members"][0]["floor_z"] is None


def test_setup_merges_near_renamed_poi(building):
    c = building
    _set_pose(c, {"id": 3}, revision=1)
    with Session(c.engine) as s:
        # Dalam M ketiganya di x = 0, 5, dan 5,6.
        s.add_all(
            [
                room("origin", "Lift", 0, 0),
                room("member", "Lift", 0, -1),
                room("third", "lift", 5.6, 0),
            ]
        )
        s.commit()
    body = setup_body()
    body["floors"][0]["entry_ids"].append(3)
    body["floors"][1]["entry_ids"] = []
    data = c.post(URL + "/setup", json=body).json()
    assert sorted(p["name"] for p in data["pois"]) == ["Lift", "Lift 2"]
    assert data["import"]["3"]["merged"] == ["lift"]


def prepare_third(c, *, split=False):
    setup(c)
    assert c.delete("/api/map-set-entries/3", headers=JSON).status_code == 204
    if split:
        assert ops(c, assign(2, B)).status_code == 200
    return c.get(URL).json()["revision"]


def add_third(c, **data):
    return c.post("/api/map-sets/1/entries", json=dict(area_id="third", label="Third", **data))


def test_add_entry_on_empty_floor(building):
    c = building
    revision = prepare_third(c)
    r = add_third(c, floor_id=B)
    assert r.status_code == 201
    assert r.json()["registration"] is None
    detail = c.get(URL).json()
    assert next(m for m in detail["members"] if m["area_id"] == "third")["floor_id"] == B
    assert detail["revision"] == revision + 1


def target_areas(c, monkeypatch, **data):
    monkeypatch.setattr(mapset_registration, "read_map_frames", fake_frames)
    row, _ = registered(
        c, add_third(c, **data).json(), loader=lambda *a, **kw: FakeLocalizer(RELATION)
    )
    assert row.status == "done"
    return [item["target_area_id"] for item in row.summary["per_target"]]


def test_add_entry_registers_on_its_floor(building, monkeypatch):
    prepare_third(building, split=True)
    assert target_areas(building, monkeypatch, floor_id=A) == ["origin"]


def test_add_entry_without_floor_tries_all(building, monkeypatch):
    revision = prepare_third(building, split=True)
    assert target_areas(building, monkeypatch) == ["origin", "member"]
    assert building.get(URL).json()["revision"] == revision


def test_add_entry_rejects_unknown_floor(building):
    c = building
    prepare_third(c)
    key = other_group(c)
    data = setup_body()
    data["floors"] = [dict(id=E, name="Other", order_index=0, entry_ids=[key])]
    assert c.post("/api/map-sets/2/content/setup", json=data).status_code == 200
    for floor in (str(UUID(int=999)), E):
        assert add_third(c, floor_id=floor).status_code == 404
        assert all(m["area_id"] != "third" for m in c.get(URL).json()["members"])


def test_register_alone_on_floor(building):
    c = building
    setup(c)
    with Session(c.engine) as s:
        ids = s.exec(select(db.MapSetRegistration.id)).all()
    r = c.post("/api/map-set-entries/3/register", json={})
    assert r.status_code == 409 and r.json()["detail"] == "no_same_floor_target"
    with Session(c.engine) as s:
        assert s.exec(select(db.MapSetRegistration.id)).all() == ids


def test_queued_registration_without_floor_mate(building, monkeypatch):
    c = building
    third = c.get("/api/map-sets/1").json()["entries"][2]
    assert third["registration"]["status"] == "queued"
    setup(c)
    monkeypatch.setattr(
        mapset_registration, "read_map_frames", lambda *a, **kw: pytest.fail("read frames")
    )
    row, pose = registered(c, third, loader=None)
    assert row.status == "failed" and row.error == "no_same_floor_target"
    assert pose is None


def stored_proposal(c):
    with Session(c.engine) as s:
        applied = s.exec(
            select(db.MapSetPose).where(
                db.MapSetPose.entry_id == 3, db.MapSetPose.status == "applied"
            )
        ).one()
        pose = db.MapSetPose(
            entry_id=3,
            map_version_id=applied.map_version_id,
            align_hash=applied.align_hash,
            tx=0,
            ty=0,
            tz=0,
            yaw_deg=0,
            status="proposed",
            source="registration",
            stats={"reference_entry_id": 1},
            created_by=ADMIN,
        )
        s.add(pose)
        s.commit()
        return f"/api/map-set-poses/{pose.id}/apply"


def test_apply_rejects_other_floor_proposal(building):
    c = building
    setup(c)
    url = stored_proposal(c)
    before = c.get("/api/map-sets/1").json()["entries"][2]
    body = {"revision": before["revision"]}
    r = c.post(url, json=body)
    assert r.status_code == 409 and r.json()["detail"] == "proposal is from another floor"
    assert c.get("/api/map-sets/1").json()["entries"][2]["applied"] == before["applied"]
    assert ops(c, assign(3, A)).status_code == 200
    assert c.post(url, json=body).status_code == 200


def test_apply_without_floor_is_unchanged(building):
    c = building
    setup(c)
    assert ops(c, assign(3, None)).status_code == 200
    assert c.post(stored_proposal(c), json={"revision": 1}).status_code == 200


def test_featured_preserved_for_legacy_put(building):
    c = building
    setup(c)
    assert ops(c, put(category="lab", aliases=["L"], featured=True)).status_code == 200
    assert c.get(URL).json()["pois"][0]["featured"] is True
    assert ops(c, put(name="Renamed", category="lab"), rev=2).status_code == 200
    assert c.get(URL).json()["pois"][0]["featured"] is True
    assert ops(c, put(featured=False), rev=3).status_code == 200
    assert c.get(URL).json()["pois"][0]["featured"] is False


@pytest.mark.parametrize("bad", [None, 0, 1, "true", "false", [], {}])
def test_featured_default_and_validation(building, bad):
    c = building
    setup(c)
    assert ops(c, put(category="lab")).status_code == 200
    before = c.get(URL).json()
    assert before["pois"][0]["featured"] is False
    r = ops(c, put(name="Valid", category="lab"), put(D, "Bad", featured=bad), rev=2)
    assert r.status_code == 422 and "ops[1]" in r.json()["detail"]
    after = c.get(URL).json()
    assert after["revision"] == 2
    assert after["pois"] == before["pois"]


def test_featured_admin_and_revision(building):
    c = building
    setup(c)
    assert ops(c, put(category="lab", featured=True)).status_code == 200
    # Revisi lama ditolak 409 tanpa mengubah draf.
    stale = ops(c, put(category="lab", featured=False), rev=1)
    assert stale.status_code == 409 and stale.json()["detail"] == "stale revision"
    assert c.get(URL).json()["pois"][0]["featured"] is True
    # Pembaca non-admin ditolak 403 tanpa mengubah draf.
    c.app.dependency_overrides[auth.current_user] = lambda: "reader"
    forbidden = ops(c, put(category="lab", featured=False), rev=2)
    assert forbidden.status_code == 403
    assert c.get(URL).json()["pois"][0]["featured"] is True
    assert c.get(URL).json()["revision"] == 2
