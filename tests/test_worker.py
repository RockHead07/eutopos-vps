"""Uji pekerja dengan perintah subprocess palsu: tanpa GPU, tanpa hloc."""

import json
import shutil
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import cv2
import numpy as np
import pytest
from mp4_builder import mp4
from sqlmodel import Session, SQLModel, create_engine, select

from server import jobs, pipeline, worker
from server.db import MapJob, MapVersion, publish, register
from server.map_layout import required_files


@pytest.fixture
def session():
    engine = create_engine("sqlite://")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        from server.db import Area
        from tests.conftest import make_building

        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.add(Area(id="other", name="Other", building_id=bld.id))
        s.commit()
        yield s


def fake_runner(calls, fail_on=None, inspect='{"parts": [], "accepted": 20}'):
    """Meniru alat spike: buat berkas yang biasanya ditulis tiap skrip."""

    def run(argv, log):
        script = Path(argv[1]).name
        calls.append(script)
        if script == fail_on:
            raise worker.StageError(f"command failed (exit 1): {script}")
        if script == "run.py":
            map_dir = Path(argv[argv.index("--out") + 1])
            for p in required_files(map_dir, 1024, 1024, 512):
                p.parent.mkdir(parents=True, exist_ok=True)
                p.touch()
            (pipeline.run_dir(map_dir) / "summary.json").write_text('{"map_registered": 80}')
        if script == "inspect_map.py":
            Path(argv[argv.index("--json") + 1]).write_text(inspect)

    return run


def make_inputs(tmp_path):
    data, maps = tmp_path / "data", tmp_path / "maps"
    (data / "uploads").mkdir(parents=True)
    uploaded = data / "uploads" / "abc"
    uploaded.write_bytes(b"video")
    own = tmp_path / "pemilik" / "v2.mp4"  # berkas milik pemilik, diberikan lewat CLI
    own.parent.mkdir()
    own.write_bytes(b"video")
    frames = tmp_path / "frames"
    frames.mkdir()
    (frames / "f_00000.jpg").write_bytes(b"jpg")
    videos = [
        {"path": str(uploaded), "role": "peta"},
        {"path": str(own), "role": "uji"},
        {"path": str(frames), "role": "peta"},
    ]
    return data, maps, uploaded, own, videos


def queued(session, videos, created_by="cli"):
    job = jobs.create_job(session, "floor10", "Lantai 10", created_by, videos, "queued")
    jobs.claim_next(session)
    return job


def test_extract_commands_split_by_role(tmp_path):
    v1, v2 = tmp_path / "v1.mp4", tmp_path / "v2.mp4"
    v1.touch()
    v2.touch()
    videos = [{"path": str(v1), "role": "peta"}, {"path": str(v2), "role": "uji"}]
    cmds = pipeline.extract_commands(videos, tmp_path / "ds")
    assert [c[c.index("--fps") + 1] for c in cmds] == ["2.0", "0.5"]
    assert cmds[0][cmds[0].index("--out") + 1].endswith("mapping")
    assert cmds[1][cmds[1].index("--out") + 1].endswith("query")


def test_build_command_matches_service_settings(tmp_path):
    cmd = pipeline.build_command(tmp_path / "ds", tmp_path / "map")
    for flag, value in [("--max-kp", "1024"), ("--resize", "1024"), ("--global-resize", "512")]:
        assert cmd[cmd.index(flag) + 1] == value
    assert cmd[cmd.index("--seq") + 1] == "10"
    assert cmd[cmd.index("--detection-threshold") + 1] == "0.01"
    # retrieval selalu, supaya global-r512.h5 ada juga untuk peta kecil (<= 30 frame)
    assert cmd[cmd.index("--exhaustive-max") + 1] == "0"


def test_build_command_without_poses_is_unchanged(tmp_path):
    cmd = pipeline.build_command(tmp_path / "ds", tmp_path / "map")
    for flag, value in [("--max-kp", "1024"), ("--resize", "1024"), ("--global-resize", "512")]:
        assert cmd[cmd.index(flag) + 1] == value
    assert cmd[cmd.index("--seq") + 1] == "10"
    assert cmd[cmd.index("--detection-threshold") + 1] == "0.01"
    assert cmd[cmd.index("--exhaustive-max") + 1] == "0"
    assert "--arcore-poses" not in cmd


def test_build_command_with_poses(tmp_path):
    poses = tmp_path / "map" / "capture" / "frames.jsonl"
    cmd = pipeline.build_command(tmp_path / "ds", tmp_path / "map", arcore_poses=poses)
    assert cmd[-2:] == ["--arcore-poses", str(poses)]


def test_process_success_registers_candidate_and_spares_cli_files(session, tmp_path):
    data, maps, uploaded, own, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    calls = []

    worker.process(session, job, data, maps, runner=fake_runner(calls), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    assert calls == ["extract_frames.py", "extract_frames.py", "run.py", "inspect_map.py"]
    v = session.get(MapVersion, job.map_version_id)
    assert (v.status, v.path) == ("candidate", str(maps / "floor10" / f"job-{job.id}"))
    assert {k: v for k, v in job.summary.items() if k != "report"} == {
        "run": {"map_registered": 80},
        "inspect": {"parts": [], "accepted": 20},
        "align": {"status": "skipped", "reason": "no_frames"},
        "gate": {
            "decision": "hold",
            "reasons": [{"code": "no_test_photos", "message": "No test photos were provided"}],
            "warnings": [],
            "queries": 0,
            "accepted": 20,
        },
    }
    assert job.summary["report"]["version"] == 1
    assert not uploaded.exists()  # video unggahan dihapus setelah ekstraksi
    assert own.exists()  # berkas CLI di luar uploads tidak pernah dihapus
    assert (data / "jobs" / str(job.id) / "dataset" / "mapping" / "f_00000.jpg").exists()


def test_process_failure_keeps_stage_and_log(session, tmp_path):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    runner = fake_runner([], fail_on="run.py")
    worker.process(session, job, data, maps, runner=runner, free_bytes=lambda p: 10**12)
    assert (job.status, job.stage) == ("failed", "build")
    assert "run.py" in job.error
    assert job.map_version_id is None


def test_process_refuses_when_disk_is_low(session, tmp_path):
    data, maps, uploaded, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    calls = []
    worker.process(session, job, data, maps, runner=fake_runner(calls), free_bytes=lambda p: 10)
    assert (job.status, job.stage) == ("failed", "extract")
    assert "free disk" in job.error and calls == []
    assert not uploaded.exists()  # pekerjaan gagal tidak pernah diulang, video tidak ditinggal


def host(free_gb, stale=False, mount="C:"):
    return worker.HostDisk(
        mount=mount,
        total_bytes=500 * 1024**3,
        used_bytes=0,
        free_bytes=int(free_gb * 1024**3),
        total_gb=500.0,
        used_gb=0.0,
        free_gb=float(free_gb),
        percent=0.0,
        age_s=0.0,
        stale=stale,
    )


def run_with_host(session, tmp_path, host_disk):
    data, maps, uploaded, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    calls = []
    worker.process(
        session,
        job,
        data,
        maps,
        runner=fake_runner(calls),
        free_bytes=lambda p: 10**12,
        host_disk=lambda m: host_disk,
    )
    return job, calls, uploaded


def test_process_refuses_when_the_host_drive_is_low_even_if_the_virtual_disk_looks_empty(
    session, tmp_path
):
    job, calls, uploaded = run_with_host(session, tmp_path, host(12))
    assert (job.status, job.stage) == ("failed", "extract")
    assert "host drive C:" in job.error and calls == []
    assert not uploaded.exists()  # sama seperti penolakan disk virtual: video tidak ditinggal


def test_process_runs_when_the_host_drive_has_room(session, tmp_path):
    job, calls, _ = run_with_host(session, tmp_path, host(31))
    assert job.status != "failed" and calls


def test_process_ignores_a_stale_host_feed(session, tmp_path):
    job, calls, _ = run_with_host(session, tmp_path, host(5, stale=True))
    assert job.status != "failed" and calls  # angka basi bukan dasar untuk menolak


def test_process_runs_without_any_host_feed(session, tmp_path):
    job, calls, _ = run_with_host(session, tmp_path, None)
    assert job.status != "failed" and calls


def test_default_host_check_reads_the_feed_next_to_the_maps(session, tmp_path):
    data, maps, _, _, videos = make_inputs(tmp_path)
    maps.mkdir(exist_ok=True)
    (maps / ".host-disk.json").write_text(
        json.dumps(
            {
                "mount": "C:",
                "total_bytes": 500 * 1024**3,
                "free_bytes": 8 * 1024**3,
                "updated_at": int(time.time()),
            }
        ),
        encoding="utf-8",
    )
    job = queued(session, videos)
    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)
    assert job.status == "failed" and "host drive" in job.error


def test_process_reports_missing_input(session, tmp_path):
    data, maps, *_ = make_inputs(tmp_path)
    job = queued(session, [{"path": str(tmp_path / "tidak-ada.mp4"), "role": "peta"}])
    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)
    assert job.status == "failed" and "tidak-ada.mp4" in job.error


def test_run_appends_command_and_raises_on_failure(tmp_path):
    log = tmp_path / "log.txt"
    with pytest.raises(worker.StageError, match="exit 3"):
        worker.run([sys.executable, "-c", "print('halo'); raise SystemExit(3)"], log)
    text = log.read_text(encoding="utf-8")
    assert text.startswith("$ ") and "halo" in text


def test_megaloc_hub_repo_is_trusted_once(tmp_path, monkeypatch):
    import torch

    from server.localizer import trust_megaloc_hub_repo

    monkeypatch.setattr(torch.hub, "get_dir", lambda: str(tmp_path / "hub"))
    trust_megaloc_hub_repo()
    trust_megaloc_hub_repo()
    trusted = (tmp_path / "hub" / "trusted_list").read_text(encoding="utf-8").split()
    assert trusted == ["gmberton_MegaLoc"]


def test_error_keeps_message_when_log_is_long(session, tmp_path):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    log = data / "jobs" / str(job.id) / "log.txt"
    log.parent.mkdir(parents=True)
    log.write_text("".join("x" * 120 + "\n" for _ in range(60)), encoding="utf-8")
    runner = fake_runner([], fail_on="run.py")
    worker.process(session, job, data, maps, runner=runner, free_bytes=lambda p: 10**12)
    assert job.error.startswith("command failed (exit 1): run.py")
    assert len(job.error) <= jobs.ERROR_MAX


def test_worker_session_holds_no_transaction_during_stage(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'w.db'}")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        from server.db import Area
        from tests.conftest import make_building

        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.commit()
    with worker.worker_session(engine) as s:
        job = queued(s, [{"path": str(tmp_path), "role": "peta"}])
        jobs.set_stage(s, job, "build")
        assert not s.in_transaction()  # subprocess berjam-jam tidak boleh menahan transaksi
        assert job.stage == "build"


def test_delete_upload_files_removes_data_and_info(tmp_path):
    uploads = tmp_path / "uploads"
    uploads.mkdir()
    for name in ["job1-v0-abc", "job1-v0-abc.info", "lain"]:
        (uploads / name).write_text("x")
    worker.delete_upload_files(["job1-v0-abc", "../lain"], uploads)
    assert sorted(p.name for p in uploads.iterdir()) == ["lain"]


def test_failed_job_still_deletes_uploaded_videos(session, tmp_path):
    data, maps, uploaded, own, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    runner = fake_runner([], fail_on="extract_frames.py")
    worker.process(session, job, data, maps, runner=runner, free_bytes=lambda p: 10**12)
    assert job.status == "failed"
    assert not uploaded.exists() and own.exists()  # privasi: video unggahan tidak tertinggal


def test_inspect_command_links_plotly_once(tmp_path):
    cmd = pipeline.inspect_command(tmp_path / "map")
    assert cmd[cmd.index("--plotly-url") + 1] == "/assets/plotly.min.js"


def finished_job(session, maps, area="floor10"):
    videos = [{"name": "a", "role": "peta", "size": 1}]
    job = jobs.create_job(session, area, "L10", "a@x.id", videos)
    map_dir = maps / area / f"job-{job.id}"
    map_dir.mkdir(parents=True)
    (map_dir / "report.html").write_text("peta")
    version = register(session, area, "L10", str(map_dir))
    jobs.finish(session, job, version.id, {})
    return job, version, map_dir


def test_purge_removes_the_map_and_rows_but_keeps_the_frames(session, tmp_path):
    data, maps = tmp_path / "data", tmp_path / "maps"
    job, version, map_dir = finished_job(session, maps)
    frames = data / "jobs" / str(job.id) / "dataset"
    frames.mkdir(parents=True)
    (frames / "f.jpg").write_text("jpg")
    jobs.request_delete(session, job)
    assert [j.id for j in jobs.deleting(session)] == [job.id]

    worker.purge(session, job, maps)

    assert not map_dir.exists()
    assert (frames / "f.jpg").exists()  # masukan yang bisa membangun ulang peta tetap ada
    assert session.get(MapJob, job.id) is None
    assert session.get(MapVersion, version.id) is None
    assert jobs.deleting(session) == []


def test_purge_never_deletes_outside_the_maps_folder(session, tmp_path):
    maps = tmp_path / "maps"
    maps.mkdir()
    outside = tmp_path / "outside" / "job-1"
    outside.mkdir(parents=True)
    (outside / "penting.txt").write_text("jangan hapus")
    job = MapJob(area_id="../outside", created_by="a@x.id", status="deleting", videos=[])
    session.add(job)
    session.commit()

    worker.purge(session, job, maps)

    assert (outside / "penting.txt").exists()
    assert session.get(MapJob, job.id).status == "failed"
    assert "outside the maps folder" in session.get(MapJob, job.id).error


def test_purge_refuses_a_published_version(session, tmp_path):
    maps = tmp_path / "maps"
    job, version, map_dir = finished_job(session, maps)
    publish(session, version.id, by="a@x.id")
    jobs.request_delete(session, job)

    worker.purge(session, job, maps)

    assert (map_dir / "report.html").exists()
    assert session.get(MapVersion, version.id) is not None
    assert session.get(MapJob, job.id).status == "failed"
    assert "published" in session.get(MapJob, job.id).error


def test_purge_survives_a_missing_map_folder(session, tmp_path):
    maps = tmp_path / "maps"
    job, _, map_dir = finished_job(session, maps)
    shutil.rmtree(map_dir)
    jobs.request_delete(session, job)

    worker.purge(session, job, maps)

    assert session.get(MapJob, job.id) is None


def test_purge_removes_partial_tusd_upload_files(session, tmp_path):
    maps, uploads = tmp_path / "maps", tmp_path / "uploads"
    maps.mkdir()
    uploads.mkdir()
    uid = "job1-v0-abcdef123456"
    (uploads / uid).write_bytes(b"partial video data")
    (uploads / f"{uid}.info").write_text('{"ID":"job1-v0-abcdef123456"}')

    videos = [
        {"name": "loop.mp4", "role": "peta", "size": 100, "upload_id": uid, "uploaded": False}
    ]
    job = jobs.create_job(session, "floor10", "L10", "a@x.id", videos, status="uploading")
    jobs.request_delete(session, job)

    worker.purge(session, job, maps, uploads=uploads)

    assert not (uploads / uid).exists()
    assert not (uploads / f"{uid}.info").exists()
    assert session.get(MapJob, job.id) is None


WHEN = datetime(2026, 10, 1, 4, 15, 49, tzinfo=UTC)


def real_jpeg(path, w=1280, h=720):
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(path), np.full((h, w, 3), 90, dtype=np.uint8))


def test_process_records_when_each_video_was_shot_before_deleting_it(session, tmp_path):
    data, maps, uploaded, _, videos = make_inputs(tmp_path)
    uploaded.write_bytes(mp4(WHEN))  # video unggahan yang membawa waktu rekam
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    assert not uploaded.exists()  # videonya tetap dihapus, waktunya sudah tercatat
    got = {Path(v["path"]).name: v["recorded_at"] for v in job.videos}
    assert got["abc"] == WHEN.isoformat()
    assert got["v2.mp4"] is None  # "video" CLI tanpa metadata: tidak diketahui, bukan tebakan
    assert got["frames"] is None  # folder frame tidak punya waktu rekam


def test_recorded_time_survives_a_failed_job(session, tmp_path):
    data, maps, uploaded, _, videos = make_inputs(tmp_path)
    uploaded.write_bytes(mp4(WHEN))
    job = queued(session, videos)

    worker.process(
        session,
        job,
        data,
        maps,
        runner=fake_runner([], fail_on="run.py"),
        free_bytes=lambda p: 10**12,
    )

    assert job.status == "failed"
    assert job.videos[0]["recorded_at"] == WHEN.isoformat()


def test_process_writes_a_small_preview_next_to_the_map(session, tmp_path):
    data, maps, _, _, videos = make_inputs(tmp_path)
    real_jpeg(tmp_path / "frames" / "f_00000.jpg")
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    preview = maps / "floor10" / f"job-{job.id}" / "preview.jpg"
    assert job.status == "done", job.error
    assert cv2.imread(str(preview)).shape[1] == 640


def test_job_still_succeeds_when_no_preview_can_be_made(session, tmp_path):
    data, maps, _, _, videos = make_inputs(tmp_path)  # frame palsu: bukan gambar sungguhan
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    assert not (maps / "floor10" / f"job-{job.id}" / "preview.jpg").exists()


def keep_frames(data, job, name="v_00000.jpg", real=True):
    frame = data / "jobs" / str(job.id) / "dataset" / "mapping" / name
    if real:
        real_jpeg(frame)
    else:
        frame.parent.mkdir(parents=True, exist_ok=True)
        frame.write_bytes(b"bukan gambar")


def test_backfill_makes_previews_only_where_missing(session, tmp_path):
    data, maps = tmp_path / "data", tmp_path / "maps"
    a, _, a_dir = finished_job(session, maps)
    b, _, b_dir = finished_job(session, maps)
    keep_frames(data, a)
    keep_frames(data, b)
    (b_dir / "preview.jpg").write_bytes(b"sudah ada")

    assert worker.backfill_previews(session, data, maps) == (1, 0)

    assert (a_dir / "preview.jpg").stat().st_size > 20
    assert (b_dir / "preview.jpg").read_bytes() == b"sudah ada"  # tidak ditimpa
    assert worker.backfill_previews(session, data, maps) == (0, 0)  # aman diulang


def test_backfill_counts_jobs_whose_frames_are_gone(session, tmp_path):
    data, maps = tmp_path / "data", tmp_path / "maps"
    _, _, gone_dir = finished_job(session, maps)  # frame sudah tidak ada
    bad, _, _ = finished_job(session, maps)
    keep_frames(data, bad, real=False)
    assert worker.backfill_previews(session, data, maps) == (0, 2)
    assert not (gone_dir / "preview.jpg").exists()


def test_backfill_never_recreates_a_deleted_map_folder(session, tmp_path):
    data, maps = tmp_path / "data", tmp_path / "maps"
    job, _, map_dir = finished_job(session, maps)
    keep_frames(data, job)
    shutil.rmtree(map_dir)
    assert worker.backfill_previews(session, data, maps) == (0, 0)
    assert not map_dir.exists()


def test_backfill_ignores_jobs_outside_the_maps_folder(session, tmp_path):
    data, maps = tmp_path / "data", tmp_path / "maps"
    maps.mkdir()
    outside = tmp_path / "outside" / "job-1"
    outside.mkdir(parents=True)
    job = MapJob(area_id="../outside", created_by="a@x.id", status="done", videos=[])
    session.add(job)
    session.commit()
    keep_frames(data, job)
    assert worker.backfill_previews(session, data, maps) == (0, 0)
    assert list(outside.iterdir()) == []


class FakeGpuLock:
    def __init__(self, on_enter=None, error=None):
        self.held = False
        self.events = []
        self.on_enter = on_enter
        self.error = error

    def __enter__(self):
        self.events.append("enter")
        if self.on_enter is not None:
            self.on_enter()
        if self.error is not None:
            raise self.error
        self.held = True

    def __exit__(self, exc_type, exc, traceback):
        assert self.held
        self.held = False
        self.events.append("exit")


def test_process_holds_the_lock_around_every_stage(session, tmp_path, monkeypatch):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    gate = FakeGpuLock()
    calls = []
    delegate = fake_runner(calls)
    original_stage, original_finish = jobs.set_stage, jobs.finish

    def run_held(argv, log):
        assert gate.held
        delegate(argv, log)

    def free_held(path):
        assert gate.held
        return 10**12

    def host_held(path):
        assert gate.held
        return None

    def set_stage(s, j, stage):
        assert gate.held is (stage != "gpu_wait")
        original_stage(s, j, stage)

    def finish(*args, **kwargs):
        assert gate.held
        original_finish(*args, **kwargs)

    monkeypatch.setattr(jobs, "set_stage", set_stage)
    monkeypatch.setattr(jobs, "finish", finish)
    worker.process(
        session,
        job,
        data,
        maps,
        runner=run_held,
        free_bytes=free_held,
        host_disk=host_held,
        lock=lambda: gate,
    )
    assert job.status == "done", job.error
    assert calls == ["extract_frames.py", "extract_frames.py", "run.py", "inspect_map.py"]
    assert gate.held is False
    assert gate.events == ["enter", "exit"]


def test_process_sets_gpu_wait_before_blocking_then_extract(session, tmp_path, monkeypatch):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    stages = []
    original = jobs.set_stage

    def before_enter():
        assert job.stage == "gpu_wait"
        assert stages == ["gpu_wait"]

    def set_stage(s, j, stage):
        stages.append(stage)
        original(s, j, stage)

    monkeypatch.setattr(jobs, "set_stage", set_stage)
    gate = FakeGpuLock(on_enter=before_enter)
    worker.process(
        session,
        job,
        data,
        maps,
        runner=fake_runner([]),
        free_bytes=lambda p: 10**12,
        lock=lambda: gate,
    )
    assert job.status == "done", job.error
    assert stages == ["gpu_wait", "extract", "build", "inspect", "register", "align", "gate"]
    assert gate.events == ["enter", "exit"]


@pytest.mark.parametrize(
    ("fail_on", "stage"),
    [("extract_frames.py", "extract"), ("run.py", "build"), ("inspect_map.py", "inspect")],
)
def test_process_releases_the_lock_when_a_stage_fails(
    session, tmp_path, monkeypatch, fail_on, stage
):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    gate = FakeGpuLock()
    original_fail = jobs.fail

    def fail(*args, **kwargs):
        assert gate.held is False
        assert gate.events == ["enter", "exit"]
        original_fail(*args, **kwargs)

    monkeypatch.setattr(jobs, "fail", fail)
    worker.process(
        session,
        job,
        data,
        maps,
        runner=fake_runner([], fail_on=fail_on),
        free_bytes=lambda p: 10**12,
        lock=lambda: gate,
    )
    assert (job.status, job.stage) == ("failed", stage)
    assert fail_on in job.error
    assert gate.held is False
    assert gate.events == ["enter", "exit"]


def test_process_fails_the_job_when_the_lock_cannot_be_acquired(session, tmp_path):
    data, maps, uploaded, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    calls = []
    gate = FakeGpuLock(error=RuntimeError("GPU lock unavailable"))
    worker.process(
        session,
        job,
        data,
        maps,
        runner=fake_runner(calls),
        free_bytes=lambda p: 10**12,
        lock=lambda: gate,
    )
    assert (job.status, job.stage) == ("failed", "gpu_wait")
    assert "GPU lock unavailable" in job.error
    assert calls == [] and gate.events == ["enter"] and gate.held is False
    assert not uploaded.exists()


def test_process_default_lock_is_built_from_the_session_bind(session, tmp_path, monkeypatch):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    gate = FakeGpuLock()
    binds = []

    def fake(engine):
        binds.append(engine)
        return gate

    monkeypatch.setattr(worker, "gpu_lock", fake)
    worker.process(
        session,
        job,
        data,
        maps,
        runner=fake_runner([]),
        free_bytes=lambda p: 10**12,
    )
    assert job.status == "done", job.error
    assert len(binds) == 1 and binds[0] is session.get_bind()
    assert gate.events == ["enter", "exit"] and gate.held is False


def test_process_without_a_lock_argument_still_works_on_sqlite(session, tmp_path):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    worker.process(
        session,
        job,
        data,
        maps,
        runner=fake_runner([]),
        free_bytes=lambda p: 10**12,
    )
    assert job.status == "done", job.error


def test_purge_removes_the_splat_work_folder_but_keeps_the_frames(session, tmp_path):
    """Pembangunan 3D yang gagal meninggalkan PLY ratusan MB di data/jobs/<id>/splat."""
    data, maps = tmp_path / "data", tmp_path / "maps"
    job, _version, _map_dir = finished_job(session, maps)
    jobdir = data / "jobs" / str(job.id)
    (jobdir / "dataset").mkdir(parents=True)
    (jobdir / "dataset" / "f.jpg").write_text("jpg")
    (jobdir / "splat" / "result" / "ply").mkdir(parents=True)
    (jobdir / "splat" / "result" / "ply" / "point_cloud_29999.ply").write_text("ply")
    jobs.request_delete(session, job)

    worker.purge(session, job, maps, data=data)

    assert not (jobdir / "splat").exists()
    assert (jobdir / "dataset" / "f.jpg").exists()  # frame tetap: masukan pembangunan ulang
    assert session.get(MapJob, job.id) is None


def test_purge_works_when_there_is_no_splat_work_folder(session, tmp_path):
    data, maps = tmp_path / "data", tmp_path / "maps"
    job, _version, map_dir = finished_job(session, maps)
    jobs.request_delete(session, job)

    worker.purge(session, job, maps, data=data)

    assert session.get(MapJob, job.id) is None
    assert not map_dir.exists()


def test_purge_never_follows_a_symlinked_splat_folder(session, tmp_path):
    """Folder splat berupa symlink tidak diikuti: target tidak disentuh, penghapusan tetap jalan."""
    data, maps = tmp_path / "data", tmp_path / "maps"
    job, _version, map_dir = finished_job(session, maps)
    jobdir = data / "jobs" / str(job.id)
    jobdir.mkdir(parents=True)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "keep.txt").write_text("keep")
    try:
        (jobdir / "splat").symlink_to(elsewhere, target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("sistem ini tidak mengizinkan membuat symlink")
    jobs.request_delete(session, job)

    worker.purge(session, job, maps, data=data)

    assert (elsewhere / "keep.txt").read_text() == "keep"
    assert session.get(MapJob, job.id) is None
    assert not map_dir.exists()


# --- Task 9: pemicu 3D setelah peta jadi ---------------------------------------------------------


def splat_rows(session):
    from server.db import SplatJob

    return session.exec(select(SplatJob)).all()


def test_finishing_a_map_job_enqueues_a_splat_job_when_auto_is_on(session, tmp_path, monkeypatch):
    monkeypatch.setenv("EUTOPOS_SPLAT_AUTO", "1")
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    rows = splat_rows(session)
    assert [(r.map_version_id, r.status) for r in rows] == [(job.map_version_id, "queued")]


def test_finishing_a_map_job_enqueues_nothing_by_default(session, tmp_path, monkeypatch):
    monkeypatch.delenv("EUTOPOS_SPLAT_AUTO", raising=False)
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    assert splat_rows(session) == []


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("1", True),
        ("true", True),
        ("YES", True),
        (" on ", True),
        ("0", False),
        ("", False),
        ("false", False),
        ("no", False),
        ("2", False),
    ],
)
def test_splat_auto_flag_parsing(monkeypatch, value, expected):
    monkeypatch.setenv("EUTOPOS_SPLAT_AUTO", value)
    assert worker.splat_auto_enabled() is expected


def test_enqueue_failure_does_not_fail_the_map_job(session, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("EUTOPOS_SPLAT_AUTO", "1")

    def boom(*args, **kwargs):
        raise RuntimeError("database hiccup")

    monkeypatch.setattr(worker.splat_jobs, "enqueue", boom)
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    session.refresh(job)
    assert (job.status, job.error) == ("done", None)
    assert session.get(MapVersion, job.map_version_id) is not None
    assert "database hiccup" in capsys.readouterr().err


def test_failed_map_job_enqueues_nothing(session, tmp_path, monkeypatch):
    monkeypatch.setenv("EUTOPOS_SPLAT_AUTO", "1")
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    runner = fake_runner([], fail_on="run.py")
    worker.process(session, job, data, maps, runner=runner, free_bytes=lambda p: 10**12)

    assert job.status == "failed"
    assert splat_rows(session) == []


def test_splat_job_is_for_the_new_version_not_the_map_job_id(session, tmp_path, monkeypatch):
    monkeypatch.setenv("EUTOPOS_SPLAT_AUTO", "1")
    register(session, "other", "Other", str(tmp_path / "maps" / "other" / "job-0"))
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    assert job.map_version_id != job.id  # ids sengaja berbeda supaya salah ambil id terlihat
    assert [r.map_version_id for r in splat_rows(session)] == [job.map_version_id]


@pytest.mark.filterwarnings("ignore::sqlalchemy.exc.SAWarning")
def test_enqueue_that_breaks_the_transaction_leaves_the_session_usable(
    session, tmp_path, monkeypatch
):
    monkeypatch.setenv("EUTOPOS_SPLAT_AUTO", "1")

    def poison(sess, version_id, params=None):
        # kunci utama ganda: commit gagal dan sesi harus di-rollback sebelum dipakai lagi
        sess.add(MapVersion(id=version_id, area_id="floor10", version=99, path="/x"))
        sess.commit()

    monkeypatch.setattr(worker.splat_jobs, "enqueue", poison)
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    session.refresh(job)  # PendingRollbackError bila rollback hilang
    assert job.status == "done"


INSPECT_PASS = '{"parts": [{"label": "utama"}], "queries": 10, "accepted": 8}'
INSPECT_FAIL = '{"parts": [{"label": "utama"}], "queries": 10, "accepted": 3}'


def run_gate_job(session, tmp_path, inspect=None, created_by="cli"):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos, created_by=created_by)
    runner = fake_runner([]) if inspect is None else fake_runner([], inspect=inspect)
    worker.process(session, job, data, maps, runner=runner, free_bytes=lambda p: 10**12)
    return job


def test_gate_pass_marks_version_ready(session, tmp_path):
    job = run_gate_job(session, tmp_path, INSPECT_PASS)
    assert job.status == "done", job.error
    assert session.get(MapVersion, job.map_version_id).status == "ready"
    assert job.summary["gate"]["decision"] == "publish"


def test_gate_reject_fails_job_and_rejects_version(session, tmp_path):
    job = run_gate_job(session, tmp_path, INSPECT_FAIL)
    assert (job.status, job.stage) == ("failed", "gate")
    assert job.error.startswith("Rejected by the test-photo gate: ")
    assert session.get(MapVersion, job.map_version_id).status == "rejected"
    assert job.summary["gate"]["reasons"][0]["code"] == "low_acceptance"


@pytest.mark.parametrize("inspect", [None, '{"queries": 4, "accepted": 4}'])
def test_gate_hold_without_enough_test_photos_keeps_candidate(session, tmp_path, inspect):
    job = run_gate_job(session, tmp_path, inspect)
    assert job.status == "done"
    assert session.get(MapVersion, job.map_version_id).status == "candidate"
    assert job.summary["gate"]["decision"] == "hold"


def test_gate_reject_does_not_queue_splat(session, tmp_path, monkeypatch):
    monkeypatch.setenv("EUTOPOS_SPLAT_AUTO", "1")
    job = run_gate_job(session, tmp_path, INSPECT_FAIL)
    assert job.status == "failed"
    assert splat_rows(session) == []


def test_gate_ready_is_not_committed_if_finishing_the_job_fails(session, tmp_path, monkeypatch):
    def fail_finish(*args):
        raise RuntimeError("could not finish job")

    monkeypatch.setattr(jobs, "finish", fail_finish)
    job = run_gate_job(session, tmp_path, INSPECT_PASS)
    assert job.status == "failed"
    assert session.exec(select(MapVersion)).one().status == "candidate"


@pytest.mark.parametrize("residual", [0.1, 0.25, 0.251, None])
def test_frame_packages_align_or_continue_with_recorded_result(
    session, tmp_path, monkeypatch, residual
):
    from zipfile import ZipFile

    from server import quick_align

    data, maps = tmp_path / "data", tmp_path / "maps"
    (data / "uploads").mkdir(parents=True)
    videos = []
    poses = '{"file":"000001.jpg","position":[0,1,2]}\n'
    _, jpeg = cv2.imencode(".jpg", np.zeros((8, 8, 3), dtype=np.uint8))
    for role in ("peta", "uji"):
        path = data / "uploads" / f"job1-{role}"
        with ZipFile(path, "w") as archive:
            archive.writestr("images/000001.jpg", jpeg.tobytes())
            archive.writestr("meta.json", "{}")
            if role == "peta":
                archive.writestr("frames.jsonl", poses)
        videos.append({"path": str(path), "role": role, "kind": "frames"})
    job = queued(session, videos)
    map_dir = maps / "floor10" / f"job-{job.id}"
    run_dir = pipeline.run_dir(map_dir)

    def load(path):
        assert path == run_dir / "sfm"
        return {"synthetic": None}, {}

    def solve(centers, frames):
        assert "synthetic" in centers
        assert frames == [json.loads(poses)]
        if residual is None:
            raise ValueError("synthetic fit failed")
        return {
            "method": "arcore_pose",
            "meter_from_model": {
                "scale": 2,
                "rotation_xyzw": [0, 0, 0, 1],
                "translation": [0, 0, 0],
            },
            "matched_frames": 10,
            "residual_median_m": residual,
            "residual_max_m": 0.4,
            "residual_over_1m_count": 0,
            "residual_over_1m_percent": 0.0,
            "phone_height_m": 1.3,
        }

    def no_video_metadata(_):
        pytest.fail("frame package was treated as a video")

    monkeypatch.setattr(worker, "recorded_at", no_video_metadata)
    monkeypatch.setattr(quick_align, "load_model", load)
    monkeypatch.setattr(quick_align, "from_arcore", solve)
    calls = []
    worker.process(session, job, data, maps, runner=fake_runner(calls), free_bytes=lambda _: 10**12)

    assert job.status == "done", job.error
    assert calls == ["run.py", "inspect_map.py"]
    dataset = data / "jobs" / str(job.id) / "dataset"
    for sub in ("mapping", "query"):
        assert (dataset / sub / "000001.jpg").read_bytes() == jpeg.tobytes()
        assert not (dataset / sub / "meta.json").exists()
    assert (map_dir / "capture" / "frames.jsonl").read_text() == poses
    assert (map_dir / "capture" / "meta.json").read_text() == "{}"
    assert not list((data / "uploads").iterdir())
    result = job.summary["align"]
    if residual is None:
        assert result == {"status": "failed", "reason": "synthetic fit failed"}
    else:
        assert result["scale"] == 2
        assert result["matched_frames"] == 10
        assert result["residual_median_m"] == residual
        assert result["residual_max_m"] == 0.4
        if residual <= 0.25:
            assert result["status"] == "applied"
            assert result["warnings"] == []
        else:
            assert result["status"] == "skipped"
            assert result["reason"] == "residual_too_high" and result["warnings"]
    installed = run_dir / "align.json"
    assert installed.exists() == (residual is not None and residual <= 0.25)
    if installed.exists():
        assert json.loads(installed.read_text())["method"] == "arcore_pose"


@pytest.mark.parametrize(
    ("median", "expected_status"),
    [(0.166, "applied"), (0.42, "skipped")],
)
def test_align_capture_carries_misaligned_percent(tmp_path, monkeypatch, median, expected_status):
    from server import quick_align

    map_dir = tmp_path / "floor10" / "job-1"
    (map_dir / "capture").mkdir(parents=True)
    (map_dir / "capture" / "frames.jsonl").write_text(
        '{"file":"000001.jpg","position":[0,1,2]}\n', encoding="utf-8"
    )
    pipeline.run_dir(map_dir).mkdir(parents=True)

    monkeypatch.setattr(quick_align, "load_model", lambda _path: ({"000001.jpg": np.zeros(3)}, {}))
    monkeypatch.setattr(
        quick_align,
        "from_arcore",
        lambda _centers, _frames: {
            "method": "arcore_pose",
            "meter_from_model": {
                "scale": 1.0,
                "rotation_xyzw": [0, 0, 0, 1],
                "translation": [0, 0, 0],
            },
            "matched_frames": 706,
            "residual_median_m": median,
            "residual_max_m": 4.2,
            "residual_over_1m_count": 275,
            "residual_over_1m_percent": 39.0,
            "phone_height_m": 1.3,
        },
    )

    result = worker.align_capture(map_dir)

    assert result["status"] == expected_status
    assert result["residual_over_1m_count"] == 275
    assert result["residual_over_1m_percent"] == 39.0
    if expected_status == "skipped":
        assert result["reason"] == "residual_too_high"


def _make_frame_package_job(session, tmp_path):
    from zipfile import ZipFile

    data, maps = tmp_path / "data", tmp_path / "maps"
    (data / "uploads").mkdir(parents=True)
    _, jpeg = cv2.imencode(".jpg", np.zeros((8, 8, 3), dtype=np.uint8))
    pkg = data / "uploads" / "job1-peta"
    with ZipFile(pkg, "w") as archive:
        archive.writestr("images/000001.jpg", jpeg.tobytes())
        archive.writestr("frames.jsonl", '{"file":"000001.jpg","position":[0,1,2]}\n')
    job = queued(session, [{"path": str(pkg), "role": "peta", "kind": "frames"}])
    return data, maps, job


def _recording_runner(recorded_argvs: list[list[str]]):
    inner = fake_runner([])

    def run(argv, log):
        recorded_argvs.append(list(argv))
        inner(argv, log)

    return run


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("1", True),
        ("true", True),
        ("YES", True),
        (" on ", True),
        ("0", False),
        ("", False),
        ("false", False),
        ("no", False),
        ("2", False),
    ],
)
def test_posed_sfm_flag_parsing(monkeypatch, value, expected):
    monkeypatch.setenv("EUTOPOS_POSED_SFM", value)
    assert worker.posed_sfm_enabled() is expected


def test_posed_flag_passes_frames_when_present(session, tmp_path, monkeypatch):
    monkeypatch.setenv("EUTOPOS_POSED_SFM", "1")
    data, maps, job = _make_frame_package_job(session, tmp_path)
    argvs: list[list[str]] = []

    worker.process(
        session, job, data, maps, runner=_recording_runner(argvs), free_bytes=lambda _: 10**12
    )

    run_argv = next(argv for argv in argvs if Path(argv[1]).name == "run.py")
    expected_frames = maps / "floor10" / f"job-{job.id}" / "capture" / "frames.jsonl"
    assert run_argv[-2:] == ["--arcore-poses", str(expected_frames)]


def test_posed_flag_off_ignores_frames(session, tmp_path, monkeypatch):
    monkeypatch.delenv("EUTOPOS_POSED_SFM", raising=False)
    data, maps, job = _make_frame_package_job(session, tmp_path)
    argvs: list[list[str]] = []

    worker.process(
        session, job, data, maps, runner=_recording_runner(argvs), free_bytes=lambda _: 10**12
    )

    run_argv = next(argv for argv in argvs if Path(argv[1]).name == "run.py")
    assert "--arcore-poses" not in run_argv


def test_posed_flag_on_without_frames(session, tmp_path, monkeypatch):
    monkeypatch.setenv("EUTOPOS_POSED_SFM", "1")
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)
    argvs: list[list[str]] = []

    worker.process(
        session, job, data, maps, runner=_recording_runner(argvs), free_bytes=lambda _: 10**12
    )

    run_argv = next(argv for argv in argvs if Path(argv[1]).name == "run.py")
    assert "--arcore-poses" not in run_argv


def test_bad_frame_package_fails_at_extract_and_deletes_upload(session, tmp_path):
    from zipfile import ZipFile

    data, maps = tmp_path / "data", tmp_path / "maps"
    (data / "uploads").mkdir(parents=True)
    source = data / "uploads" / "job1-peta"
    with ZipFile(source, "w") as archive:
        archive.writestr("../unsafe.jpg", b"bad")
    job = queued(session, [{"path": str(source), "role": "peta", "kind": "frames"}])
    calls = []
    worker.process(session, job, data, maps, runner=fake_runner(calls), free_bytes=lambda _: 10**12)
    assert (job.status, job.stage) == ("failed", "extract")
    assert "unsafe_path" in job.error
    assert calls == []
    assert not source.exists()


def test_gate_pass_from_app_stays_candidate(session, tmp_path):
    job = run_gate_job(session, tmp_path, INSPECT_PASS, created_by="app:rekam-1")
    assert job.status == "done", job.error
    assert session.get(MapVersion, job.map_version_id).status == "candidate"
    assert job.summary["gate"]["decision"] == "publish"


def test_stamp_recorded_adds_duration(session, tmp_path):
    video_path = tmp_path / "loop.mp4"
    video_path.write_bytes(mp4(WHEN, timescale=600, duration=600 * 95))
    frames_path = tmp_path / "scan.zip"
    frames_path.write_bytes(b"zip")
    videos = [
        {"path": str(video_path), "role": "peta", "kind": "video"},
        {"path": str(frames_path), "role": "uji", "kind": "frames"},
    ]
    job = jobs.create_job(session, "floor10", "Lantai 10", "cli", videos, "queued")

    worker.stamp_recorded(session, job)

    assert job.videos[0]["recorded_at"] == WHEN.isoformat()
    assert job.videos[0]["duration_s"] == 95.0
    assert job.videos[1]["recorded_at"] is None
    assert job.videos[1]["duration_s"] is None


def test_report_on_gate_reject(session, tmp_path):
    job = run_gate_job(session, tmp_path, INSPECT_FAIL)
    assert (job.status, job.stage) == ("failed", "gate")
    report = job.summary["report"]
    assert report["version"] == 1
    assert report["quality"]["gate"]["decision"] == "reject"


def test_report_error_does_not_fail_job(session, tmp_path, monkeypatch):
    from server import scan_report

    def boom(*args, **kwargs):
        raise RuntimeError("report failure")

    monkeypatch.setattr(scan_report, "from_disk", boom)
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    assert job.summary["report"] == {"version": 1, "error": "report failure"}


def test_stage_seconds_recorded(session, tmp_path):
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    proc = job.summary["report"]["processing"]
    expected_stages = {"gpu_wait", "extract", "build", "inspect", "register", "align", "gate"}
    assert set(proc["stage_seconds"]) == expected_stages
    assert all(isinstance(v, float) and v >= 0 for v in proc["stage_seconds"].values())
    assert proc["gpu_wait_s"] == proc["stage_seconds"]["gpu_wait"]


def test_backfill_skips_same_version_unless_forced(session, tmp_path):
    maps = tmp_path / "maps"
    job, _, _ = finished_job(session, maps)
    rejected = jobs.create_job(
        session, "floor10", "L10", "a@x.id", [{"name": "a.mp4", "role": "peta", "size": 10}]
    )
    rej_dir = maps / "floor10" / f"job-{rejected.id}"
    rej_dir.mkdir(parents=True)
    rej_ver = register(session, "floor10", "L10", str(rej_dir))
    jobs.reject(session, rejected, rej_ver, "rejected", "gate", {"run": {"map_images": 5}})

    assert worker.backfill_reports(session, maps) == (2, 0)
    assert job.summary["report"]["version"] == 1
    assert rejected.summary["report"]["version"] == 1

    # Versi sama dilewati kecuali --force.
    assert worker.backfill_reports(session, maps) == (0, 2)
    assert worker.backfill_reports(session, maps, job_id=job.id, force=True) == (1, 0)


def test_backfill_force_keeps_live_fields(session, tmp_path):
    maps = tmp_path / "maps"
    job, _, _ = finished_job(session, maps)
    job.summary = {
        "run": {"map_images": 12, "map_registered": 12},
        "report": {
            "version": 1,
            "processing": {"stage_seconds": {"build": 5.0}, "gpu_wait_s": 0.25},
        },
    }
    session.add(job)
    session.commit()

    assert worker.backfill_reports(session, maps, force=True) == (1, 0)
    session.refresh(job)
    proc = job.summary["report"]["processing"]
    assert proc["stage_seconds"] == {"build": 5.0}
    assert proc["gpu_wait_s"] == 0.25


def test_backfill_old_job_nulls_unrecoverable(session, tmp_path):
    from datetime import timedelta

    maps = tmp_path / "maps"
    job, _, _ = finished_job(session, maps)
    t_start = datetime(2026, 10, 1, 10, 0, 0, tzinfo=UTC)
    t_finish = t_start + timedelta(seconds=120)
    job.started_at = t_start
    job.finished_at = t_finish
    job.videos = [{"name": "old.mp4", "role": "peta", "size": 5000}]
    job.summary = {"run": {"map_images": 20, "map_registered": 18}}
    session.add(job)
    session.commit()

    assert worker.backfill_reports(session, maps) == (1, 0)
    session.refresh(job)
    rep = job.summary["report"]
    assert rep["recording"]["duration_s"] is None
    assert rep["recording"]["duration_s_reason"] == "video_deleted"
    assert rep["network"]["uploads"] is None
    assert rep["network"]["uploads_reason"] == "not_recorded"
    assert rep["processing"]["queue_s"] is None
    assert rep["processing"]["queue_s_reason"] == "not_recorded"
    assert rep["processing"]["stage_seconds"] is None
    assert rep["processing"]["stage_seconds_reason"] == "not_recorded"
    assert rep["processing"]["gpu_wait_s"] is None
    assert rep["processing"]["gpu_wait_s_reason"] == "not_recorded"
    assert rep["processing"]["total_s"] == 120.0


def test_backfill_manage_report_cli(tmp_path, monkeypatch, capsys):
    from server import manage
    from server.db import Area
    from tests.conftest import make_building

    db_url = f"sqlite:///{tmp_path / 'cli.db'}"
    engine = create_engine(db_url)
    SQLModel.metadata.create_all(engine)
    maps = tmp_path / "maps"
    with Session(engine) as s:
        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.commit()
        job, _, _ = finished_job(s, maps)
        job_id = job.id
    engine.dispose()

    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setattr(manage, "MAPS", maps)
    monkeypatch.setattr(sys, "argv", ["manage", "report", "--job", str(job_id)])
    manage.main()
    assert capsys.readouterr().out.strip() == "1 laporan dibuat, 0 dilewati"

    monkeypatch.setattr(sys, "argv", ["manage", "report", "--job", str(job_id)])
    manage.main()
    assert capsys.readouterr().out.strip() == "0 laporan dibuat, 1 dilewati"

    monkeypatch.setattr(sys, "argv", ["manage", "report", "--job", str(job_id), "--force"])
    manage.main()
    assert capsys.readouterr().out.strip() == "1 laporan dibuat, 0 dilewati"


def mesh_rows(session):
    from server.db import MeshJob

    return session.exec(select(MeshJob)).all()


SAMPLE_MESH_ALIGN = {
    "meter_from_model": {
        "scale": 1.0,
        "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
        "translation": [0.0, 0.0, 0.0],
    }
}


def test_build_finish_queues_mesh_when_aligned(session, tmp_path, monkeypatch):
    from server import alignment, mesh_jobs

    monkeypatch.setenv("EUTOPOS_MESH_AUTO", "1")
    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: SAMPLE_MESH_ALIGN)
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    assert job.status == "done", job.error
    rows = mesh_rows(session)
    assert [(r.map_version_id, r.status, r.align_hash) for r in rows] == [
        (job.map_version_id, "queued", mesh_jobs.align_hash(SAMPLE_MESH_ALIGN))
    ]


def test_build_finish_survives_mesh_queue_error(session, tmp_path, monkeypatch, capsys):
    from server import alignment

    monkeypatch.setenv("EUTOPOS_MESH_AUTO", "1")

    def boom(*args, **kwargs):
        raise RuntimeError("alignment read failed")

    monkeypatch.setattr(alignment, "version_alignment", boom)
    data, maps, _, _, videos = make_inputs(tmp_path)
    job = queued(session, videos)

    worker.process(session, job, data, maps, runner=fake_runner([]), free_bytes=lambda p: 10**12)

    session.refresh(job)
    assert (job.status, job.error) == ("done", None)
    assert mesh_rows(session) == []
    assert "warning: could not queue a mesh build" in capsys.readouterr().err


def test_gate_reject_does_not_queue_mesh(session, tmp_path, monkeypatch):
    from server import alignment

    monkeypatch.setenv("EUTOPOS_MESH_AUTO", "1")
    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: SAMPLE_MESH_ALIGN)
    job = run_gate_job(session, tmp_path, INSPECT_FAIL)
    assert job.status == "failed"
    assert mesh_rows(session) == []


def test_purge_removes_mesh_workdir(session, tmp_path):
    """Folder kerja mesh di data/jobs/<id>/mesh ikut dihapus saat job dihapus; frame tetap."""
    data, maps = tmp_path / "data", tmp_path / "maps"
    job, _version, _map_dir = finished_job(session, maps)
    jobdir = data / "jobs" / str(job.id)
    (jobdir / "dataset").mkdir(parents=True)
    (jobdir / "dataset" / "f.jpg").write_text("jpg")
    (jobdir / "mesh" / "depth").mkdir(parents=True)
    (jobdir / "mesh" / "depth" / "frame.npy").write_text("depth")
    jobs.request_delete(session, job)

    worker.purge(session, job, maps, data=data)

    assert not (jobdir / "mesh").exists()
    assert (jobdir / "dataset" / "f.jpg").exists()
    assert session.get(MapJob, job.id) is None


def test_purge_never_follows_a_symlinked_mesh_folder(session, tmp_path):
    """Folder mesh berupa symlink tidak diikuti: target tidak disentuh, penghapusan tetap jalan."""
    data, maps = tmp_path / "data", tmp_path / "maps"
    job, _version, map_dir = finished_job(session, maps)
    jobdir = data / "jobs" / str(job.id)
    jobdir.mkdir(parents=True)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "keep.txt").write_text("keep")
    try:
        (jobdir / "mesh").symlink_to(elsewhere, target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("sistem ini tidak mengizinkan membuat symlink")
    jobs.request_delete(session, job)

    worker.purge(session, job, maps, data=data)

    assert (elsewhere / "keep.txt").read_text() == "keep"
    assert session.get(MapJob, job.id) is None
    assert not map_dir.exists()
