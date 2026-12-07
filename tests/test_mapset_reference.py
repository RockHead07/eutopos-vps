from sqlmodel import Session, select

from server import calibration_api, mapset_registration
from server.calibration import FitResult
from server.db import Alignment, CalibrationSet, MapSetPose, publish
from tests.test_mapset_api import ADMIN, ALIGN, add_member, add_version, create_group, save_pose
from tests.test_mapset_api import (
    client as client,
)
from tests.test_mapset_origin import (
    origin_case as origin_case,
)
from tests.test_mapset_origin import switch
from tests.test_mapset_registration import RELATION, FakeLocalizer, fake_frames, registered


def details(client, group):
    data = client.get(f"/api/map-sets/{group['id']}").json()
    return {entry["area_id"]: entry for entry in data["entries"]}


def confirm_origin_switch(client, origin, candidate):
    result = switch(client, origin, candidate)
    assert result.status_code == 200, result.text
    return result.json()["entry"]


def register_and_apply(client, entry, monkeypatch, *, reference="origin"):
    monkeypatch.setattr(mapset_registration, "read_map_frames", fake_frames)
    job, proposal = registered(
        client,
        entry,
        loader=lambda path, **_: FakeLocalizer(
            RELATION if path.name.startswith(f"synthetic-{reference}-") else None
        ),
    )
    assert job.status == "done", job.error
    result = client.post(
        f"/api/map-set-poses/{proposal.id}/apply", json={"revision": entry["revision"]}
    )
    assert result.status_code == 200, result.text
    return result.json()


def test_registered_pose_records_reference(client, monkeypatch):
    group = create_group(client)
    origin = group["entries"][0]
    member = add_member(client, group["id"])
    applied = register_and_apply(client, member, monkeypatch)["applied"]
    assert applied["stats"]["reference_entry_id"] == origin["id"]
    assert applied["stats"]["reference_pose_id"] == origin["applied"]["id"]


def test_manual_pose_references_origin(client):
    group = create_group(client)
    origin = group["entries"][0]
    member = add_member(client, group["id"])
    result = save_pose(client, member)
    assert result.status_code == 200
    assert result.json()["applied"]["stats"] == {
        "reference_entry_id": origin["id"],
        "reference_pose_id": origin["applied"]["id"],
    }
    assert origin["applied"]["stats"] == {}


def test_reference_change_marks_dependent_stale(client, monkeypatch):
    group = create_group(client)
    member = add_member(client, group["id"])
    b = save_pose(client, member).json()
    third = add_member(client, group["id"], "third")
    c = register_and_apply(client, third, monkeypatch, reference="member")
    assert c["freshness"] == "ok"
    assert save_pose(client, member, revision=b["revision"], tx=5).status_code == 200
    after = details(client, group)
    assert after["member"]["freshness"] == "ok"
    assert after["third"]["freshness"] == "reference_changed"


def test_origin_switch_marks_members_reference_changed(client, origin_case, monkeypatch):
    group, origin, candidate = origin_case
    member = add_member(client, group["id"])
    third = add_member(client, group["id"], "third")
    assert save_pose(client, member).status_code == 200
    register_and_apply(client, third, monkeypatch)
    changed_origin = confirm_origin_switch(client, origin, candidate)
    assert changed_origin["freshness"] == "ok"
    after = details(client, group)
    assert after["member"]["freshness"] == "reference_changed"
    assert after["third"]["freshness"] == "reference_changed"


def test_origin_calibration_then_acknowledge_flags_members(client, monkeypatch):
    client.app.include_router(calibration_api.router)
    group = create_group(client)
    origin = group["entries"][0]
    member = add_member(client, group["id"])
    assert save_pose(client, member).status_code == 200
    vid = origin["published_version"]["id"]
    with Session(client.engine) as s:
        prior = s.exec(select(Alignment).where(Alignment.map_version_id == vid)).one()
        cal = CalibrationSet(area_id="origin", map_version_id=vid, created_by=ADMIN)
        s.add(cal)
        s.flush()
        cal_id, prior_id = cal.id, prior.id
        s.commit()
    moved = {
        **ALIGN,
        "meter_from_model": {**ALIGN["meter_from_model"], "translation": [1, 0, 0]},
    }
    monkeypatch.setattr(calibration_api, "_compute", lambda *_: FitResult(moved, {}, []))
    result = client.post(f"/api/calibration/{cal_id}/apply", json={"base_alignment_id": prior_id})
    assert result.status_code == 200, result.text
    assert details(client, group)["origin"]["freshness"] == "alignment_changed"
    restored = confirm_origin_switch(client, origin, vid)
    assert restored["freshness"] == "ok"
    assert details(client, group)["member"]["freshness"] == "reference_changed"


def test_reference_changed_member_is_not_a_registration_target(client, origin_case, monkeypatch):
    group, origin, candidate = origin_case
    member = add_member(client, group["id"])
    assert save_pose(client, member).status_code == 200
    confirm_origin_switch(client, origin, candidate)
    with Session(client.engine) as s:
        publish(s, add_version(s, "origin", 3, "candidate").id)
    third = add_member(client, group["id"], "third")
    monkeypatch.setattr(mapset_registration, "read_map_frames", fake_frames)
    job, proposal = registered(client, third, loader=lambda *a, **kw: FakeLocalizer(RELATION))
    assert job.status == "failed"
    assert job.error == "no_ready_target"
    assert job.summary["skipped"] == [
        {"area_id": "origin", "freshness": "version_changed"},
        {"area_id": "member", "freshness": "reference_changed"},
    ]
    assert proposal is None


def test_pose_without_reference_stays_ok(client, origin_case):
    group, origin, candidate = origin_case
    member = add_member(client, group["id"])
    saved = save_pose(client, member).json()["applied"]
    assert saved["stats"]["reference_pose_id"] == origin["applied"]["id"]
    with Session(client.engine) as s:
        s.get(MapSetPose, saved["id"]).stats = {}
        s.commit()
    confirm_origin_switch(client, origin, candidate)
    assert details(client, group)["member"]["freshness"] == "ok"


def test_revert_keeps_historical_reference(client, origin_case):
    group, origin, candidate = origin_case
    member = add_member(client, group["id"])
    first = save_pose(client, member).json()
    new_origin = confirm_origin_switch(client, origin, candidate)
    second = save_pose(client, member, revision=first["revision"], tx=7).json()
    assert second["applied"]["stats"]["reference_pose_id"] == new_origin["applied"]["id"]
    response = client.post(
        f"/api/map-set-poses/{first['applied']['id']}/revert",
        json={"revision": second["revision"]},
    )
    assert response.status_code == 200, response.text
    applied = response.json()
    assert applied["freshness"] == "reference_changed"
    assert applied["applied"]["stats"]["reference_pose_id"] == origin["applied"]["id"]


def test_removed_reference_marks_dependent_stale(client, monkeypatch):
    group = create_group(client)
    member = add_member(client, group["id"])
    assert save_pose(client, member).status_code == 200
    third = add_member(client, group["id"], "third")
    register_and_apply(client, third, monkeypatch, reference="member")
    assert (
        client.delete(
            f"/api/map-set-entries/{member['id']}", headers={"content-type": "application/json"}
        ).status_code
        == 204
    )
    assert details(client, group)["third"]["freshness"] == "reference_changed"
