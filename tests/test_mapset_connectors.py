"""Penghubung lantai pada draf, terbitan dan navigasi sintetis."""

import math
from types import SimpleNamespace

import pytest
from sqlmodel import Session, select

from server import auth, db
from server.mapset_content import clean_connector, connector_issues
from tests.test_mapset_content_api import (
    JSON,
    URL,
    A,
    B,
    C,
    D,
    E,
    F,
    draft,
    ops,
    other_group,
    publish,
    remove,
    setup,
    setup_body,
)
from tests.test_mapset_content_api import building as building
from tests.test_mapset_content_api import client as client
from tests.test_mapset_content_api import maps as maps
from tests.test_mapset_content_api import nav_env as nav_env
from tests.test_mapset_grid import rect

GUIDANCE = "/api/map-sets/1/stair-guidance"


def stop(floor, x=1.0, y=0.5):
    return dict(floor_id=floor, x=x, y=y, z=None)


def landing(x, y, z):
    return dict(floor_id=None, x=x, y=y, z=z)


def stairs():
    return dict(
        name="Tangga 1",
        kind="stairs",
        points=[
            stop(A),
            landing(1.0, 4.0, 2.0),
            landing(2.5, 4.0, 2.0),
            stop(B, 2.5),
        ],
    )


def put(key=C, **values):
    return dict(op="put", kind="connector", id=key, value={**stairs(), **values})


def empty_floor():
    return dict(op="put", kind="floor", id=D, value=dict(name="D", order_index=2))


def test_clean_connector_rules():
    value = stairs()
    assert clean_connector({**value, "name": "  Tangga 1 "}) == value
    a, p, q, b = value["points"]
    for invalid in (
        dict(points=[a]),
        dict(points=[a, *[landing(i, 1, 2) for i in range(19)], b]),
        dict(kind="other"),
        dict(points=[a, stop(A, 3)]),
        dict(points=[a, stop(D), b]),
        dict(points=[p, b]),
        dict(points=[a, q]),
        dict(kind="elevator"),
        dict(kind="elevator", points=[a, b, stop(A, 3)]),
        dict(points=[a, {**b, "z": 4}]),
        dict(points=[a, {**p, "z": None}, b]),
        dict(points=[stop(A, math.nan), b]),
        dict(points=[a, landing(1, 2, True), b]),
        dict(points=[a, p, p, b]),
    ):
        with pytest.raises(ValueError):
            clean_connector({**value, **invalid})


def test_connector_draft_round_trip(building):
    c = building
    setup(c)
    assert ops(c, put()).json() == {"revision": 2}
    data = c.get(URL).json()
    assert data["revision"] == 2 and data["connectors"] == [dict(id=C, **stairs())]
    assert ops(c, remove(C, "connector"), rev=2).status_code == 200
    assert c.get(URL).json()["connectors"] == []
    key = other_group(c)
    body = setup_body()
    body["floors"] = [dict(id=E, name="Other", order_index=0, entry_ids=[key])]
    assert c.post("/api/map-sets/2/content/setup", json=body).status_code == 200
    for floor in (E, F):
        assert ops(c, put(points=[stop(A), stop(floor)]), rev=3).status_code == 404
        data = c.get(URL).json()
        assert data["connectors"] == [] and data["revision"] == 3


def test_floor_used_by_connector_cannot_be_deleted(building):
    c = building
    setup(c)
    assert ops(c, empty_floor(), put(points=[stop(A), stop(D)])).status_code == 200
    for rev in (2, 3):
        r = ops(c, remove(D, "floor"), rev=rev)
        assert r.status_code == 409 and r.json()["detail"] == "floor still in use"
        if rev == 2:
            lift = put(kind="elevator", points=[stop(A), stop(D), stop(B)])
            assert ops(c, lift, rev=2).status_code == 200
    assert ops(c, remove(C, "connector"), remove(D, "floor"), rev=3).status_code == 200


def published(c):
    with Session(c.engine) as s:
        return s.exec(select(db.MapSetPublication).where(db.MapSetPublication.active)).one().payload


def test_publish_resolves_stop_heights(building, nav_env):
    c = building
    setup(c)
    assert ops(c, put()).status_code == 200
    publish(c)
    expected = dict(id=C, **stairs())
    expected["points"][0]["z"] = 0.0
    expected["points"][-1]["z"] = 4.0
    assert published(c)["connectors"] == [expected]
    assert c.get(URL).json()["connectors"] == [dict(id=C, **stairs())]
    assert nav_env[0].get("/v2/nav").json()["connectors"] == [expected]


def test_old_publication_reads_as_empty(building, nav_env):
    c = building
    setup(c)
    key = publish(c)["publication"]["id"]
    with Session(c.engine) as s:
        row = s.get(db.MapSetPublication, key)
        row.payload = {k: v for k, v in row.payload.items() if k != "connectors"}
        s.commit()
    assert nav_env[0].get("/v2/nav").json()["connectors"] == []


def test_connector_warnings(building):
    c = building
    setup(c)

    def check(points, kind="stairs"):
        revision = c.get(URL).json()["revision"]
        assert ops(c, put(points=points, kind=kind), rev=revision).status_code == 200
        result = c.post(URL + "/check", json=draft(c)).json()
        assert result["blocking"] == []
        return [w for w in result["warnings"] if w["kind"].startswith("connector_")]

    def warning(kind, x, y, floor=A, **extra):
        return dict(
            kind="connector_" + kind,
            name="Tangga 1",
            connector_id=C,
            floor_id=floor,
            x=x,
            y=y,
            **extra,
        )

    assert ops(c, empty_floor()).status_code == 200
    assert check([stop(A, 9), stop(D)]) == [warning("floor_empty", 1, 0.5, D)]
    floors = [
        SimpleNamespace(floor=SimpleNamespace(id=k), floor_z=z, grid=rect(1, 1))
        for k, z in [(A, 0), (B, None)]
    ]
    members = [dict(floor_id=k, usable=True) for k in (A, B)]
    assert connector_issues(floors, [dict(id=C, **stairs())], members) == (
        [],
        [warning("floor_empty", 2.5, 0.5, B)],
    )
    for z in (4.02, 4.0):
        warnings = check([stop(A), landing(1, 5.5, z), stop(B)])
        assert [w for w in warnings if w["kind"] == "connector_height_order"] == (
            [warning("height_order", 1, 5.5)] if z > 4 else []
        )
    assert check([stop(A, 1.6), stop(B)], "elevator") == [warning("off_walkable", 1.6, 0.5)]
    assert check([stop(A, 1.4), stop(B)], "elevator") == []
    for angle in (14, 15, 45, 46):
        x = 1 + 2 / math.tan(math.radians(angle))
        result = check([stop(A), landing(x, 0.5, 2), landing(4, 0.5, 2), stop(B)])
        expected = [warning("slope", 1, 0.5, slope_deg=float(angle))] if angle in (14, 46) else []
        assert result == expected


def test_unusable_connectors_are_not_published(building):
    c = building
    setup(c)
    assert (
        ops(
            c,
            empty_floor(),
            put(points=[stop(A), stop(D)]),
            put(E, points=[stop(A), landing(1, 5.5, 4.02), stop(B)]),
            put(F, points=[stop(A, 1.6), stop(B)]),
        ).status_code
        == 200
    )
    result = publish(c)
    kinds = {w["kind"] for w in result["warnings"]}
    assert {
        "connector_floor_empty",
        "connector_height_order",
        "connector_slope",
        "connector_off_walkable",
    } <= kinds
    assert [x["id"] for x in published(c)["connectors"]] == [F]


def test_stair_guidance_is_live(building, nav_env):
    c, nav = building, nav_env[0]
    setup(c)
    assert c.get(URL).json()["stair_guidance"] == "text"
    first = publish(c)["publication"]["id"]
    publish(c)
    before = nav.get("/v2/nav")
    assert before.json()["stair_guidance"] == "text"
    assert c.put(GUIDANCE, json={"mode": "arrows"}).json() == {"stair_guidance": "arrows"}
    data = c.get(URL).json()
    assert data["revision"] == 1 and data["stair_guidance"] == "arrows"
    after = nav.get("/v2/nav")
    assert after.json()["stair_guidance"] == "arrows"
    assert before.headers["etag"] != after.headers["etag"]
    assert "stair_guidance" not in published(c)
    assert c.post(URL + "/revert", json=dict(revision=1, publication_id=first)).status_code == 200
    assert nav.get("/v2/nav").json()["stair_guidance"] == "arrows"
    assert c.request("DELETE", URL, json={"revision": 1}).status_code == 204
    assert c.get(URL).json()["stair_guidance"] == "text"
    assert nav.get("/v2/nav").json()["stair_guidance"] == "text"


def test_stair_guidance_rules(building):
    c = building
    assert c.put(GUIDANCE, json={"mode": "arrows"}).status_code == 409
    setup(c)
    assert c.put(GUIDANCE, json={"mode": "other"}).status_code == 422
    c.app.dependency_overrides[auth.current_user] = lambda: "reader"
    assert c.put(GUIDANCE, json={"mode": "arrows"}).status_code == 403


def test_clear_and_delete_remove_connectors(building):
    c = building
    setup(c)
    assert ops(c, put()).status_code == 200
    assert c.request("DELETE", URL, json={"revision": 2}).status_code == 204
    with Session(c.engine) as s:
        assert not s.exec(select(db.MapSetConnector)).all()
    body = setup_body()
    body["revision"] = c.get(URL).json()["revision"]
    assert c.post(URL + "/setup", json=body).status_code == 200
    assert ops(c, put(), rev=body["revision"] + 1).status_code == 200
    assert c.delete("/api/map-sets/1", headers=JSON).status_code == 204
    with Session(c.engine) as s:
        assert not s.exec(select(db.MapSetConnector)).all()


def test_connector_flat_tolerance():
    floors = [
        SimpleNamespace(floor=SimpleNamespace(id=k), floor_z=z, grid=rect(1, 1))
        for k, z in [(A, 0), (B, 4)]
    ]
    members = [dict(floor_id=k, usable=True) for k in (A, B)]
    connector = dict(id=C, **stairs())
    for z, expected in [(2.005, 0), (2.01, 0), (2.02, 1)]:
        connector["points"][2]["z"] = z
        _, warnings = connector_issues(floors, [connector], members)
        assert sum(w["kind"] == "connector_slope" for w in warnings) == expected
