import threading

import pytest
from sqlmodel import Session, select

from server import active_map, mapset
from server.db import (
    Alignment,
    MapJob,
    MapSetEntry,
    MapSetPose,
    MapVersion,
    active_version,
    publish,
)
from server.mapset_math import IDENTITY
from tests.test_mapset_api import (
    ADMIN,
    add_member,
    add_version,
    create_group,
    save_pose,
)
from tests.test_mapset_api import (
    client as client,
)


@pytest.fixture
def origin_case(client, tmp_path, monkeypatch):
    group = create_group(client)
    [origin] = group["entries"]
    folder = tmp_path / "candidate"
    folder.mkdir()
    with Session(client.engine) as s:
        version = add_version(s, "origin", 2, "candidate")
        version.path = str(folder)
        version_id = version.id
        s.commit()
    monkeypatch.setattr(active_map, "serving_area", lambda: "another-area")
    return group, origin, version_id


@pytest.fixture
def serving(client, monkeypatch):
    state = client.app.state
    state.lock = threading.Lock()
    state.localizer = object()
    state.area_id, state.map_version = "origin", 1
    state.reloading, state.reload_error = False, None
    monkeypatch.setattr(active_map, "serving_area", lambda: "origin")
    threads = []
    reload = active_map.reload_in_background

    def capture(*args, **kwargs):
        thread = reload(*args, **kwargs)
        threads.append(thread)
        return thread

    monkeypatch.setattr(active_map, "reload_in_background", capture)
    yield state, threads
    for thread in threads:
        thread.join(5)
        assert not thread.is_alive()


def switch(client, entry, version_id, revision=None):
    return client.post(
        f"/api/map-set-entries/{entry['id']}/origin-version",
        json={
            "map_version_id": version_id,
            "revision": entry["revision"] if revision is None else revision,
        },
    )


def assert_identity_applied(client, origin, version_id):
    old_id = origin["applied"]["map_version_id"]
    with Session(client.engine) as s:
        assert active_version(s, "origin").id == version_id
        assert s.get(MapVersion, old_id).status == "retired"
        pose = mapset.applied_pose(s, origin["id"])
        assert pose.map_version_id == version_id
        assert pose.source == "origin"
        assert (pose.tx, pose.ty, pose.tz, pose.yaw_deg) == (0, 0, 0, 0)
        old_pose = s.get(MapSetPose, origin["applied"]["id"])
        assert old_pose.status == "superseded"
        assert pose.stats == {
            "previous_version_id": old_id,
            "previous_align_hash": old_pose.align_hash,
        }
        entry = s.get(MapSetEntry, origin["id"])
        assert entry.revision == origin["revision"] + 1
        assert mapset.freshness(s, entry) == "ok"


def assert_old_map(client, origin, version_id, state, old_localizer):
    assert state.reload_error
    assert state.localizer is old_localizer
    assert state.map_version == 1
    with Session(client.engine) as s:
        assert active_version(s, "origin").id == origin["applied"]["map_version_id"]
        assert s.get(MapVersion, version_id).status == "candidate"
        poses = s.exec(select(MapSetPose).where(MapSetPose.entry_id == origin["id"])).all()
        assert [(p.id, p.status) for p in poses] == [(origin["applied"]["id"], "applied")]


def test_origin_switch_publishes_and_reinstalls_identity(client, origin_case):
    group, origin, candidate = origin_case
    member = add_member(client, group["id"])
    saved = save_pose(client, member)
    assert saved.status_code == 200
    result = switch(client, origin, candidate)
    assert result.status_code == 200, result.text
    payload = result.json()
    assert payload["reload"] == "not_needed"
    assert payload["entry"]["freshness"] == "ok"
    assert payload["entry"]["revision"] == origin["revision"] + 1
    assert payload["warning"] == (
        "other members keep their poses; they stay correct only if the new version is "
        "aligned to the same building frame"
    )
    assert_identity_applied(client, origin, candidate)
    entries = client.get(f"/api/map-sets/{group['id']}").json()["entries"]
    assert entries[1] == {**saved.json(), "freshness": "reference_changed"}


def test_origin_switch_for_serving_area_reloads_then_publishes(
    client, origin_case, serving, monkeypatch
):
    _, origin, candidate = origin_case
    state, threads = serving
    fake = object()

    def load(*args, **kwargs):
        with Session(client.engine) as s:
            assert active_version(s, "origin").version == 1
        return fake

    monkeypatch.setattr(active_map, "load_localizer", load)
    result = switch(client, origin, candidate)
    assert result.status_code == 200, result.text
    payload = result.json()
    assert payload["reload"] == "started"
    assert payload["entry"] == origin
    assert payload["warning"]
    [thread] = threads
    thread.join(5)
    assert not thread.is_alive()
    assert state.localizer is fake
    assert state.area_id == "origin"
    assert state.map_version == 2
    assert state.reload_error is None
    assert_identity_applied(client, origin, candidate)


def test_origin_switch_serving_stale_revision_keeps_old_map(
    client, origin_case, serving, monkeypatch
):
    _, origin, candidate = origin_case
    state, threads = serving
    old_localizer = state.localizer

    def load(*args, **kwargs):
        with Session(client.engine) as s:
            entry = s.get(MapSetEntry, origin["id"])
            entry.revision += 1
            s.commit()
        return object()

    monkeypatch.setattr(active_map, "load_localizer", load)
    result = switch(client, origin, candidate)
    assert result.status_code == 200, result.text
    [thread] = threads
    thread.join(5)
    assert not thread.is_alive()
    assert "revision" in state.reload_error
    assert_old_map(client, origin, candidate, state, old_localizer)


@pytest.mark.parametrize("change", ["alignment", "deleting"])
def test_origin_switch_revalidates_candidate_after_loading(
    client, origin_case, serving, monkeypatch, change
):
    _, origin, candidate = origin_case
    state, threads = serving
    old_localizer = state.localizer

    def load(*args, **kwargs):
        with Session(client.engine) as s:
            if change == "alignment":
                row = s.exec(select(Alignment).where(Alignment.map_version_id == candidate)).one()
                transform = row.params["meter_from_model"]
                row.params = {**row.params, "meter_from_model": {**transform, "scale": 2.0}}
            else:
                s.add(
                    MapJob(
                        area_id="origin",
                        map_version_id=candidate,
                        status="deleting",
                        created_by=ADMIN,
                    )
                )
            s.commit()
        return object()

    monkeypatch.setattr(active_map, "load_localizer", load)
    result = switch(client, origin, candidate)
    assert result.status_code == 200, result.text
    [thread] = threads
    thread.join(5)
    assert not thread.is_alive()
    assert_old_map(client, origin, candidate, state, old_localizer)


def test_origin_switch_acknowledges_cli_publish(client, origin_case, serving):
    group, origin, candidate = origin_case
    state, threads = serving
    localizer = state.localizer
    with Session(client.engine) as s:
        publish(s, candidate)
    before = client.get(f"/api/map-sets/{group['id']}").json()["entries"][0]
    assert before["freshness"] == "version_changed"
    result = switch(client, origin, candidate)
    assert result.status_code == 200, result.text
    assert result.json()["reload"] == "not_needed"
    assert result.json()["entry"]["freshness"] == "ok"
    assert result.json()["warning"]
    assert_identity_applied(client, origin, candidate)
    assert not threads
    assert state.localizer is localizer


def test_origin_switch_rejects_member_same_version_and_stale_revision(client, origin_case):
    group, origin, candidate = origin_case
    member = add_member(client, group["id"])
    rejected = switch(client, member, candidate)
    assert rejected.status_code == 409, rejected.text
    assert rejected.json() == {
        "detail": "only the origin switches versions here; register other members instead"
    }
    current = origin["applied"]["map_version_id"]
    for version_id, revision, detail in [
        (current, origin["revision"], "origin already uses this version and alignment"),
        (candidate, origin["revision"] + 1, "stale revision"),
    ]:
        result = switch(client, origin, version_id, revision=revision)
        assert result.status_code == 409, result.text
        assert result.json()["detail"] == detail


def test_origin_switch_rejects_version_without_alignment(client, origin_case):
    _, origin, candidate = origin_case
    with Session(client.engine) as s:
        alignment = s.exec(select(Alignment).where(Alignment.map_version_id == candidate)).one()
        s.delete(alignment)
        s.commit()
    result = switch(client, origin, candidate)
    assert result.status_code == 409, result.text
    assert result.json()["detail"] == "version has no alignment"


def test_origin_switch_rejects_serving_area_while_reloading(client, origin_case, serving):
    _, origin, candidate = origin_case
    state, threads = serving
    state.reloading = True
    result = switch(client, origin, candidate)
    assert result.status_code == 409, result.text
    assert result.json()["detail"] == "a map is still loading; try again shortly"
    assert not threads


def test_install_pose_refuses_origin_source_on_member(client):
    group = create_group(client)
    member = add_member(client, group["id"])
    with Session(client.engine) as s:
        entry = s.get(MapSetEntry, member["id"])
        version, digest = mapset.current_version_and_hash(s, entry.area_id)
        with pytest.raises(ValueError, match=r"^origin$"):
            mapset.install_pose(
                s,
                entry,
                IDENTITY,
                source="origin",
                map_version_id=version.id,
                align_hash=digest,
                stats={},
                user=ADMIN,
                base_revision=entry.revision,
            )
