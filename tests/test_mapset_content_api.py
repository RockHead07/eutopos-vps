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
