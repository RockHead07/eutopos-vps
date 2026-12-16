"""Uji subperintah CLI `manage rebuild` untuk membangun ulang peta dari pekerjaan lama."""

import json
from pathlib import Path

import pytest
from sqlmodel import Session, SQLModel, create_engine, select

from server import frame_package, manage
from server.db import Area, MapJob
from tests.conftest import make_building

FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


def _sample_frames_bytes(count: int) -> bytes:
    rows = []
    for i in range(1, count + 1):
        rows.append(
            json.dumps(
                {
                    "file": f"images/{i:06d}.jpg",
                    "position": [0.2 * i, 1.3, 0.0],
                    "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
                    "t_ns": i * 1_000_000_000,
                    "segment": 0,
                    "K": {
                        "fx": 500.0,
                        "fy": 500.0,
                        "cx": 320.0,
                        "cy": 240.0,
                        "width": 640,
                        "height": 480,
                    },
                }
            )
        )
    return ("\n".join(rows) + "\n").encode("utf-8")


def _seed_old_job(
    tmp_path: Path,
    monkeypatch,
    *,
    status: str = "failed",
    n_map: int = 3,
    n_query: int = 2,
    with_frames: bool = True,
):
    data_dir = tmp_path / "data"
    maps_dir = tmp_path / "maps"
    data_dir.mkdir(parents=True)
    maps_dir.mkdir(parents=True)

    url = f"sqlite:///{tmp_path / 'cli.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    eng = create_engine(url)
    SQLModel.metadata.create_all(eng)
    with Session(eng) as s:
        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.commit()
        old_job = MapJob(
            area_id="floor10",
            created_by="user@example.org",
            status=status,
            stage="gate" if status == "failed" else None,
            videos=[{"path": "/data/uploads/old", "role": "peta", "kind": "frames"}],
        )
        s.add(old_job)
        s.commit()
        s.refresh(old_job)
        old_id = old_job.id

    mapping_dir = data_dir / "jobs" / str(old_id) / "dataset" / "mapping"
    query_dir = data_dir / "jobs" / str(old_id) / "dataset" / "query"
    capture_dir = maps_dir / "floor10" / f"job-{old_id}" / "capture"
    mapping_dir.mkdir(parents=True)
    query_dir.mkdir(parents=True)
    capture_dir.mkdir(parents=True)

    for i in range(1, n_map + 1):
        (mapping_dir / f"{i:06d}.jpg").write_bytes(FAKE_JPEG + bytes([i]))
    for i in range(1, n_query + 1):
        (query_dir / f"{i:06d}.jpg").write_bytes(FAKE_JPEG + bytes([100 + i]))

    frames_raw = _sample_frames_bytes(max(n_map, 1))
    if with_frames:
        (capture_dir / "frames.jsonl").write_bytes(frames_raw)
        (capture_dir / "meta.json").write_text('{"device":"uji"}\n', encoding="utf-8")

    monkeypatch.setattr(manage, "engine_from_env", lambda: eng)
    monkeypatch.setattr(manage, "DATA", data_dir)
    monkeypatch.setattr(manage, "MAPS", maps_dir)
    return eng, old_id, data_dir, maps_dir, frames_raw


def test_rebuild_creates_valid_frame_packages_and_leaves_old_job_untouched(
    tmp_path, monkeypatch, capsys
):
    eng, old_id, data_dir, maps_dir, frames_raw = _seed_old_job(
        tmp_path, monkeypatch, status="failed", n_map=3, n_query=2, with_frames=True
    )
    try:
        monkeypatch.setattr(
            "sys.argv", ["manage", "rebuild", str(old_id), "--name", "Lantai 10 Baru"]
        )
        manage.main()
        out = capsys.readouterr().out

        with Session(eng) as s:
            all_jobs = list(s.exec(select(MapJob).order_by(MapJob.id)))
            assert len(all_jobs) == 2
            old_row, new_row = all_jobs[0], all_jobs[1]
            # Pekerjaan lama tidak berubah.
            assert old_row.id == old_id
            assert old_row.status == "failed"
            assert old_row.stage == "gate"
            assert old_row.videos == [
                {"path": "/data/uploads/old", "role": "peta", "kind": "frames"}
            ]

            # Pekerjaan baru antre di area yang sama dengan format paket foto (kind=frames).
            assert new_row.area_id == "floor10"
            assert new_row.status == "queued"
            assert str(new_row.id) in out
            by_role = {v["role"]: v for v in new_row.videos}
            assert set(by_role) == {"peta", "uji"}
            assert all(v.get("kind") == "frames" for v in new_row.videos)

        # Paket hasil terbaca bersih oleh frame_package.extract, jumlah foto sama,
        # dan frames.jsonl sama byte demi byte.
        extract_root = tmp_path / "extracted"
        n_map = frame_package.extract(
            Path(by_role["peta"]["path"]),
            extract_root / "mapping",
            extract_root / "capture",
            require_frames=True,
        )
        n_query = frame_package.extract(
            Path(by_role["uji"]["path"]),
            extract_root / "query",
            None,
            require_frames=False,
        )
        assert n_map == 3
        assert n_query == 2
        assert (extract_root / "capture" / "frames.jsonl").read_bytes() == frames_raw
        assert (extract_root / "capture" / "meta.json").read_text(encoding="utf-8") == (
            '{"device":"uji"}\n'
        )

        # Foto dan capture pekerjaan lama tetap utuh di tempatnya.
        assert len(list((data_dir / "jobs" / str(old_id) / "dataset" / "mapping").iterdir())) == 3
        assert (
            maps_dir / "floor10" / f"job-{old_id}" / "capture" / "frames.jsonl"
        ).read_bytes() == (frames_raw)
    finally:
        eng.dispose()


def test_rebuild_rejects_missing_photos(tmp_path, monkeypatch):
    eng, old_id, *_ = _seed_old_job(tmp_path, monkeypatch, n_map=0, n_query=0, with_frames=True)
    try:
        monkeypatch.setattr("sys.argv", ["manage", "rebuild", str(old_id)])
        with pytest.raises(SystemExit) as exc:
            manage.main()
        assert "foto" in str(exc.value).lower()
        with Session(eng) as s:
            assert len(list(s.exec(select(MapJob)))) == 1
    finally:
        eng.dispose()


def test_rebuild_rejects_missing_frames_jsonl(tmp_path, monkeypatch):
    eng, old_id, *_ = _seed_old_job(tmp_path, monkeypatch, n_map=3, n_query=1, with_frames=False)
    try:
        monkeypatch.setattr("sys.argv", ["manage", "rebuild", str(old_id)])
        with pytest.raises(SystemExit) as exc:
            manage.main()
        assert "frames.jsonl" in str(exc.value)
        with Session(eng) as s:
            assert len(list(s.exec(select(MapJob)))) == 1
    finally:
        eng.dispose()


@pytest.mark.parametrize("active_status", ["queued", "running"])
def test_rebuild_rejects_queued_or_running_job(tmp_path, monkeypatch, active_status):
    eng, old_id, *_ = _seed_old_job(tmp_path, monkeypatch, status=active_status)
    try:
        monkeypatch.setattr("sys.argv", ["manage", "rebuild", str(old_id)])
        with pytest.raises(SystemExit) as exc:
            manage.main()
        assert active_status in str(exc.value)
        with Session(eng) as s:
            assert len(list(s.exec(select(MapJob)))) == 1
    finally:
        eng.dispose()
