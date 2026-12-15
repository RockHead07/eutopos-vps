"""Draf dan terbitan dalam kerangka M, hanya dengan masukan sintetis."""

from uuid import UUID

import pytest
from sqlmodel import Session, select

from server import auth, db
from server.app import app
from tests.test_mapset_api import ADMIN, add_member
from tests.test_mapset_api import client as client
from tests.test_mapset_grid import rect
from tests.test_mapset_nav import _seed_nav, _set_pose
from tests.test_mapset_nav import nav_env as nav_env
from tests.test_mapset_serving import change_alignment
from tests.test_mapset_serving import maps as maps
from tests.test_occluder import write_occluder_mesh

URL = "/api/map-sets/1/content"
A, B, C, D, E, F = (str(UUID(int=i)) for i in range(1, 7))


@pytest.fixture
def building(nav_env, tmp_path, monkeypatch):
    _, api, c, state = nav_env
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path))
    c.app.include_router(app.router)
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
