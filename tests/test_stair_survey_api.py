"""Uji API isi tangga dari pemindaian dan penerapan pose lintas lantai."""

from datetime import UTC, datetime, timedelta

import numpy as np
import pytest
from sqlmodel import Session

from server import auth, db, mapset, stair_survey
from server.mapset_math import IDENTITY, Pose4
from tests.test_mapset_api import ADMIN
from tests.test_mapset_api import client as client
from tests.test_mapset_content_api import A, B
from tests.test_mapset_content_api import building as building
from tests.test_mapset_nav import nav_env as nav_env
from tests.test_mapset_serving import maps as maps
from tests.test_stair_survey import (
    TRUE_B_POSE,
    _add_job,
    _clear_applied_poses,
    _loader_for_maps,
    _sample_points,
    _setup_two_floors,
    _stair_walk_points,
    _write_scan,
)

SCANS_URL = "/api/map-sets/1/stair-scans"
SURVEYS_URL = "/api/map-sets/1/stair-surveys"
LATEST_URL = "/api/map-sets/1/stair-surveys/latest"


def test_list_stair_scans_filters_and_orders(building, tmp_path):
    now = datetime.now(UTC)
    with Session(building.engine) as s:
        j_old = db.MapJob(
            area_id="origin", created_by=ADMIN, status="failed", created_at=now - timedelta(hours=2)
        )
        j_new = db.MapJob(
            area_id="member", created_by=ADMIN, status="done", created_at=now - timedelta(hours=1)
        )
        j_flat = db.MapJob(area_id="origin", created_by=ADMIN, status="done", created_at=now)
        j_running = db.MapJob(area_id="origin", created_by=ADMIN, status="running", created_at=now)
        j_missing = db.MapJob(area_id="origin", created_by=ADMIN, status="failed", created_at=now)
        j_outside = db.MapJob(area_id="outside", created_by=ADMIN, status="done", created_at=now)
        s.add_all([j_old, j_new, j_flat, j_running, j_missing, j_outside])
        s.commit()
        for j in (j_old, j_new, j_flat, j_running, j_missing, j_outside):
            s.refresh(j)

    walk = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", j_old.id, walk)
    _write_scan(tmp_path, "member", j_new.id, walk + np.array([0.01, 0.0, 0.0]))
    _write_scan(tmp_path, "origin", j_flat.id, _sample_points([(0, 0, 1.5), (8, 0, 1.5)]))
    _write_scan(tmp_path, "origin", j_running.id, walk)
    _write_scan(tmp_path, "origin", j_missing.id, walk, write_h5=False)
    _write_scan(tmp_path, "outside", j_outside.id, walk)

    r = building.get(SCANS_URL)
    assert r.status_code == 200, r.text
    items = r.json()
    assert [it["job_id"] for it in items] == [j_new.id, j_old.id]
    assert items[0]["area_id"] == "member"
    assert items[0]["status"] == "done"
    assert items[0]["frames"] == len(walk)
    assert items[0]["rise_m"] == pytest.approx(4.0, abs=0.1)
    assert items[0]["created_at"].endswith("+00:00")

    assert building.get("/api/map-sets/999/stair-scans").status_code == 404


def test_unreadable_scan_is_skipped(building, tmp_path):
    j_ok = _add_job(building.engine, "origin", "done")
    j_bad = _add_job(building.engine, "origin", "failed")
    walk = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", j_ok.id, walk)
    bad_dir = _write_scan(tmp_path, "origin", j_bad.id, walk)
    (bad_dir / "capture" / "frames.jsonl").write_text("{bukan json\n", encoding="utf-8")

    r = building.get(SCANS_URL)
    assert r.status_code == 200, r.text
    assert [it["job_id"] for it in r.json()] == [j_ok.id]


@pytest.mark.parametrize("name", ["kp1024-r1024/features.h5", "global-r512.h5"])
def test_half_written_features_are_skipped(building, tmp_path, name):
    # Pekerjaan yang terhenti di tengah meninggalkan berkas .h5 yang tidak bisa dibuka.
    j_ok = _add_job(building.engine, "origin", "done")
    j_bad = _add_job(building.engine, "origin", "failed")
    walk = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", j_ok.id, walk)
    broken = _write_scan(tmp_path, "origin", j_bad.id, walk) / name
    broken.write_bytes(broken.read_bytes()[:100])

    r = building.get(SCANS_URL)
    assert r.status_code == 200, r.text
    assert [it["job_id"] for it in r.json()] == [j_ok.id]


def test_the_same_scan_counts_once(building, tmp_path):
    # Unggahan ulang rekaman yang sama bukan bukti kedua, walau pekerjaannya berbeda.
    first = _add_job(building.engine, "origin", "failed")
    again = _add_job(building.engine, "origin", "failed")
    other = _add_job(building.engine, "member", "failed")
    walk = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", first.id, walk)
    _write_scan(tmp_path, "origin", again.id, walk)
    _write_scan(tmp_path, "member", other.id, walk + np.array([0.01, 0.0, 0.0]))
    assert [it["job_id"] for it in building.get(SCANS_URL).json()] == [other.id, again.id]

    _setup_two_floors(building)
    body = {"upper_floor_id": B, "lower_floor_id": A}
    r = building.post(SURVEYS_URL, json={**body, "job_ids": [first.id, again.id]})
    assert r.status_code == 422
    assert r.json()["detail"] == "job_ids contain the same scan twice"
    r = building.post(SURVEYS_URL, json={**body, "job_ids": [first.id, other.id]})
    assert r.status_code == 201, r.text


def test_create_and_latest_survey_validations(building):
    # Latest kosong sebelum ada perhitungan.
    r_empty = building.get(LATEST_URL)
    assert r_empty.status_code == 200 and r_empty.json() is None

    job = _add_job(building.engine, "origin", "done")
    outside_job = _add_job(building.engine, "outside", "done")

    # 409 sebelum konten disiapkan.
    r_unmanaged = building.post(
        SURVEYS_URL, json={"upper_floor_id": B, "lower_floor_id": A, "job_ids": [job.id]}
    )
    assert r_unmanaged.status_code == 409
    assert r_unmanaged.json()["detail"] == "content not set up"

    _setup_two_floors(building)

    # 422: lantai sama, job_ids kosong, berulang, atau > 5.
    extra_jobs = [_add_job(building.engine, "origin", "failed").id for _ in range(5)]
    for bad_body in (
        {"upper_floor_id": A, "lower_floor_id": A, "job_ids": [job.id]},
        {"upper_floor_id": B, "lower_floor_id": A, "job_ids": []},
        {"upper_floor_id": B, "lower_floor_id": A, "job_ids": [job.id, job.id]},
        {"upper_floor_id": B, "lower_floor_id": A, "job_ids": [job.id, *extra_jobs]},
    ):
        assert building.post(SURVEYS_URL, json=bad_body).status_code == 422

    # 404: lantai atau pekerjaan di luar gedung.
    assert (
        building.post(
            SURVEYS_URL,
            json={
                "upper_floor_id": "00000000-0000-0000-0000-000000000099",
                "lower_floor_id": A,
                "job_ids": [job.id],
            },
        ).status_code
        == 404
    )
    assert (
        building.post(
            SURVEYS_URL,
            json={"upper_floor_id": B, "lower_floor_id": A, "job_ids": [outside_job.id]},
        ).status_code
        == 404
    )

    # 403 untuk bukan admin.
    building.app.dependency_overrides[auth.current_user] = lambda: "reader"
    assert (
        building.post(
            SURVEYS_URL, json={"upper_floor_id": B, "lower_floor_id": A, "job_ids": [job.id]}
        ).status_code
        == 403
    )
    # Rute baca tetap boleh untuk pengguna dashboard bukan admin.
    assert building.get(SCANS_URL).status_code == 200
    assert building.get(LATEST_URL).status_code == 200
    building.app.dependency_overrides[auth.current_user] = lambda: ADMIN

    # 201 saat sah.
    r_ok = building.post(
        SURVEYS_URL, json={"upper_floor_id": B, "lower_floor_id": A, "job_ids": [job.id]}
    )
    assert r_ok.status_code == 201, r_ok.text
    created = r_ok.json()
    assert created["status"] == "queued"
    assert created["upper_floor_id"] == B and created["lower_floor_id"] == A
    assert created["job_ids"] == [job.id]

    # 409 saat masih ada perhitungan aktif.
    r_dup = building.post(
        SURVEYS_URL, json={"upper_floor_id": B, "lower_floor_id": A, "job_ids": [job.id]}
    )
    assert r_dup.status_code == 409
    assert r_dup.json()["detail"] == "survey is already active"

    # Latest mengembalikan baris terbaru beserta summary.
    r_latest = building.get(LATEST_URL)
    assert r_latest.status_code == 200
    assert r_latest.json()["id"] == created["id"]
    assert "summary" in r_latest.json()


def test_apply_stairs_pose_across_floors(building):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)

    with Session(building.engine) as s:
        v3, digest3 = mapset.current_version_and_hash(s, "third")
        ref_pose = mapset.applied_pose(s, 1)
        reg_pose = db.MapSetPose(
            entry_id=3,
            tx=1.0,
            ty=2.0,
            tz=4.0,
            yaw_deg=10.0,
            map_version_id=v3.id,
            align_hash=digest3,
            source="registration",
            status="proposed",
            stats={"reference_entry_id": 1, "reference_pose_id": ref_pose.id},
            created_by=ADMIN,
        )
        s.add(reg_pose)
        s.commit()
        s.refresh(reg_pose)
        reg_pose_id = reg_pose.id

    # Usulan registrasi lintas lantai tetap ditolak 409.
    r_reg = building.post(f"/api/map-set-poses/{reg_pose_id}/apply", json={"revision": 1})
    assert r_reg.status_code == 409
    assert r_reg.json()["detail"] == "proposal is from another floor"

    with Session(building.engine) as s:
        v3, digest3 = mapset.current_version_and_hash(s, "third")
        ref_pose = mapset.applied_pose(s, 1)
        stair_pose = db.MapSetPose(
            entry_id=3,
            tx=1.2,
            ty=-0.8,
            tz=4.0,
            yaw_deg=22.0,
            map_version_id=v3.id,
            align_hash=digest3,
            source="stairs",
            status="proposed",
            stats={"reference_entry_id": 1, "reference_pose_id": ref_pose.id},
            created_by=ADMIN,
        )
        s.add(stair_pose)
        s.commit()
        s.refresh(stair_pose)
        stair_pose_id = stair_pose.id

    # Usulan tangga lintas lantai diterima 200.
    r_stairs = building.post(f"/api/map-set-poses/{stair_pose_id}/apply", json={"revision": 1})
    assert r_stairs.status_code == 200, r_stairs.text
    applied = r_stairs.json()["applied"]
    assert applied["source"] == "stairs"
    assert applied["tz"] == pytest.approx(4.0)


def test_stairs_pose_follows_its_reference(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)

    job = _add_job(building.engine, "origin", "done")
    walk = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", job.id, walk)

    # Ambil pose anggota 2 (member) di lantai A sebagai acuan, bukan origin yang terkunci.
    with Session(building.engine) as s:
        p_member = mapset.applied_pose(s, 2)
        member_pose = Pose4(p_member.tx, p_member.ty, p_member.tz, p_member.yaw_deg)

    loader = _loader_for_maps(
        building.engine,
        {
            "origin": None,
            "member": member_pose.inverse(),
            "third": TRUE_B_POSE.inverse(),
        },
    )
    r_create = building.post(
        SURVEYS_URL, json={"upper_floor_id": B, "lower_floor_id": A, "job_ids": [job.id]}
    )
    assert r_create.status_code == 201, r_create.text
    sid = r_create.json()["id"]
    stair_survey.run_survey(building.engine, sid, loader=loader)

    latest = building.get(LATEST_URL).json()
    assert latest["status"] == "done" and latest["result_pose_id"] is not None

    r_apply = building.post(
        f"/api/map-set-poses/{latest['result_pose_id']}/apply", json={"revision": 1}
    )
    assert r_apply.status_code == 200, r_apply.text
    assert r_apply.json()["freshness"] == "ok"

    # Ubah pose anggota 2 (acuan di lantai A).
    detail_before = building.get("/api/map-sets/1").json()
    member_entry = next(e for e in detail_before["entries"] if e["id"] == 2)
    r_move = building.put(
        "/api/map-set-entries/2/pose",
        json={
            "revision": member_entry["revision"],
            "tx": member_pose.tx + 0.5,
            "ty": member_pose.ty,
            "tz": member_pose.tz,
            "yaw_deg": member_pose.yaw_deg,
        },
    )
    assert r_move.status_code == 200, r_move.text

    detail_after = building.get("/api/map-sets/1").json()
    third_entry = next(e for e in detail_after["entries"] if e["id"] == 3)
    assert third_entry["freshness"] == "reference_changed"
