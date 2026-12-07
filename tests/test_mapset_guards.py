from types import SimpleNamespace

import pytest
from sqlmodel import Session, select

from server import active_map, calibration_api, maps_api
from server.calibration import FitResult
from server.db import Alignment, CalibrationSet, MapVersion, active_version, publish
from tests.test_mapset_api import (
    ADMIN,
    ALIGN,
    add_member,
    add_version,
    create_group,
)
from tests.test_mapset_api import (
    client as client,
)


@pytest.fixture
def member(client):
    client.app.include_router(calibration_api.router)
    client.app.include_router(maps_api.router)
    group = create_group(client)
    return client, add_member(client, group["id"])


def version_id(client, status="candidate"):
    with Session(client.engine) as s:
        row = add_version(s, "member", 2, status)
        row_id = row.id
        s.commit()
        return row_id


def test_publish_endpoint_refuses_member_area(member):
    c, _ = member
    vid = version_id(c)
    r = c.post(f"/api/versions/{vid}/publish", json={})
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "this area belongs to map set test-set; switch versions from the map set editor"
    )


def test_publish_ready_skips_member_area(member):
    c, _ = member
    ready = version_id(c, "ready")
    with Session(c.engine) as s:
        older_ready = add_version(s, "member", 3, "ready").id
        outside = add_version(s, "outside", 2, "ready").id
        s.commit()
    active_map.publish_ready(SimpleNamespace(reloading=False), c.engine)
    with Session(c.engine) as s:
        assert s.get(MapVersion, ready).status == "ready"
        assert s.get(MapVersion, older_ready).status == "ready"
        assert active_version(s, "member").version == 1
        assert active_version(s, "outside").id == outside


def _calibration(c, vid, monkeypatch):
    with Session(c.engine) as s:
        current = s.exec(select(Alignment).where(Alignment.map_version_id == vid)).one()
        cal = CalibrationSet(area_id="member", map_version_id=vid, created_by=ADMIN)
        s.add(cal)
        s.flush()
        cal_id, current_id = cal.id, current.id
        s.commit()
    monkeypatch.setattr(calibration_api, "_compute", lambda *_: FitResult(ALIGN, {}, []))
    return cal_id, current_id


def test_calibration_apply_refuses_published_member_version(member, monkeypatch):
    c, entry = member
    cal, current = _calibration(c, entry["published_version"]["id"], monkeypatch)
    r = c.post(f"/api/calibration/{cal}/apply", json={"base_alignment_id": current})
    assert r.status_code == 409
    assert "calibrate before adding it" in r.json()["detail"]


def test_alignment_revert_refuses_published_member_version(member, monkeypatch):
    c, entry = member
    vid = entry["published_version"]["id"]
    _, current = _calibration(c, vid, monkeypatch)
    with Session(c.engine) as s:
        old = Alignment(
            map_version_id=vid,
            params=ALIGN,
            stats={},
            source="fit",
            status="superseded",
            created_by=ADMIN,
        )
        s.add(old)
        s.flush()
        old_id = old.id
        s.commit()
    r = c.post(f"/api/alignments/{old_id}/revert", json={"base_alignment_id": current})
    assert r.status_code == 409
    assert "calibrate before adding it" in r.json()["detail"]


def test_calibration_apply_allowed_for_candidate_version_of_member(member, monkeypatch):
    c, _ = member
    cal, current = _calibration(c, version_id(c), monkeypatch)
    r = c.post(f"/api/calibration/{cal}/apply", json={"base_alignment_id": current})
    assert r.status_code == 200
    assert r.json()["alignment_id"] != current


def test_publish_without_commit_can_be_rolled_back(member):
    c, _ = member
    vid = version_id(c)
    with Session(c.engine) as s:
        assert publish(s, vid, commit=False).status == "published"
        assert active_version(s, "member").id == vid
        s.rollback()
    with Session(c.engine) as s:
        assert active_version(s, "member").version == 1
        assert s.get(MapVersion, vid).status == "candidate"
