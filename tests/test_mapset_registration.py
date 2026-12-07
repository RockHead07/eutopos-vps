import json
import threading
from types import SimpleNamespace

import numpy as np
import pycolmap
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from server import active_map, auth, mapset, mapset_registration
from server.app import app
from server.db import Alignment, MapJob, MapSetPose, MapSetRegistration, MapVersion, active_version
from server.map_frames import MapFrame
from server.mapset_math import Pose4
from server.pipeline import run_dir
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


class FakeLocalizer:
    def __init__(self, relation):
        self.relation = relation

    def global_scores(self, descs):
        return np.ones(len(descs))

    def localize_features(self, frame):
        return SimpleNamespace(ok=self.relation is not None, ambiguous=False, cam_from_world=frame)

    def to_building(self, frame):
        center = self.relation.apply(frame.center_g)
        yaw = pycolmap.Rotation3d([0, 0, np.radians(self.relation.yaw_deg)])
        rotation = yaw * pycolmap.Rotation3d(frame.rotation_g)
        return center, rotation.quat


RELATION = Pose4(0.4, 7.9, 3.6, -12.0)


def fake_frames(*args, **kwargs):
    points = np.random.default_rng(3).uniform(-4, 4, (30, 3))
    rotation = pycolmap.Rotation3d([0, np.pi / 2, 0]).matrix()
    return [
        MapFrame(
            str(i),
            center,
            rotation,
            0.0,
            np.ones(2),
            np.zeros((3, 2)),
            np.zeros((4, 3)),
            np.array([64, 48]),
            pycolmap.Camera(),
        )
        for i, center in enumerate(points)
    ]


def registered(client, entry, *, loader):
    rid = entry["registration"]["id"]
    mapset_registration.run_registration(client.engine, rid, loader=loader)
    with Session(client.engine) as s:
        row = s.get(MapSetRegistration, rid)
        pose = s.get(MapSetPose, row.result_pose_id) if row.result_pose_id else None
        return row, pose


def assert_pose(actual, expected):
    assert actual.status == "proposed"
    assert (
        np.linalg.norm(
            np.array([actual.tx, actual.ty, actual.tz])
            - np.array([expected.tx, expected.ty, expected.tz])
        )
        <= 0.02
    )
    assert abs(actual.yaw_deg - expected.yaw_deg) <= 0.2


def test_registration_proposes_composed_pose(client, monkeypatch):
    group = create_group(client)
    entry = add_member(client, group["id"])
    monkeypatch.setattr(mapset_registration, "read_map_frames", fake_frames)
    row, pose = registered(client, entry, loader=lambda *a, **kw: FakeLocalizer(RELATION))
    assert row.status == "done"
    assert row.progress == 1
    assert row.summary["inliers"] == 30
    assert_pose(pose, RELATION)
    detail = client.get(f"/api/map-sets/{group['id']}").json()
    assert detail["entries"][0]["applied"] == group["entries"][0]["applied"]
    assert detail["entries"][1]["applied"] is None
    assert detail["entries"][1]["proposed"]["id"] == pose.id


def test_registration_composes_through_non_origin_member(client, monkeypatch):
    group = create_group(client)
    target = add_member(client, group["id"])
    assert save_pose(client, target, tx=2.0).status_code == 200
    source = add_member(client, group["id"], "third")
    monkeypatch.setattr(mapset_registration, "read_map_frames", fake_frames)

    def loader(path, **kwargs):
        return FakeLocalizer(RELATION if path.name.startswith("synthetic-member") else None)

    row, pose = registered(client, source, loader=loader)
    assert row.status == "done"
    assert row.summary["target_area_id"] == "member"
    assert_pose(pose, Pose4(2, 1, 3, 4).compose(RELATION))


def test_registration_without_overlap_fails_with_reason(client, monkeypatch):
    group = create_group(client)
    entry = add_member(client, group["id"])
    monkeypatch.setattr(mapset_registration, "read_map_frames", fake_frames)
    row, pose = registered(client, entry, loader=lambda *a, **kw: FakeLocalizer(None))
    assert row.status == "failed"
    assert row.error == "no_overlap"
    assert pose is None


def test_missing_map_folder_fails_and_loop_continues(client, monkeypatch):
    group = create_group(client)
    first = add_member(client, group["id"])
    second = add_member(client, group["id"], "third")
    stop = threading.Event()

    def frames(path, *args, **kwargs):
        if path.name.startswith("synthetic-member"):
            raise FileNotFoundError("missing synthetic map")
        return fake_frames()

    def run(engine, job_id):
        mapset_registration.run_registration(
            engine, job_id, loader=lambda *a, **kw: FakeLocalizer(RELATION)
        )
        if job_id == second["registration"]["id"]:
            stop.set()

    monkeypatch.setattr(mapset_registration, "read_map_frames", frames)
    mapset_registration.registration_loop(client.engine, stop, interval=0, run=run)
    with Session(client.engine) as s:
        first_job = s.get(MapSetRegistration, first["registration"]["id"])
        second_job = s.get(MapSetRegistration, second["registration"]["id"])
        assert first_job.status == "failed"
        assert first_job.error == "map_unavailable"
        assert second_job.status == "done"


def test_interrupted_running_job_is_recovered_on_start(client, monkeypatch):
    group = create_group(client)
    entry = add_member(client, group["id"])
    rid = entry["registration"]["id"]
    with Session(client.engine) as s:
        row = s.get(MapSetRegistration, rid)
        row.status = "running"
        s.add(row)
        s.commit()
    monkeypatch.setattr(active_map, "serving_area", lambda: "not-served")
    monkeypatch.setattr(mapset_registration, "registration_loop", lambda _e, stop: stop.wait(1))
    monkeypatch.setitem(app.dependency_overrides, auth.current_user, lambda: ADMIN)
    with TestClient(app) as running:
        with Session(client.engine) as s:
            row = s.get(MapSetRegistration, rid)
            assert row.status == "failed"
            assert row.error == "interrupted"
        assert (
            running.post(f"/api/map-set-entries/{entry['id']}/register", json={}).status_code == 202
        )


def test_register_rejects_origin_and_duplicate_active(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    for blocked in (group["entries"][0], entry):
        r = client.post(f"/api/map-set-entries/{blocked['id']}/register", json={})
        assert r.status_code == 409


def proposed_version(client, entry, tmp_path, version=2):
    with Session(client.engine) as s:
        _, digest = mapset.current_version_and_hash(s, "member")
        candidate = add_version(s, "member", version, "candidate")
        folder = tmp_path / f"candidate-{version}"
        folder.mkdir()
        candidate.path = str(folder)
        row = MapSetPose(
            entry_id=entry["id"],
            tx=2,
            ty=3,
            tz=4,
            yaw_deg=10,
            align_hash=digest,
            map_version_id=candidate.id,
            status="proposed",
            source="registration",
            created_by=ADMIN,
        )
        s.add(row)
        s.flush()
        result = row.id, candidate.id
        s.commit()
        return result


def test_apply_with_version_switch_publishes_and_installs_atomically(client, monkeypatch, tmp_path):
    group = create_group(client)
    entry = add_member(client, group["id"])
    pose_id, vid = proposed_version(client, entry, tmp_path)
    r = client.post(f"/api/map-set-poses/{pose_id}/apply", json={"revision": 0})
    assert r.status_code == 200, r.text
    assert r.json()["applied"]["map_version_id"] == vid
    assert r.json()["freshness"] == "ok"
    with Session(client.engine) as s:
        assert active_version(s, "member").id == vid
        assert s.get(MapVersion, entry["published_version"]["id"]).status == "retired"

    def fail_install(*args, **kwargs):
        raise ValueError("revision")

    pose_id, later = proposed_version(client, entry, tmp_path, version=3)
    monkeypatch.setattr(mapset, "install_pose", fail_install)
    r = client.post(f"/api/map-set-poses/{pose_id}/apply", json={"revision": 1})
    assert r.status_code == 409
    with Session(client.engine) as s:
        assert active_version(s, "member").id == vid
        assert s.get(MapVersion, later).status == "candidate"


def test_apply_with_version_switch_refused_for_serving_area(client, monkeypatch, tmp_path):
    group = create_group(client)
    entry = add_member(client, group["id"])
    pose, _ = proposed_version(client, entry, tmp_path)
    monkeypatch.setattr(active_map, "serving_area", lambda: "member")
    r = client.post(f"/api/map-set-poses/{pose}/apply", json={"revision": 0})
    assert r.status_code == 409
    assert r.json()["detail"] == "this area is being served; switch its version in map set mode"


def test_adding_entry_queues_registration(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    r = client.get(f"/api/map-set-entries/{entry['id']}/registration")
    assert r.status_code == 200
    assert r.json()["status"] == "queued"
    with Session(client.engine) as s:
        row = s.exec(
            select(MapSetRegistration).where(MapSetRegistration.entry_id == entry["id"])
        ).one()
        assert row.id == r.json()["id"]
        assert row.map_version_id == entry["published_version"]["id"]


@pytest.mark.parametrize("area", ["member", "origin"])
def test_missing_file_aligned_map_is_unavailable(client, monkeypatch, tmp_path, area):
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path))
    folder = tmp_path / "file-only"
    relative = run_dir(folder)
    relative.mkdir(parents=True)
    file = relative / "align.json"
    with Session(client.engine) as s:
        version = active_version(s, area)
        version.path = str(folder)
        row = s.exec(select(Alignment).where(Alignment.map_version_id == version.id)).one()
        file.write_text(json.dumps(row.params), encoding="utf-8")
        s.delete(row)
        s.commit()

    group = create_group(client)
    entry = add_member(client, group["id"])
    file.unlink()
    relative.rmdir()
    folder.rmdir()
    monkeypatch.setattr(mapset_registration, "read_map_frames", fake_frames)
    row, _ = registered(client, entry, loader=lambda *a, **kw: FakeLocalizer(RELATION))
    assert row.status == "failed"
    assert row.error == "map_unavailable"


def test_slow_reload_cannot_publish_after_area_joins_map_set(client, monkeypatch):
    with Session(client.engine) as s:
        candidate = add_version(s, "origin", 2, "candidate")
        vid = candidate.id
        s.commit()

    def load(*args, **kwargs):
        create_group(client)
        return object()

    marker = object()
    state = SimpleNamespace(lock=threading.Lock(), localizer=marker)
    on_error = []
    monkeypatch.setattr(active_map, "load_localizer", load)
    thread = active_map.reload_in_background(state, client.engine, vid, ADMIN, on_error.append)
    thread.join(5)
    assert not thread.is_alive()
    assert not on_error
    assert state.localizer is marker
    with Session(client.engine) as s:
        assert active_version(s, "origin").version == 1
        assert s.get(MapVersion, vid).status == "candidate"


def test_deleting_version_cascades_its_pose_and_registration(client, tmp_path):
    group = create_group(client)
    entry = add_member(client, group["id"])
    # Alignment berkas tidak menambah referensi Alignment ke versi ini.
    pose_id, vid = proposed_version(client, entry, tmp_path)
    with Session(client.engine) as s:
        for row in s.exec(select(Alignment).where(Alignment.map_version_id == vid)):
            s.delete(row)
        finished = MapSetRegistration(
            entry_id=entry["id"],
            map_version_id=vid,
            result_pose_id=pose_id,
            status="done",
            created_by=ADMIN,
        )
        s.add(finished)
        s.flush()
        job = finished.id
        s.commit()
    with Session(client.engine) as s:
        s.connection().exec_driver_sql("PRAGMA foreign_keys=ON")
        s.delete(s.get(MapVersion, vid))
        s.commit()
    with Session(client.engine) as s:
        assert s.get(MapSetPose, pose_id) is None
        assert s.get(MapSetRegistration, job) is None
        assert active_version(s, "member").version == 1


@pytest.mark.parametrize("unavailable", ["folder", "deleting"])
def test_switch_revalidates_candidate_availability(client, tmp_path, unavailable):
    group = create_group(client)
    entry = add_member(client, group["id"])
    pose_id, vid = proposed_version(client, entry, tmp_path)
    with Session(client.engine) as s:
        if unavailable == "folder":
            (tmp_path / "candidate-2").rmdir()
        else:
            s.add(MapJob(area_id="member", map_version_id=vid, status="deleting", created_by=ADMIN))
            s.commit()
    r = client.post(f"/api/map-set-poses/{pose_id}/apply", json={"revision": 0})
    assert r.status_code == 409
    with Session(client.engine) as s:
        assert active_version(s, "member").version == 1


def test_revert_cannot_install_a_never_applied_proposal(client):
    group = create_group(client)
    entry = add_member(client, group["id"])
    with Session(client.engine) as s:
        version, digest = mapset.current_version_and_hash(s, "member")
        proposal = MapSetPose(
            entry_id=entry["id"],
            map_version_id=version.id,
            align_hash=digest,
            tx=7,
            ty=0,
            tz=0,
            yaw_deg=0,
            source="registration",
            status="proposed",
            created_by=ADMIN,
        )
        s.add(proposal)
        s.flush()
        pose_id = proposal.id
        s.commit()
    assert save_pose(client, entry).status_code == 200
    assert (
        client.post(f"/api/map-set-poses/{pose_id}/revert", json={"revision": 1}).status_code == 409
    )


def test_registration_without_ready_target_reports_skipped_members(client, monkeypatch):
    from server.db import publish

    group = create_group(client)
    with Session(client.engine) as s:
        version = add_version(s, "origin", 2, "candidate")
        publish(s, version.id)
    entry = add_member(client, group["id"])
    frames_read = []

    def frames(*args, **kwargs):
        frames_read.append(True)
        return fake_frames()

    monkeypatch.setattr(mapset_registration, "read_map_frames", frames)
    row, pose = registered(client, entry, loader=lambda *a, **kw: FakeLocalizer(None))
    assert row.status == "failed"
    assert row.error == "no_ready_target"
    assert row.summary["skipped"] == [{"area_id": "origin", "freshness": "version_changed"}]
    assert pose is None
    assert frames_read == []
