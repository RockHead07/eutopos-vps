"""Uji perhitungan pose lantai dan bentuk tangga di latar."""

import itertools
import json
import math
import threading
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from server import active_map, auth, db, mapset_content, stair_survey
from server.app import app
from server.mapset_math import IDENTITY, Pose4
from tests.test_mapset_api import ADMIN
from tests.test_mapset_api import client as client
from tests.test_mapset_content_api import URL, A, B
from tests.test_mapset_content_api import building as building
from tests.test_mapset_nav import nav_env as nav_env
from tests.test_mapset_registration import FakeLocalizer
from tests.test_mapset_serving import maps as maps

K_DEFAULT = {"fx": 500.0, "fy": 500.0, "cx": 320.0, "cy": 240.0, "width": 640, "height": 480}
ONE_LANDING_M = [(0.0, 0.0, 5.5), (0.0, 4.0, 3.5), (2.0, 4.0, 3.5), (2.0, 0.0, 1.5)]
TRUE_B_POSE = Pose4(1.2, -0.8, 4.0, 22.0)


def _setup_two_floors(c):
    body = {
        "revision": 0,
        "floors": [
            dict(id=A, name="Lantai A", order_index=0, entry_ids=[1, 2]),
            dict(id=B, name="Lantai B", order_index=1, entry_ids=[3]),
        ],
    }
    r = c.post(URL + "/setup", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _clear_applied_poses(engine, *entry_ids: int) -> None:
    with Session(engine) as s:
        for pose in s.exec(
            select(db.MapSetPose).where(
                db.MapSetPose.entry_id.in_(entry_ids), db.MapSetPose.status == "applied"
            )
        ):
            pose.status = "superseded"
            s.add(pose)
        s.commit()


def _sample_points(vertices, *, step_m: float = 0.25) -> np.ndarray:
    pts = [np.array(v, dtype=float) for v in vertices]
    out = [pts[0]]
    for a, b in itertools.pairwise(pts):
        dist = float(np.linalg.norm(b - a))
        n = max(1, round(dist / step_m))
        for i in range(1, n + 1):
            out.append(a + (b - a) * (i / n))
    return np.asarray(out, dtype=float)


def _unity_quat_for_yaw_deg(yaw_deg: float) -> list[float]:
    # Forward Unity (sin a, 0, cos a) -> bangunan (sin a, cos a, 0); heading = 90 - a.
    rad = math.radians(90.0 - yaw_deg)
    return [0.0, math.sin(rad / 2.0), 0.0, math.cos(rad / 2.0)]


def _write_scan(
    root: Path,
    area_id: str,
    job_id: int,
    positions_b: np.ndarray,
    *,
    yaws_deg: list[float] | None = None,
    segments: list[int] | None = None,
    skip_features: set[int] | None = None,
    write_h5: bool = True,
    max_kp: int = 1024,
    resize: int = 1024,
    global_resize: int = 512,
) -> Path:
    folder = root / area_id / f"job-{job_id}"
    (folder / "capture").mkdir(parents=True, exist_ok=True)
    run_dir = folder / f"kp{max_kp}-r{resize}"
    run_dir.mkdir(parents=True, exist_ok=True)
    skip = skip_features or set()
    lines = []
    for i, pos in enumerate(positions_b):
        yaw = 0.0 if yaws_deg is None else yaws_deg[i]
        seg = 0 if segments is None else segments[i]
        # Bangunan (x, y, z) -> Unity (x, z, y)
        rec = {
            "file": f"f{i:04d}.jpg",
            "t_ns": (i + 1) * 100_000_000,
            "segment": seg,
            "position": [float(pos[0]), float(pos[2]), float(pos[1])],
            "rotation_xyzw": _unity_quat_for_yaw_deg(yaw),
            "K": K_DEFAULT,
        }
        lines.append(json.dumps(rec))
    (folder / "capture" / "frames.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    if write_h5:
        with (
            h5py.File(run_dir / "features.h5", "w") as feat,
            h5py.File(folder / f"global-r{global_resize}.h5", "w") as glob,
        ):
            for i in range(len(positions_b)):
                if i in skip:
                    continue
                key = f"mapping/f{i:04d}.jpg"
                g = feat.create_group(key)
                g.create_dataset("keypoints", data=np.zeros((4, 2), dtype=np.float32))
                g.create_dataset("descriptors", data=np.zeros((8, 4), dtype=np.float32))
                g.create_dataset("image_size", data=np.array([640, 480], dtype=np.int32))
                gg = glob.create_group(key)
                gg.create_dataset("global_descriptor", data=np.ones(4, dtype=np.float32))
    return folder


def _stair_walk_points(
    *,
    cap_pose_in_m: Pose4 = IDENTITY,
    stairs_m=ONE_LANDING_M,
    walk_m: float = 5.0,
) -> np.ndarray:
    start = (stairs_m[0][0], stairs_m[0][1] - walk_m, stairs_m[0][2])
    end = (stairs_m[-1][0], stairs_m[-1][1] - walk_m, stairs_m[-1][2])
    pts_m = _sample_points([start, *stairs_m, end], step_m=0.25)
    return cap_pose_in_m.inverse().apply(pts_m)


def _add_job(engine, area_id: str = "origin", status: str = "failed") -> db.MapJob:
    with Session(engine) as s:
        job = db.MapJob(area_id=area_id, created_by=ADMIN, status=status)
        s.add(job)
        s.commit()
        s.refresh(job)
        return job


def _queue_and_run(engine, job_ids: list[int], *, loader, upper=B, lower=A) -> db.StairSurvey:
    with Session(engine) as s:
        row = stair_survey.queue_survey(s, 1, upper, lower, job_ids, ADMIN)
        s.commit()
        sid = row.id
    stair_survey.run_survey(engine, sid, loader=loader)
    with Session(engine) as s:
        return s.get(db.StairSurvey, sid)


def _loader_for_maps(
    engine,
    relations_by_area: dict[str, Pose4 | None],
    *,
    recorded: dict[str, list[float]] | None = None,
):
    with Session(engine) as s:
        path_to_area = {
            Path(v.path).resolve(): v.area_id
            for v in s.exec(select(db.MapVersion).where(db.MapVersion.status == "published"))
        }

    class RecordingLocalizer(FakeLocalizer):
        def __init__(self, area_id, relation):
            super().__init__(relation)
            self.area_id = area_id

        def localize_features(self, frame):
            if recorded is not None:
                recorded.setdefault(self.area_id, []).append(float(frame.center_g[2]))
            return super().localize_features(frame)

    def loader(path: Path, **kwargs):
        area_id = path_to_area[Path(path).resolve()]
        return RecordingLocalizer(area_id, relations_by_area.get(area_id))

    return loader


def test_read_capture(tmp_path):
    pts = np.array([[1.0, 2.0, 4.0], [1.5, 2.0, 4.0], [1.5, 2.5, 2.0], [2.5, 2.5, 2.0]])
    yaws = [0.0, 90.0, -90.0, 180.0]
    segs = [0, 0, 1, 1]
    folder = _write_scan(tmp_path, "scan", 1, pts, yaws_deg=yaws, segments=segs, skip_features={1})
    cap = stair_survey.read_capture(folder, max_kp=1024, resize=1024, global_resize=512)
    assert len(cap.frames) == 3
    assert [f.name for f in cap.frames] == [
        "mapping/f0000.jpg",
        "mapping/f0002.jpg",
        "mapping/f0003.jpg",
    ]
    assert cap.frames[0].center_g == pytest.approx([1.0, 2.0, 4.0])
    assert cap.frames[0].heading_deg == pytest.approx(0.0, abs=1e-4)
    assert cap.frames[1].heading_deg == pytest.approx(-90.0, abs=1e-4)
    assert abs(abs(cap.frames[2].heading_deg) - 180.0) < 1e-4
    assert cap.frames[0].camera.model.name == "PINHOLE"
    assert cap.frames[0].camera.width == 640 and cap.frames[0].camera.height == 480
    assert list(cap.frames[0].camera.params) == pytest.approx([500.0, 500.0, 320.0, 240.0])
    assert len(cap.gaps) == 1
    assert cap.gaps[0][0] == 1
    assert cap.gaps[0][1] == pytest.approx(float(np.linalg.norm(pts[2] - pts[0])))

    missing = _write_scan(tmp_path, "scan", 2, pts, write_h5=False)
    with pytest.raises(FileNotFoundError):
        stair_survey.read_capture(missing, max_kp=1024, resize=1024, global_resize=512)


def test_survey_proposes_the_other_floor(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    job = _add_job(building.engine, "origin", "failed")
    cap_in_m = Pose4(0.5, -0.3, 0.2, 15.0)
    pts_c = _stair_walk_points(cap_pose_in_m=cap_in_m)
    _write_scan(tmp_path, "origin", job.id, pts_c)

    # origin berada pada IDENTITY di M; third berada pada TRUE_B_POSE di M.
    rel_origin = cap_in_m
    rel_third = TRUE_B_POSE.inverse().compose(cap_in_m)
    loader = _loader_for_maps(
        building.engine, {"origin": rel_origin, "member": None, "third": rel_third}
    )

    row = _queue_and_run(building.engine, [job.id], loader=loader)
    assert row.status == "done"
    assert row.error is None
    assert row.progress == pytest.approx(1.0)
    assert row.result_pose_id is not None
    assert row.summary["reference_floor_id"] == A
    assert row.summary["current_offset"] is None
    assert "single_scan" in row.summary["warnings"]

    with Session(building.engine) as s:
        pose = s.get(db.MapSetPose, row.result_pose_id)
        assert pose is not None
        assert pose.status == "proposed"
        assert pose.source == "stairs"
        assert pose.entry_id == 3
        assert pose.stats["reference_entry_id"] == 1
        assert pose.stats["reference_pose_id"] is not None
        dist = float(
            np.linalg.norm(
                np.array([pose.tx, pose.ty, pose.tz])
                - np.array([TRUE_B_POSE.tx, TRUE_B_POSE.ty, TRUE_B_POSE.tz])
            )
        )
        yaw_diff = abs((pose.yaw_deg - TRUE_B_POSE.yaw_deg + 180.0) % 360.0 - 180.0)
        assert dist <= 0.1
        assert yaw_diff <= 1.0
        # Pose berlaku pada ketiga anggota tidak berubah.
        applied_third = s.exec(
            select(db.MapSetPose).where(
                db.MapSetPose.entry_id == 3, db.MapSetPose.status == "applied"
            )
        ).first()
        assert applied_third is None


def test_photos_only_meet_their_own_floor(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    job = _add_job(building.engine, "origin", "done")
    pts_c = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", job.id, pts_c)

    seen: dict[str, list[float]] = {}
    loader = _loader_for_maps(
        building.engine,
        {"origin": IDENTITY, "member": None, "third": TRUE_B_POSE.inverse()},
        recorded=seen,
    )
    row = _queue_and_run(building.engine, [job.id], loader=loader)
    assert row.status == "done"
    assert seen["origin"] and all(z < 2.0 for z in seen["origin"])
    assert seen["third"] and all(z > 5.0 for z in seen["third"])


def test_connector_is_in_building_frame(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    job = _add_job(building.engine, "origin", "done")
    pts_c = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", job.id, pts_c)

    loader = _loader_for_maps(
        building.engine,
        {"origin": IDENTITY, "member": None, "third": TRUE_B_POSE.inverse()},
    )
    row = _queue_and_run(building.engine, [job.id], loader=loader)
    assert row.status == "done"
    conn = row.summary["connector"]
    assert conn is not None and len(conn) == 4
    assert conn[0]["floor_id"] == B and conn[0]["z"] is None
    assert conn[-1]["floor_id"] == A and conn[-1]["z"] is None
    # Bordes di tinggi lantai (2,0 m), bukan tinggi HP (3,5 m).
    assert conn[1]["floor_id"] is None and conn[1]["z"] == pytest.approx(2.0, abs=0.2)
    assert conn[2]["floor_id"] is None and conn[2]["z"] == pytest.approx(2.0, abs=0.2)
    assert conn[1]["z"] == conn[2]["z"]
    cleaned = mapset_content.clean_connector({"name": "Tangga", "kind": "stairs", "points": conn})
    assert len(cleaned["points"]) == 4
    assert 0 < len(row.summary["trace"]) <= 200
    assert min(p[2] for p in row.summary["trace"]) == pytest.approx(0.0, abs=0.2)
    assert max(p[2] for p in row.summary["trace"]) == pytest.approx(4.0, abs=0.2)


def test_both_floors_posed(building, tmp_path):
    _setup_two_floors(building)
    job = _add_job(building.engine, "origin", "done")
    pts_c = _stair_walk_points(cap_pose_in_m=IDENTITY)
    _write_scan(tmp_path, "origin", job.id, pts_c)

    # third sudah punya pose tz=4 di fixture building; kita beri selisih kecil 0,25 m.
    actual_rel = Pose4(0.25, 0.0, 4.0, 2.0).inverse()
    loader = _loader_for_maps(
        building.engine, {"origin": IDENTITY, "member": None, "third": actual_rel}
    )
    row = _queue_and_run(building.engine, [job.id], loader=loader)
    assert row.status == "done"
    assert row.result_pose_id is None
    assert row.summary["current_offset"] is not None
    assert row.summary["current_offset"][0] >= 0.2
    assert row.summary["current_offset"][2] == pytest.approx(2.0, abs=0.2)
    assert row.summary["connector"] is not None


def test_bad_scan_is_reported_not_fatal(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    good = _add_job(building.engine, "origin", "done")
    bad = _add_job(building.engine, "origin", "failed")
    pts_good = _stair_walk_points(cap_pose_in_m=IDENTITY)
    pts_bad = _stair_walk_points(cap_pose_in_m=Pose4(50.0, 0.0, 0.0, 0.0))
    _write_scan(tmp_path, "origin", good.id, pts_good)
    _write_scan(tmp_path, "origin", bad.id, pts_bad)

    with Session(building.engine) as s:
        path_to_area = {
            Path(v.path).resolve(): v.area_id
            for v in s.exec(select(db.MapVersion).where(db.MapVersion.status == "published"))
        }

    class SelectiveLocalizer(FakeLocalizer):
        def __init__(self, area_id, relation):
            super().__init__(relation)
            self.area_id = area_id

        def localize_features(self, frame):
            # Pemindaian kedua (x ~ -50) gagal dikenali di lantai atas.
            if self.area_id == "third" and frame.center_g[0] < -20.0:
                return FakeLocalizer(None).localize_features(frame)
            return super().localize_features(frame)

    def loader(path: Path, **kwargs):
        area = path_to_area[Path(path).resolve()]
        rel = {"origin": IDENTITY, "member": None, "third": TRUE_B_POSE.inverse()}[area]
        return SelectiveLocalizer(area, rel)

    row = _queue_and_run(building.engine, [good.id, bad.id], loader=loader)
    assert row.status == "done"
    assert row.result_pose_id is not None
    by_job = {s["job_id"]: s for s in row.summary["scans"]}
    assert by_job[good.id]["status"] == "ok"
    assert by_job[bad.id]["status"] == "floor_not_recognized"
    assert by_job[bad.id]["floor_id"] == B


def test_survey_failures(building, tmp_path):
    _setup_two_floors(building)

    # 1. Folder pemindaian hilang -> map_unavailable.
    missing_job = _add_job(building.engine, "origin", "failed")
    row = _queue_and_run(
        building.engine,
        [missing_job.id],
        loader=_loader_for_maps(building.engine, {"origin": IDENTITY, "third": IDENTITY}),
    )
    assert row.status == "failed" and row.error == "map_unavailable"

    # 2. Semua pemindaian buruk (datar -> no_level_change) -> no_usable_scan.
    flat_job = _add_job(building.engine, "origin", "failed")
    _write_scan(tmp_path, "origin", flat_job.id, _sample_points([(0, 0, 1.5), (10, 0, 1.5)]))
    row = _queue_and_run(
        building.engine,
        [flat_job.id],
        loader=_loader_for_maps(building.engine, {"origin": IDENTITY, "third": IDENTITY}),
    )
    assert row.status == "failed" and row.error == "no_usable_scan"
    assert row.summary["scans"][0]["status"] == "no_level_change"

    # 3. Dua pemindaian berselisih 1,2 m -> scans_disagree.
    _clear_applied_poses(building.engine, 3)
    j1 = _add_job(building.engine, "origin", "done")
    j2 = _add_job(building.engine, "origin", "done")
    _write_scan(tmp_path, "origin", j1.id, _stair_walk_points(cap_pose_in_m=IDENTITY))
    _write_scan(
        tmp_path,
        "origin",
        j2.id,
        _stair_walk_points(cap_pose_in_m=Pose4(100.0, 0.0, 0.0, 0.0)),
    )

    with Session(building.engine) as s:
        path_to_area = {
            Path(v.path).resolve(): v.area_id
            for v in s.exec(select(db.MapVersion).where(db.MapVersion.status == "published"))
        }

    class SplitLocalizer:
        def __init__(self, area):
            self.area = area

        def global_scores(self, descs):
            return np.ones(len(descs))

        def localize_features(self, frame):
            if self.area == "member":
                return FakeLocalizer(None).localize_features(frame)
            if self.area == "origin":
                rel = IDENTITY if frame.center_g[0] > -50 else Pose4(100.0, 0.0, 0.0, 0.0)
            else:
                rel = (
                    TRUE_B_POSE.inverse()
                    if frame.center_g[0] > -50
                    else Pose4(1.2 + 1.2, -0.8, 4.0, 22.0)
                    .inverse()
                    .compose(Pose4(100.0, 0.0, 0.0, 0.0))
                )
            self._rel = rel
            return FakeLocalizer(rel).localize_features(frame)

        def to_building(self, frame):
            return FakeLocalizer(self._rel).to_building(frame)

    row = _queue_and_run(
        building.engine,
        [j1.id, j2.id],
        loader=lambda path, **kw: SplitLocalizer(path_to_area[Path(path).resolve()]),
    )
    assert row.status == "failed" and row.error == "scans_disagree"
    assert row.result_pose_id is None
    assert len(row.summary["scans"]) == 2
    assert all(s["offset"] is not None for s in row.summary["scans"])

    # 4. Tidak ada lantai acuan -> no_reference_floor.
    _clear_applied_poses(building.engine, 1, 2, 3)
    row = _queue_and_run(
        building.engine,
        [j1.id],
        loader=_loader_for_maps(building.engine, {"origin": IDENTITY, "third": IDENTITY}),
    )
    assert row.status == "failed" and row.error == "no_reference_floor"


def test_tracking_gap(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    base_pts = _stair_walk_points(cap_pose_in_m=IDENTITY)
    mid_idx = int(np.argmin(np.abs(base_pts[:, 2] - 3.5)))
    hall_idx = 5  # di lorong lantai atas (z = 5.5)

    # 1. Putus di tangga dengan pindah 0,4 m -> ok + peringatan tracking_gap.
    pts_small = base_pts.copy()
    pts_small[mid_idx:] += np.array([0.4, 0.0, 0.0])
    segs_mid = [0 if i < mid_idx else 1 for i in range(len(pts_small))]
    j_small = _add_job(building.engine, "origin", "failed")
    _write_scan(tmp_path, "origin", j_small.id, pts_small, segments=segs_mid)
    # Catatan: segmen 1 (bawah) bergeser +0.4 di capture, sehingga origin melihatnya di -0.4.
    loader_small = _loader_for_maps(
        building.engine,
        {
            "origin": Pose4(-0.4, 0.0, 0.0, 0.0),
            "member": None,
            "third": TRUE_B_POSE.inverse(),
        },
    )
    row = _queue_and_run(building.engine, [j_small.id], loader=loader_small)
    assert row.status == "done"
    assert row.summary["scans"][0]["status"] == "ok"
    assert "tracking_gap" in row.summary["warnings"]

    # 2. Putus di tangga dengan pindah 2,5 m -> tracking_lost.
    pts_big = base_pts.copy()
    pts_big[mid_idx:] += np.array([2.5, 0.0, 0.0])
    j_big = _add_job(building.engine, "origin", "failed")
    _write_scan(tmp_path, "origin", j_big.id, pts_big, segments=segs_mid)
    row = _queue_and_run(building.engine, [j_big.id], loader=loader_small)
    assert row.status == "failed" and row.error == "no_usable_scan"
    assert row.summary["scans"][0]["status"] == "tracking_lost"

    # 3. Putus di lorong dengan pindah 3,0 m -> tidak diperiksa (tidak jadi tracking_lost/gap).
    pts_hall = base_pts.copy()
    pts_hall[:hall_idx] += np.array([3.0, 0.0, 0.0])
    segs_hall = [0 if i < hall_idx else 1 for i in range(len(pts_hall))]
    j_hall = _add_job(building.engine, "origin", "failed")
    _write_scan(tmp_path, "origin", j_hall.id, pts_hall, segments=segs_hall)
    loader_hall = _loader_for_maps(
        building.engine,
        {"origin": IDENTITY, "member": None, "third": TRUE_B_POSE.inverse()},
    )
    row = _queue_and_run(building.engine, [j_hall.id], loader=loader_hall)
    assert row.status == "done"
    assert row.summary["scans"][0]["status"] == "ok"
    assert "tracking_gap" not in row.summary["warnings"]


def test_deleted_inputs_end_the_survey(building, tmp_path):
    _setup_two_floors(building)
    job = _add_job(building.engine, "origin", "done")
    _write_scan(tmp_path, "origin", job.id, _stair_walk_points(cap_pose_in_m=IDENTITY))
    loader = _loader_for_maps(
        building.engine, {"origin": IDENTITY, "member": None, "third": TRUE_B_POSE.inverse()}
    )

    # Pekerjaan dihapus sebelum dijalankan.
    with Session(building.engine) as s:
        row = stair_survey.queue_survey(s, 1, B, A, [job.id], ADMIN)
        s.delete(s.get(db.MapJob, job.id))
        s.commit()
        sid = row.id
    stair_survey.run_survey(building.engine, sid, loader=loader)
    with Session(building.engine) as s:
        assert s.get(db.StairSurvey, sid).status == "failed"

    # Anggota di lantai B dihapus sebelum dijalankan.
    job_entry = _add_job(building.engine, "origin", "done")
    _write_scan(tmp_path, "origin", job_entry.id, _stair_walk_points(cap_pose_in_m=IDENTITY))
    with Session(building.engine) as s:
        row_entry = stair_survey.queue_survey(s, 1, B, A, [job_entry.id], ADMIN)
        s.delete(s.get(db.MapSetEntry, 3))
        s.commit()
        sid_entry = row_entry.id
    stair_survey.run_survey(building.engine, sid_entry, loader=loader)
    with Session(building.engine) as s:
        assert s.get(db.StairSurvey, sid_entry).status == "failed"

    # Lantai B dihapus sebelum dijalankan.
    job2 = _add_job(building.engine, "origin", "done")
    _write_scan(tmp_path, "origin", job2.id, _stair_walk_points(cap_pose_in_m=IDENTITY))
    with Session(building.engine) as s:
        row2 = stair_survey.queue_survey(s, 1, B, A, [job2.id], ADMIN)
        s.delete(s.get(db.MapSetFloor, B))
        s.commit()
        sid2 = row2.id
    stair_survey.run_survey(building.engine, sid2, loader=loader)
    with Session(building.engine) as s:
        assert s.get(db.StairSurvey, sid2).status == "failed"


def test_recover_and_loop(building, tmp_path, monkeypatch):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    j1 = _add_job(building.engine, "origin", "failed")
    j2 = _add_job(building.engine, "origin", "done")
    _write_scan(tmp_path, "origin", j2.id, _stair_walk_points(cap_pose_in_m=IDENTITY))

    # 1. Baris running dipulihkan menjadi failed/interrupted saat startup.
    with Session(building.engine) as s:
        stuck = db.StairSurvey(
            map_set_id=1,
            upper_floor_id=B,
            lower_floor_id=A,
            job_ids=[j1.id],
            status="running",
            created_by=ADMIN,
        )
        s.add(stuck)
        s.commit()
        stuck_id = stuck.id

    with monkeypatch.context() as mp:
        mp.setattr(active_map, "serving_area", lambda: "not-served")
        mp.setattr(stair_survey, "survey_loop", lambda _e, stop: stop.wait(1))
        mp.setattr("server.mapset_registration.registration_loop", lambda _e, stop: stop.wait(1))
        mp.setitem(app.dependency_overrides, auth.current_user, lambda: ADMIN)
        with TestClient(app):
            with Session(building.engine) as s:
                recovered = s.get(db.StairSurvey, stuck_id)
                assert recovered.status == "failed"
                assert recovered.error == "interrupted"

    # 2. Loop melanjutkan ke baris berikutnya setelah satu gagal.
    stop = threading.Event()
    loader = _loader_for_maps(
        building.engine, {"origin": IDENTITY, "member": None, "third": TRUE_B_POSE.inverse()}
    )
    with Session(building.engine) as s:
        first = stair_survey.queue_survey(s, 1, B, A, [j1.id], ADMIN)
        s.commit()
        first_id = first.id

    ran: list[int] = []

    def run_and_enqueue(engine, sid):
        ran.append(sid)
        stair_survey.run_survey(engine, sid, loader=loader)
        if sid == first_id:
            with Session(engine) as s:
                nxt = stair_survey.queue_survey(s, 1, B, A, [j2.id], ADMIN)
                s.commit()
                nonlocal second_id
                second_id = nxt.id
        else:
            stop.set()

    second_id = -1
    stair_survey.survey_loop(building.engine, stop, interval=0, run=run_and_enqueue)
    assert ran == [first_id, second_id]
    with Session(building.engine) as s:
        assert s.get(db.StairSurvey, first_id).status == "failed"
        assert s.get(db.StairSurvey, second_id).status == "done"


def test_vertical_pitch_frames_do_not_crash(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    job = _add_job(building.engine, "origin", "failed")
    pts = _stair_walk_points(cap_pose_in_m=IDENTITY)
    folder = _write_scan(tmp_path, "origin", job.id, pts)
    # Putar kamera menghadap lurus ke bawah (+Z Unity -> -Y Unity) supaya heading_deg None.
    down_quat = [math.sqrt(0.5), 0.0, 0.0, math.sqrt(0.5)]
    lines = []
    for line in (folder / "capture" / "frames.jsonl").read_text(encoding="utf-8").splitlines():
        rec = json.loads(line)
        rec["rotation_xyzw"] = down_quat
        lines.append(json.dumps(rec))
    (folder / "capture" / "frames.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")

    loader = _loader_for_maps(
        building.engine, {"origin": IDENTITY, "member": None, "third": TRUE_B_POSE.inverse()}
    )
    row = _queue_and_run(building.engine, [job.id], loader=loader)
    assert row.status == "failed"
    assert row.error == "no_usable_scan"
    assert row.summary["scans"][0]["status"] == "floor_not_recognized"


def test_two_agreeing_scans_share_loaded_localizer(building, tmp_path):
    _setup_two_floors(building)
    _clear_applied_poses(building.engine, 3)
    j1 = _add_job(building.engine, "origin", "done")
    j2 = _add_job(building.engine, "origin", "done")
    _write_scan(tmp_path, "origin", j1.id, _stair_walk_points(cap_pose_in_m=IDENTITY))
    _write_scan(
        tmp_path,
        "origin",
        j2.id,
        _stair_walk_points(cap_pose_in_m=Pose4(0.15, -0.05, 0.02, 1.5)),
    )

    loads: dict[str, int] = {}
    with Session(building.engine) as s:
        path_to_area = {
            Path(v.path).resolve(): v.area_id
            for v in s.exec(select(db.MapVersion).where(db.MapVersion.status == "published"))
        }
    cap2 = Pose4(0.15, -0.05, 0.02, 1.5)
    b2 = Pose4(
        TRUE_B_POSE.tx + 0.2, TRUE_B_POSE.ty, TRUE_B_POSE.tz + 0.05, TRUE_B_POSE.yaw_deg + 1.0
    )

    class TwoScanLocalizer:
        def __init__(self, area):
            self.area = area
            self._rel = None

        def global_scores(self, descs):
            return np.ones(len(descs))

        def localize_features(self, frame):
            if self.area == "member":
                return FakeLocalizer(None).localize_features(frame)
            is_second = (
                abs(frame.center_g[2] - 5.48) < 0.015 or abs(frame.center_g[2] - 1.48) < 0.015
            )
            if self.area == "origin":
                rel = cap2 if is_second else IDENTITY
            else:
                rel = b2.inverse().compose(cap2) if is_second else TRUE_B_POSE.inverse()
            self._rel = rel
            return FakeLocalizer(rel).localize_features(frame)

        def to_building(self, frame):
            return FakeLocalizer(self._rel).to_building(frame)

    def loader(path: Path, **kwargs):
        area = path_to_area[Path(path).resolve()]
        loads[area] = loads.get(area, 0) + 1
        return TwoScanLocalizer(area)

    row = _queue_and_run(building.engine, [j1.id, j2.id], loader=loader)
    assert row.status == "done"
    assert row.result_pose_id is not None
    assert "single_scan" not in row.summary["warnings"]
    assert len(row.summary["scans"]) == 2
    assert all(s["status"] == "ok" and s["offset"] is not None for s in row.summary["scans"])
    # Tiap peta dimuat paling banyak sekali walau ada 2 pemindaian.
    assert loads == {"origin": 1, "member": 1, "third": 1}
