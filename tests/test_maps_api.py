"""Uji API dashboard dengan SQLite, mode autentikasi uji, dan pemuat peta palsu."""

import threading
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine

from server import active_map, auth, jobs, maps_api, splat_views, uploads
from server.db import Alignment, MapJob, SplatJob, publish, register


@pytest.fixture
def client(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'm.db'}"
    eng = create_engine(url)
    SQLModel.metadata.create_all(eng)
    with Session(eng) as s:
        from server.db import Area
        from tests.conftest import make_building

        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.add(Area(id="floor9", name="Lantai 9", building_id=bld.id))
        s.commit()
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("EUTOPOS_DEV_NO_AUTH", "1")
    monkeypatch.setenv("EUTOPOS_AREA", "floor10")
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path / "maps"))
    monkeypatch.delenv("CF_ACCESS_TEAM_DOMAIN", raising=False)
    monkeypatch.delenv("CF_ACCESS_AUD", raising=False)
    monkeypatch.setattr(maps_api, "MAPS_ROOT", tmp_path / "maps")
    monkeypatch.setattr(active_map, "load_localizer", lambda path, **kw: f"loc:{path.name}")
    app = FastAPI()
    app.include_router(uploads.router)
    app.include_router(maps_api.router)
    st = app.state
    st.localizer, st.area_id, st.map_version, st.lock = None, None, None, threading.Lock()
    st.reloading, st.reload_error = False, None
    with TestClient(app) as c:
        c.db = Session(create_engine(url))
        c.maps = tmp_path / "maps"
        c.st = st
        yield c


def make_version(client, area="floor10", job=True, report=True):
    d = client.maps / area / f"job-{len(list(client.maps.glob('*/*'))) + 1}"
    d.mkdir(parents=True)
    if report:
        (d / "report.html").write_text("<html>laporan</html>")
    v = register(client.db, area, "Lantai 10", str(d))
    if job:
        j = jobs.create_job(
            client.db, area, "L10", "dev@local", [{"name": "a.mp4", "role": "peta", "size": 1}]
        )
        jobs.finish(client.db, j, v.id, {"inspect": {"parts": []}})
    return v


def wait_reload(st):
    for _ in range(100):
        if not st.reloading:
            return
        time.sleep(0.02)
    raise AssertionError("pemuatan ulang tidak selesai")


def test_lists_jobs_newest_first(client):
    make_version(client)
    make_version(client)
    ids = [j["id"] for j in client.get("/api/jobs").json()]
    assert ids == sorted(ids, reverse=True) and len(ids) == 2


def test_versions_have_job_and_report(client):
    v = make_version(client)
    make_version(client, job=False, report=False)
    rows = {r["id"]: r for r in client.get("/api/versions").json()}
    assert rows[v.id]["job_id"] is not None and rows[v.id]["has_report"] is True
    assert client.get(f"/api/versions/{v.id}/report").text == "<html>laporan</html>"


def test_version_has_splat_summary_when_done(client):
    v = make_version(client)
    client.db.add(
        SplatJob(
            map_version_id=v.id,
            status="done",
            summary={
                "gaussians_after": 1001679,
                "built_at": "2026-11-17T15:57:52+00:00",
                "stage_seconds": {"train": 1157.7},
                "metrics": {"psnr": 27.615, "ssim": 0.9128, "lpips": 0.1953},
            },
        )
    )
    client.db.commit()
    s = next(x for x in client.get("/api/versions").json() if x["id"] == v.id)["splat_summary"]
    assert s == {
        "gaussians": 1001679,
        "psnr": 27.615,
        "ssim": 0.9128,
        "lpips": 0.1953,
        "train_seconds": 1157.7,
        "built_at": "2026-11-17T15:57:52+00:00",
    }


def test_old_summary_without_metrics_gives_nulls(client):
    v = make_version(client)
    client.db.add(SplatJob(map_version_id=v.id, status="done", summary={"gaussians_after": 5}))
    client.db.commit()
    s = next(x for x in client.get("/api/versions").json() if x["id"] == v.id)["splat_summary"]
    assert s == {
        "gaussians": 5,
        "psnr": None,
        "ssim": None,
        "lpips": None,
        "train_seconds": None,
        "built_at": None,
    }


def test_failed_or_queued_job_has_no_summary(client):
    for status in ("failed", "queued", "running"):
        v = make_version(client)
        client.db.add(SplatJob(map_version_id=v.id, status=status, summary={"gaussians_after": 1}))
        client.db.commit()
        row = next(x for x in client.get("/api/versions").json() if x["id"] == v.id)
        assert row["splat_summary"] is None


@pytest.mark.parametrize("summary", [None, {}])
def test_done_job_missing_summary_fields(client, summary):
    v = make_version(client)
    assert client.get("/api/versions").json()[0]["splat_summary"] is None
    client.db.add(SplatJob(map_version_id=v.id, status="done", summary=summary))
    client.db.commit()
    result = client.get("/api/versions").json()[0]["splat_summary"]
    assert result == (
        None
        if summary is None
        else dict.fromkeys(("gaussians", "psnr", "ssim", "lpips", "train_seconds", "built_at"))
    )


def test_report_outside_maps_root_is_404(client, tmp_path):
    outside = tmp_path / "rahasia"
    outside.mkdir()
    (outside / "report.html").write_text("jangan")
    v = register(client.db, "floor10", "L10", str(outside))
    assert client.get(f"/api/versions/{v.id}/report").status_code == 404


def test_publish_reloads_served_area(client):
    v = make_version(client)
    r = client.post(f"/api/versions/{v.id}/publish", json={}).json()
    assert r["reload"] == "started"
    wait_reload(client.st)
    row = client.get("/api/versions").json()[0]
    assert (row["status"], row["published_by"]) == ("published", "dev@local")
    s = client.get("/api/service").json()
    assert (s["area_id"], s["map_version"], s["reload_error"]) == ("floor10", v.version, None)
    assert client.st.localizer.startswith("loc:job-")


def test_publish_other_area_does_not_reload(client):
    v = make_version(client, area="floor9")
    r = client.post(f"/api/versions/{v.id}/publish", json={}).json()
    assert r["reload"] == "other_area" and r["version"]["status"] == "published"
    assert client.st.localizer is None


def test_plotly_asset_is_served(client):
    r = client.get("/assets/plotly.min.js")
    assert r.status_code == 200 and len(r.content) > 1_000_000


def test_publish_while_reloading_is_409(client):
    # Dua pemuatan bersamaan bisa saling timpa: yang gagal mengembalikan versi lama di database
    # sementara yang lain sudah menukar peta.
    v = make_version(client)
    client.st.reloading = True
    assert client.post(f"/api/versions/{v.id}/publish", json={}).status_code == 409
    assert client.get("/api/versions").json()[0]["status"] == "candidate"


def test_publish_rejects_cross_site_form(client):
    # Formulir lintas situs tidak bisa mengirim application/json tanpa preflight CORS (yang tidak
    # diizinkan), jadi tipe isi ini menutup CSRF lewat cookie Access.
    v = make_version(client, area="floor9")
    form = client.post(f"/api/versions/{v.id}/publish", data={"x": "1"})
    empty = client.post(f"/api/versions/{v.id}/publish")
    assert (form.status_code, empty.status_code) == (415, 415)
    assert client.get("/api/versions").json()[0]["status"] == "candidate"
    ok = client.post(f"/api/versions/{v.id}/publish", json={})
    assert ok.json()["reload"] == "other_area"


def test_jobs_from_cli_are_listed(client):
    # manage job (CLI) menyimpan video hanya dengan path dan role. Satu baris lama seperti ini
    # sempat membuat seluruh GET /api/jobs gagal 500 di PC lab (2026-10-03).
    jobs.create_job(
        client.db,
        "floor10",
        "L10",
        "cli",
        [{"path": "/data/inbox/a.mp4", "role": "peta"}],
        "queued",
    )
    videos = client.get("/api/jobs").json()[0]["videos"]
    assert videos == [
        {
            "name": "a.mp4",
            "role": "peta",
            "kind": "video",
            "size": None,
            "uploaded": None,
            "recorded_at": None,
            "received": None,
            "activity_at": None,
        }
    ]


def only_job_id(client):
    return client.get("/api/jobs").json()[0]["id"]


def test_jobs_expose_dates(client):
    make_version(client)
    j = client.get("/api/jobs").json()[0]
    assert j["created_at"] and j["finished_at"]
    assert "started_at" in j  # null untuk pekerjaan yang tidak lewat pekerja


def test_me_reports_email_and_admin(client):
    assert client.get("/api/me").json() == {"email": "dev@local", "is_admin": True}


def test_me_for_a_non_admin(client, monkeypatch):
    monkeypatch.setenv("EUTOPOS_ADMINS", "boss@x.id")
    client.app.dependency_overrides[auth.current_user] = lambda: "tamu@x.id"
    assert client.get("/api/me").json() == {"email": "tamu@x.id", "is_admin": False}


def test_delete_needs_admin(client, monkeypatch):
    make_version(client)
    jid = only_job_id(client)
    monkeypatch.setenv("EUTOPOS_ADMINS", "boss@x.id")
    client.app.dependency_overrides[auth.current_user] = lambda: "tamu@x.id"
    assert client.delete(f"/api/jobs/{jid}").status_code == 403
    assert client.get(f"/api/jobs/{jid}").json()["status"] == "done"


def test_delete_only_marks_the_job_and_never_touches_disk(client):
    # api memasang /maps hanya-baca: penghapusan sungguhan dikerjakan pekerja.
    v = make_version(client)
    jid = only_job_id(client)
    r = client.delete(f"/api/jobs/{jid}")
    assert r.status_code == 202 and r.json() == {"status": "deleting"}
    assert client.get(f"/api/jobs/{jid}").json()["status"] == "deleting"
    assert (client.maps / "floor10").exists() and v.path
    assert client.delete(f"/api/jobs/{jid}").status_code == 202  # diulang aman


def test_delete_unknown_job_is_404(client):
    assert client.delete("/api/jobs/999").status_code == 404


@pytest.mark.parametrize("status", ["uploading", "queued", "running"])
def test_delete_refuses_unfinished_jobs(client, status):
    j = jobs.create_job(
        client.db,
        "floor10",
        "L10",
        "dev@local",
        [{"name": "a.mp4", "role": "peta", "size": 1}],
        status=status,
    )
    r = client.delete(f"/api/jobs/{j.id}")
    expected = "upload is still receiving data" if status == "uploading" else f"job is {status}"
    assert r.status_code == 409 and expected in r.json()["detail"]


def test_delete_refuses_a_published_version(client):
    v = make_version(client)
    publish(client.db, v.id, by="dev@local")
    jid = only_job_id(client)
    r = client.delete(f"/api/jobs/{jid}")
    assert r.status_code == 409 and "published" in r.json()["detail"]
    assert client.get(f"/api/jobs/{jid}").json()["status"] == "done"


def test_publish_is_refused_while_its_job_is_being_deleted(client):
    v = make_version(client)
    client.delete(f"/api/jobs/{only_job_id(client)}")
    r = client.post(
        f"/api/versions/{v.id}/publish", json={}, headers={"content-type": "application/json"}
    )
    assert r.status_code == 409 and "deleted" in r.json()["detail"]


WHEN_ISO = "2026-10-01T04:15:49+00:00"
JPEG = bytes([0xFF, 0xD8, 0xFF, 0xE0]) + b"preview" * 20


def job_with_preview(client, area="floor10", write=True):
    j = jobs.create_job(
        client.db, area, "L10", "dev@local", [{"name": "a.mp4", "role": "peta", "size": 1}]
    )
    if write:
        d = client.maps / area / f"job-{j.id}"
        d.mkdir(parents=True)
        (d / "preview.jpg").write_bytes(JPEG)
    return j


def test_preview_is_served_as_a_cached_jpeg(client):
    j = job_with_preview(client)
    r = client.get(f"/api/jobs/{j.id}/preview")
    assert r.status_code == 200 and r.content == JPEG
    assert r.headers["content-type"] == "image/jpeg"
    assert r.headers["cache-control"] == "private, max-age=3600"


def test_preview_is_404_when_missing_or_job_unknown(client):
    j = job_with_preview(client, write=False)
    assert client.get(f"/api/jobs/{j.id}/preview").status_code == 404
    assert client.get("/api/jobs/999/preview").status_code == 404


def test_preview_never_leaves_the_maps_folder(client):
    # area_id dari baris yang rusak (atau CLI) tidak boleh menyeret berkas di luar /maps.
    outside = client.maps.parent / "outside"
    j = MapJob(area_id="../outside", created_by="a@x.id", status="done", videos=[])
    client.db.add(j)
    client.db.commit()
    (outside / f"job-{j.id}").mkdir(parents=True)
    (outside / f"job-{j.id}" / "preview.jpg").write_bytes(b"rahasia")
    assert client.get(f"/api/jobs/{j.id}/preview").status_code == 404
    assert client.get(f"/api/jobs/{j.id}").json()["has_preview"] is False


def test_jobs_say_whether_they_have_a_preview(client):
    with_p = job_with_preview(client)
    without = job_with_preview(client, write=False)
    flags = {j["id"]: j["has_preview"] for j in client.get("/api/jobs").json()}
    assert flags == {with_p.id: True, without.id: False}
    assert client.get(f"/api/jobs/{with_p.id}").json()["has_preview"] is True


def test_recorded_time_is_exposed_per_video(client):
    jobs.create_job(
        client.db,
        "floor10",
        "L10",
        "dev@local",
        [
            {"name": "a.mp4", "role": "peta", "size": 1, "recorded_at": WHEN_ISO},
            {"name": "b.mp4", "role": "uji", "size": 1, "recorded_at": None},
            {"name": "c.mp4", "role": "uji", "size": 1},  # pekerjaan lama: tanpa kunci sama sekali
        ],
    )
    videos = client.get("/api/jobs").json()[0]["videos"]
    assert videos[0]["recorded_at"].startswith("2026-10-01T04:15:49")
    assert videos[1]["recorded_at"] is None and videos[2]["recorded_at"] is None


def version_ids(client):
    return [v["id"] for v in client.get("/api/versions").json()]


def as_guest(client, monkeypatch):
    monkeypatch.setenv("EUTOPOS_ADMINS", "boss@x.id")
    client.app.dependency_overrides[auth.current_user] = lambda: "tamu@x.id"


def test_delete_version_needs_admin(client, monkeypatch):
    v = make_version(client)
    as_guest(client, monkeypatch)
    assert client.delete(f"/api/versions/{v.id}").status_code == 403
    assert v.id in version_ids(client)


def test_delete_unknown_version_is_404(client):
    assert client.delete("/api/versions/999").status_code == 404


def test_delete_refuses_the_published_version(client):
    v = make_version(client)
    publish(client.db, v.id, by="dev@local")
    r = client.delete(f"/api/versions/{v.id}")
    assert r.status_code == 409 and "published" in r.json()["detail"]
    assert v.id in version_ids(client)


def test_delete_refuses_a_published_version_that_has_no_job(client):
    # Versi dari CLI tidak punya job yang bisa menolak: pengaman milik versi satu-satunya penjaga.
    v = make_version(client, job=False)
    publish(client.db, v.id, by="dev@local")
    r = client.delete(f"/api/versions/{v.id}")
    assert r.status_code == 409 and "published" in r.json()["detail"]
    assert v.id in version_ids(client)


def test_delete_version_with_a_job_hands_the_job_to_the_worker(client):
    # Sama dengan Delete di Jobs: api memasang /maps hanya-baca, pekerja yang menghapus berkas.
    v = make_version(client)
    jid = only_job_id(client)
    r = client.delete(f"/api/versions/{v.id}")
    assert r.status_code == 202 and r.json() == {"status": "deleting", "job_id": jid}
    assert client.get(f"/api/jobs/{jid}").json()["status"] == "deleting"
    assert v.id in version_ids(client)  # barisnya baru hilang setelah pekerja selesai
    assert client.delete(f"/api/versions/{v.id}").status_code == 202  # diulang aman


def test_delete_version_of_a_retired_map_with_a_job(client):
    old = make_version(client)
    new = make_version(client)
    publish(client.db, old.id, by="dev@local")
    publish(client.db, new.id, by="dev@local")  # old menjadi retired
    assert client.delete(f"/api/versions/{old.id}").status_code == 202


def test_delete_version_without_a_job_removes_only_the_row(client):
    # Peta dari CLI milik pemiliknya: barisnya hilang, berkasnya tidak pernah disentuh.
    v = make_version(client, job=False)
    r = client.delete(f"/api/versions/{v.id}")
    assert r.status_code == 200 and r.json() == {"status": "deleted"}
    assert v.id not in version_ids(client)
    assert any((client.maps / "floor10").rglob("report.html"))


def test_deleted_version_cannot_be_published(client):
    v = make_version(client, job=False)
    client.delete(f"/api/versions/{v.id}")
    r = client.post(
        f"/api/versions/{v.id}/publish", json={}, headers={"content-type": "application/json"}
    )
    assert r.status_code == 404


def test_has_splat_false_when_missing_and_404(client):
    v = make_version(client)
    rows = {r["id"]: r for r in client.get("/api/versions").json()}
    assert rows[v.id]["has_splat"] is False
    r = client.get(f"/api/versions/{v.id}/splat")
    assert r.status_code == 404
    assert r.json()["detail"] == "splat not found"


def test_splat_served_when_present(client):
    v = make_version(client)
    splat_dir = Path(v.path) / "splat"
    splat_dir.mkdir(parents=True, exist_ok=True)
    content = b"PK\x03\x04dummy-sog-bytes"
    (splat_dir / "scene.sog").write_bytes(content)
    rows = {r["id"]: r for r in client.get("/api/versions").json()}
    assert rows[v.id]["has_splat"] is True
    r = client.get(f"/api/versions/{v.id}/splat")
    assert r.status_code == 200
    assert r.content == content


def test_splat_requires_auth(client, monkeypatch):
    v = make_version(client)
    splat_dir = Path(v.path) / "splat"
    splat_dir.mkdir(parents=True, exist_ok=True)
    (splat_dir / "scene.sog").write_bytes(b"splat-data")
    monkeypatch.delenv("EUTOPOS_DEV_NO_AUTH", raising=False)
    monkeypatch.setenv("CF_ACCESS_TEAM_DOMAIN", "https://test.cloudflareaccess.com")
    monkeypatch.setenv("CF_ACCESS_AUD", "test-aud")
    assert client.get(f"/api/versions/{v.id}/splat").status_code == 401
    assert client.get(f"/api/versions/{v.id}/splat/placement").status_code == 401


def test_placement_404_not_aligned(client):
    v = make_version(client)
    r = client.get(f"/api/versions/{v.id}/splat/placement")
    assert r.status_code == 404
    assert r.json()["detail"]["code"] == "not_aligned"


def test_splat_views_returns_loader_output(client, monkeypatch):
    v = make_version(client)
    want = {
        "start": 0,
        "level_rotation_xyzw": [0, 0, 0, 1],
        "views": [{"name": "a.jpg", "center": [0, 0, 0], "forward": [0, 0, 1]}],
    }
    seen = []
    monkeypatch.setattr(splat_views, "load_views", lambda sfm: seen.append(sfm) or want)
    r = client.get(f"/api/versions/{v.id}/splat/views")
    assert r.status_code == 200 and r.json() == want
    assert seen[0] == Path(v.path) / "kp1024-r1024" / "sfm"


def test_splat_views_without_sfm_is_404_no_sfm(client):
    v = make_version(client)
    r = client.get(f"/api/versions/{v.id}/splat/views")
    assert r.status_code == 404 and r.json()["detail"]["code"] == "no_sfm"


def test_splat_views_unknown_version_is_404(client):
    r = client.get("/api/versions/999/splat/views")
    assert r.status_code == 404 and r.json()["detail"] == "version not found"


def test_splat_views_outside_maps_root_is_not_loaded(client, monkeypatch, tmp_path):
    v = register(client.db, "floor10", "L10", str(tmp_path / "outside"))

    def unexpected_load(sfm):
        pytest.fail("must not load an SfM model outside MAPS_ROOT")

    monkeypatch.setattr(splat_views, "load_views", unexpected_load)
    r = client.get(f"/api/versions/{v.id}/splat/views")
    assert r.status_code == 404 and r.json()["detail"]["code"] == "no_sfm"


def test_splat_views_empty_reconstruction_is_404_no_sfm(client, monkeypatch):
    v = make_version(client)

    def empty(sfm):
        raise ValueError("no registered images")

    monkeypatch.setattr(splat_views, "load_views", empty)
    r = client.get(f"/api/versions/{v.id}/splat/views")
    assert r.status_code == 404 and r.json()["detail"]["code"] == "no_sfm"


def test_placement_200_when_align_json_is_in_the_run_folder(client):
    """align.json yang dipasang `manage align` ada di <versi>/kp*-r*/, tempat Localizer membacanya.

    Sebelumnya endpoint mencari di folder job, jadi peta yang selaras tampil "belum terkalibrasi".
    """
    import json

    v = make_version(client)
    run = Path(v.path) / "kp1024-r1024"
    run.mkdir()
    (run / "align.json").write_text(
        json.dumps(
            {
                "meter_from_model": {
                    "scale": 0.43,
                    "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
                    "translation": [1.0, 2.0, 3.0],
                },
                "reference_points": 4,
                "residual_median_m": 0.05,
            }
        )
    )
    r = client.get(f"/api/versions/{v.id}/splat/placement")
    assert r.status_code == 200, r.text
    assert r.json()["scale"] == 0.43


def test_placement_404_when_align_json_is_only_in_the_job_folder(client):
    """Folder job bukan tempat align.json: satu pemilik jalur, sama dengan Localizer."""
    import json

    v = make_version(client)
    (Path(v.path) / "align.json").write_text(
        json.dumps(
            {
                "meter_from_model": {
                    "scale": 1.0,
                    "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
                    "translation": [0.0, 0.0, 0.0],
                },
                "reference_points": 4,
                "residual_median_m": 0.05,
            }
        )
    )
    r = client.get(f"/api/versions/{v.id}/splat/placement")
    assert r.status_code == 404 and r.json()["detail"]["code"] == "not_aligned"


def test_placement_200_when_aligned_in_db(client):
    v = make_version(client)
    align_params = {
        "meter_from_model": {
            "scale": 1.0,
            "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
            "translation": [0.0, 0.0, 0.0],
        },
        "reference_points": 4,
        "residual_median_m": 0.05,
    }
    row = Alignment(
        map_version_id=v.id,
        params=align_params,
        stats={},
        status="applied",
        source="fit",
        created_by="dev@local",
    )
    client.db.add(row)
    client.db.commit()
    r = client.get(f"/api/versions/{v.id}/splat/placement")
    assert r.status_code == 200
    data = r.json()
    assert data["scale"] == 1.0
    assert len(data["position"]) == 3
    assert len(data["rotation_xyzw"]) == 4


# --- Tiket agy 13: Task 7 tests ---


@pytest.mark.parametrize("status", ["queued", "running", "failed", "done"])
def test_splat_status_is_null_without_a_row_and_reflects_the_row(client, status):
    from server import splat_jobs

    v = make_version(client)
    row = client.get("/api/versions").json()[0]
    assert row["splat_status"] is None
    assert row["splat_stage"] is None
    assert row["splat_error"] is None

    sj = splat_jobs.enqueue(client.db, v.id)
    splat_jobs.set_stage(client.db, sj, "prepare")
    if status == "running":
        splat_jobs.claim_next(client.db)
        splat_jobs.set_stage(client.db, sj, "train")
    elif status == "failed":
        claimed = splat_jobs.claim_next(client.db)
        splat_jobs.set_stage(client.db, claimed, "train")
        splat_jobs.fail(client.db, claimed, "train failed")
    elif status == "done":
        claimed = splat_jobs.claim_next(client.db)
        splat_jobs.set_stage(client.db, claimed, "place")
        splat_jobs.finish(client.db, claimed, {"out": 1})

    row = client.get("/api/versions").json()[0]
    assert row["splat_status"] == status
    if status == "running":
        assert row["splat_stage"] == "train"
    elif status == "failed":
        assert row["splat_stage"] == "train"
    elif status == "done":
        assert row["splat_stage"] == "place"
    elif status == "queued":
        assert row["splat_stage"] == "prepare"


def test_splat_error_only_for_failed_rows(client):
    from server import splat_jobs

    v = make_version(client)
    splat_jobs.enqueue(client.db, v.id)
    claimed = splat_jobs.claim_next(client.db)
    splat_jobs.fail(client.db, claimed, "oom error")
    row = client.get("/api/versions").json()[0]
    assert row["splat_status"] == "failed"
    assert row["splat_error"] == "oom error"

    # Done row with old error column content must yield splat_error = None
    claimed.status = "done"
    claimed.error = "old error string"
    client.db.add(claimed)
    client.db.commit()

    row = client.get("/api/versions").json()[0]
    assert row["splat_status"] == "done"
    assert row["splat_error"] is None


def test_has_splat_is_file_based_and_independent_of_status(client):
    from server import splat_jobs

    v = make_version(client)
    splat_dir = Path(v.path) / "splat"
    splat_dir.mkdir(parents=True, exist_ok=True)
    (splat_dir / "scene.sog").write_bytes(b"PK\x03\x04old-sog")
    splat_jobs.enqueue(client.db, v.id)
    splat_jobs.claim_next(client.db)
    row = client.get("/api/versions").json()[0]
    assert row["has_splat"] is True
    assert row["splat_status"] == "running"

    v2 = make_version(client, area="floor9")
    splat_jobs.enqueue(client.db, v2.id)
    claimed2 = splat_jobs.claim_next(client.db)
    splat_jobs.fail(client.db, claimed2, "failed")
    rows = {r["id"]: r for r in client.get("/api/versions").json()}
    assert rows[v2.id]["has_splat"] is False
    assert rows[v2.id]["splat_status"] == "failed"


@pytest.mark.parametrize("prev_status", ["failed", "done"])
def test_rebuild_queues_a_failed_or_done_job(client, prev_status):
    from sqlmodel import select

    from server import splat_jobs
    from server.db import SplatJob

    v = make_version(client)
    splat_jobs.enqueue(client.db, v.id)
    claimed = splat_jobs.claim_next(client.db)
    if prev_status == "failed":
        splat_jobs.fail(client.db, claimed, "bad run")
    else:
        splat_jobs.finish(client.db, claimed, {"ok": 1})

    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 202
    assert r.json() == {"status": "queued"}

    client.db.expire_all()
    updated = client.db.exec(select(SplatJob).where(SplatJob.map_version_id == v.id)).first()
    assert updated.status == "queued"
    assert updated.error is None


def test_rebuild_creates_a_row_when_none_exists(client):
    from sqlmodel import select

    from server.db import SplatJob

    v = make_version(client)
    assert client.db.exec(select(SplatJob).where(SplatJob.map_version_id == v.id)).first() is None

    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 202
    assert r.json() == {"status": "queued"}

    client.db.expire_all()
    rows = client.db.exec(select(SplatJob).where(SplatJob.map_version_id == v.id)).all()
    assert len(rows) == 1
    assert rows[0].status == "queued"
    assert rows[0].params == {"steps": 30000, "min_opacity": 0.02}


@pytest.mark.parametrize("status", ["queued", "running"])
def test_rebuild_409_when_queued_or_running(client, status):
    from sqlmodel import select

    from server import splat_jobs
    from server.db import SplatJob

    v = make_version(client)
    splat_jobs.enqueue(client.db, v.id)
    if status == "running":
        splat_jobs.claim_next(client.db)

    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 409
    body = r.json()
    assert body["detail"]["code"] == "splat_busy"

    client.db.expire_all()
    row = client.db.exec(select(SplatJob).where(SplatJob.map_version_id == v.id)).first()
    assert row.status == status


def test_rebuild_404_for_unknown_version(client):
    from sqlmodel import select

    from server.db import SplatJob

    r = client.post("/api/versions/999/splat/rebuild", json={})
    assert r.status_code == 404
    assert client.db.exec(select(SplatJob)).all() == []


def test_rebuild_requires_login(client, monkeypatch):
    v = make_version(client)
    monkeypatch.delenv("EUTOPOS_DEV_NO_AUTH", raising=False)
    monkeypatch.setenv("CF_ACCESS_TEAM_DOMAIN", "https://test.cloudflareaccess.com")
    monkeypatch.setenv("CF_ACCESS_AUD", "test-aud")
    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 401


def test_rebuild_needs_admin(client, monkeypatch):
    from sqlmodel import select

    from server.db import SplatJob

    v = make_version(client)
    as_guest(client, monkeypatch)
    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 403
    assert client.db.exec(select(SplatJob)).all() == []


def test_rebuild_rejects_a_version_without_a_build_job(client):
    from sqlmodel import select

    from server.db import SplatJob

    v = make_version(client, job=False)
    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 409
    assert r.json()["detail"]["code"] == "splat_no_frames"
    assert client.db.exec(select(SplatJob)).all() == []


def test_rebuild_is_refused_while_its_job_is_being_deleted(client):
    from sqlmodel import select

    from server.db import SplatJob

    v = make_version(client)
    j = client.db.exec(select(MapJob).where(MapJob.map_version_id == v.id)).first()
    jobs.request_delete(client.db, j)
    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 409
    assert "deleted" in r.json()["detail"]
    assert client.db.exec(select(SplatJob)).all() == []


def test_rebuild_rejects_a_cross_site_form(client):
    from sqlmodel import select

    from server.db import SplatJob

    v = make_version(client)
    r = client.post(
        f"/api/versions/{v.id}/splat/rebuild",
        content=b"{}",
        headers={"Content-Type": "text/plain"},
    )
    assert r.status_code == 415
    assert client.db.exec(select(SplatJob)).all() == []


def test_rebuild_accepts_json_with_a_charset(client):
    v = make_version(client)
    r = client.post(
        f"/api/versions/{v.id}/splat/rebuild",
        content=b"{}",
        headers={"Content-Type": "application/json; charset=utf-8"},
    )
    assert r.status_code == 202


def test_rebuild_ignores_the_request_body(client):
    from sqlmodel import select

    from server.db import SplatJob

    v = make_version(client)
    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={"steps": 1, "min_opacity": 0.9})
    assert r.status_code == 202
    row = client.db.exec(select(SplatJob).where(SplatJob.map_version_id == v.id)).first()
    assert row.params == {"steps": 30000, "min_opacity": 0.02}


def test_rebuild_touches_nothing_else(client):
    from sqlmodel import select

    v = make_version(client)
    splat_dir = Path(v.path) / "splat"
    splat_dir.mkdir(parents=True, exist_ok=True)
    content = b"PK\x03\x04original-scene-sog"
    (splat_dir / "scene.sog").write_bytes(content)

    map_job = client.db.exec(select(MapJob).where(MapJob.map_version_id == v.id)).first()
    job_status_before = map_job.status
    version_status_before = v.status

    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 202

    client.db.expire_all()
    map_job_after = client.db.exec(select(MapJob).where(MapJob.map_version_id == v.id)).first()
    v_after = client.db.get(type(v), v.id)
    assert map_job_after.status == job_status_before
    assert v_after.status == version_status_before
    assert (splat_dir / "scene.sog").read_bytes() == content

    row = client.get("/api/versions").json()[0]
    assert row["has_splat"] is True


def test_rebuild_unexpected_value_error_is_not_reported_as_busy(client, monkeypatch):
    from server import splat_jobs

    v = make_version(client)

    def raise_unexpected(*args, **kwargs):
        raise ValueError("something unexpected")

    monkeypatch.setattr(splat_jobs, "enqueue", raise_unexpected)
    c = TestClient(client.app, raise_server_exceptions=False)
    r = c.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 500


def test_rebuild_non_admin_gets_403_even_for_an_unknown_version(client, monkeypatch):
    """403 sebelum 404: yang bukan admin tidak bisa menebak id versi lewat bedanya kode."""
    as_guest(client, monkeypatch)
    assert client.post("/api/versions/999/splat/rebuild", json={}).status_code == 403


def test_rebuild_maps_a_version_that_vanishes_before_queueing_to_404(client, monkeypatch):
    from server import splat_jobs

    v = make_version(client)

    def vanished(*args, **kwargs):
        raise ValueError("map version not found")

    monkeypatch.setattr(splat_jobs, "enqueue", vanished)
    r = client.post(f"/api/versions/{v.id}/splat/rebuild", json={})
    assert r.status_code == 404


def test_version_navigation_readiness_and_building(client, tmp_path):
    import json

    from sqlmodel import select

    from server.db import Alignment, SplatJob, publish

    valid_align = {
        "meter_from_model": {
            "scale": 1.0,
            "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
            "translation": [0.0, 0.0, 0.0],
        },
        "reference_points": 4,
        "residual_median_m": 0.05,
    }

    # 1. Versi kandidat -> navigation_ready false
    v1 = make_version(client, area="floor10")
    row1 = next(r for r in client.get("/api/versions").json() if r["id"] == v1.id)
    assert row1["navigation_ready"] is False
    assert row1["building_name"] == "HCM"
    assert row1["building_id"] > 0

    # 2. Terbit tanpa alignment (kasus floor10) -> false
    publish(client.db, v1.id)
    row2 = next(r for r in client.get("/api/versions").json() if r["id"] == v1.id)
    assert row2["navigation_ready"] is False

    # 3. Terbit dan selaras tanpa graf -> false
    from server.pipeline import run_dir

    align_file = run_dir(Path(v1.path)) / "align.json"  # layout nyata: kp*-r*/align.json
    align_file.parent.mkdir(parents=True, exist_ok=True)
    align_file.write_text(json.dumps(valid_align))
    row3 = next(r for r in client.get("/api/versions").json() if r["id"] == v1.id)
    assert row3["navigation_ready"] is False

    # 4. Terbit dengan align.json dan graf di folder area -> true
    graph_file = tmp_path / "maps" / "floor10" / "navgraph.json"
    graph_file.parent.mkdir(parents=True, exist_ok=True)
    graph_file.write_text(
        json.dumps(
            {
                "frame": "building",
                "units": "m",
                "nodes": [{"id": "P01", "x": 0.0, "y": 0.0}],
                "edges": [],
                "targets": [],
            }
        )
    )
    row4 = next(r for r in client.get("/api/versions").json() if r["id"] == v1.id)
    assert row4["navigation_ready"] is True

    # 5. Terbit dengan alignment di DB dan graf -> true (Review Focus 4)
    align_file.unlink()
    row5_no_align = next(r for r in client.get("/api/versions").json() if r["id"] == v1.id)
    assert row5_no_align["navigation_ready"] is False

    client.db.add(
        Alignment(
            map_version_id=v1.id,
            params=valid_align,
            stats={},
            status="applied",
            source="fit",
            created_by="admin",
        )
    )
    client.db.commit()
    row5 = next(r for r in client.get("/api/versions").json() if r["id"] == v1.id)
    assert row5["navigation_ready"] is True

    assert client.db.exec(select(SplatJob)).all() == []


# --- Task 6: mesh status & rebuild API tests ---


def _apply_alignment(client, version_id: int, scale: float = 1.0) -> dict:
    from sqlmodel import select

    params = {
        "meter_from_model": {
            "scale": scale,
            "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
            "translation": [0.0, 0.0, 0.0],
        },
        "reference_points": 4,
        "residual_median_m": 0.05,
    }
    for old in client.db.exec(
        select(Alignment).where(
            Alignment.map_version_id == version_id, Alignment.status == "applied"
        )
    ).all():
        old.status = "superseded"
        client.db.add(old)
    client.db.flush()
    client.db.add(
        Alignment(
            map_version_id=version_id,
            params=params,
            stats={},
            status="applied",
            source="fit",
            created_by="dev@local",
        )
    )
    client.db.commit()
    return params


@pytest.mark.parametrize("status", ["queued", "running", "done", "failed"])
def test_versions_report_mesh_status(client, status):
    from server import mesh_jobs

    v = make_version(client)
    _apply_alignment(client, v.id)

    mj = mesh_jobs.queue_mesh(client.db, v.id, force=True)
    if status == "queued":
        mesh_jobs.set_stage(client.db, mj, "inputs")
        mj.error = "stale error"
        client.db.add(mj)
        client.db.commit()
        expected_stage = "inputs"
    elif status == "running":
        claimed = mesh_jobs.claim_next(client.db)
        mesh_jobs.set_stage(client.db, claimed, "dense")
        claimed.error = "stale error"
        client.db.add(claimed)
        client.db.commit()
        expected_stage = "dense"
    elif status == "done":
        claimed = mesh_jobs.claim_next(client.db)
        mesh_jobs.set_stage(client.db, claimed, "place")
        mesh_jobs.finish(client.db, claimed, {"triangles": 100})
        claimed.error = "stale error"
        client.db.add(claimed)
        client.db.commit()
        expected_stage = "place"
    else:
        claimed = mesh_jobs.claim_next(client.db)
        mesh_jobs.set_stage(client.db, claimed, "dense")
        mesh_jobs.fail(client.db, claimed, "low vram")
        expected_stage = "dense"

    row = next(r for r in client.get("/api/versions").json() if r["id"] == v.id)
    assert row["mesh_status"] == status
    assert row["mesh_stage"] == expected_stage
    assert row["mesh_error"] == ("low vram" if status == "failed" else None)
    assert (row["mesh_finished_at"] is not None) == (status in {"done", "failed"})
    assert row["mesh_stale"] is False
    assert row["mesh_waiting_alignment"] is False
    assert row["mesh_reason"] is None


def test_versions_mesh_fields_without_a_row(client):
    v_aligned = make_version(client)
    _apply_alignment(client, v_aligned.id)
    v_unaligned = make_version(client)
    v_no_job = make_version(client, job=False)

    rows = {r["id"]: r for r in client.get("/api/versions").json()}

    aligned = rows[v_aligned.id]
    assert aligned["mesh_status"] is None
    assert aligned["mesh_stage"] is None
    assert aligned["mesh_error"] is None
    assert aligned["mesh_finished_at"] is None
    assert aligned["mesh_stale"] is False
    assert aligned["mesh_waiting_alignment"] is False
    assert aligned["mesh_reason"] is None

    unaligned = rows[v_unaligned.id]
    assert unaligned["mesh_status"] is None
    assert unaligned["mesh_stage"] is None
    assert unaligned["mesh_error"] is None
    assert unaligned["mesh_finished_at"] is None
    assert unaligned["mesh_stale"] is False
    assert unaligned["mesh_waiting_alignment"] is True
    assert unaligned["mesh_reason"] == "mesh_waiting_alignment"

    no_job = rows[v_no_job.id]
    assert no_job["mesh_status"] is None
    assert no_job["mesh_reason"] == "mesh_no_frames"


def test_versions_mesh_stale_after_alignment_change(client):
    from server import mesh_jobs

    v = make_version(client)
    _apply_alignment(client, v.id, scale=1.0)
    mesh_jobs.queue_mesh(client.db, v.id, force=True)
    claimed = mesh_jobs.claim_next(client.db)
    mesh_jobs.finish(client.db, claimed, {"triangles": 100})

    row_before = next(r for r in client.get("/api/versions").json() if r["id"] == v.id)
    assert row_before["mesh_status"] == "done"
    assert row_before["mesh_stale"] is False

    _apply_alignment(client, v.id, scale=2.0)

    row_after = next(r for r in client.get("/api/versions").json() if r["id"] == v.id)
    assert row_after["mesh_status"] == "done"
    assert row_after["mesh_stale"] is True


@pytest.mark.parametrize("prev_status", ["done", "failed"])
def test_rebuild_mesh_queues_a_done_or_failed_job(client, monkeypatch, prev_status):
    from sqlmodel import select

    from server import mesh_jobs
    from server.db import MeshJob

    monkeypatch.delenv("EUTOPOS_MESH_AUTO", raising=False)
    v = make_version(client)
    _apply_alignment(client, v.id, scale=1.0)
    mesh_jobs.queue_mesh(client.db, v.id, force=True)
    claimed = mesh_jobs.claim_next(client.db)
    if prev_status == "failed":
        mesh_jobs.fail(client.db, claimed, "bad run")
    else:
        mesh_jobs.finish(client.db, claimed, {"triangles": 100})
    new_align = _apply_alignment(client, v.id, scale=1.5)

    r = client.post(f"/api/versions/{v.id}/mesh/rebuild", json={})
    assert r.status_code == 202
    assert r.json() == {"status": "queued"}

    client.db.expire_all()
    updated = client.db.exec(select(MeshJob).where(MeshJob.map_version_id == v.id)).first()
    assert updated.status == "queued"
    assert updated.error is None
    assert updated.align_hash == mesh_jobs.align_hash(new_align)


def test_rebuild_mesh_creates_a_row_when_none(client, monkeypatch):
    from sqlmodel import select

    from server import mesh_jobs
    from server.db import MeshJob

    monkeypatch.delenv("EUTOPOS_MESH_AUTO", raising=False)
    v = make_version(client)
    align = _apply_alignment(client, v.id, scale=1.2)
    assert client.db.exec(select(MeshJob).where(MeshJob.map_version_id == v.id)).first() is None

    r = client.post(f"/api/versions/{v.id}/mesh/rebuild", json={})
    assert r.status_code == 202
    assert r.json() == {"status": "queued"}

    client.db.expire_all()
    rows = client.db.exec(select(MeshJob).where(MeshJob.map_version_id == v.id)).all()
    assert len(rows) == 1
    assert rows[0].status == "queued"
    assert rows[0].error is None
    assert rows[0].align_hash == mesh_jobs.align_hash(align)


def test_rebuild_mesh_requires_admin(client, monkeypatch):
    from sqlmodel import select

    from server.db import MeshJob

    v = make_version(client)
    _apply_alignment(client, v.id)
    as_guest(client, monkeypatch)

    r = client.post(f"/api/versions/{v.id}/mesh/rebuild", json={})
    assert r.status_code == 403
    assert r.json()["detail"] == "only admins can rebuild the mesh"
    assert client.db.exec(select(MeshJob)).all() == []


def test_rebuild_mesh_requires_login(client, monkeypatch):
    from sqlmodel import select

    from server.db import MeshJob

    v = make_version(client)
    _apply_alignment(client, v.id)
    monkeypatch.delenv("EUTOPOS_DEV_NO_AUTH", raising=False)
    monkeypatch.setenv("CF_ACCESS_TEAM_DOMAIN", "https://test.cloudflareaccess.com")
    monkeypatch.setenv("CF_ACCESS_AUD", "test-aud")

    r = client.post(f"/api/versions/{v.id}/mesh/rebuild", json={})
    assert r.status_code == 401
    assert client.db.exec(select(MeshJob)).all() == []


def test_rebuild_mesh_rejects_a_cross_site_form(client):
    from sqlmodel import select

    from server.db import MeshJob

    v = make_version(client)
    _apply_alignment(client, v.id)

    r = client.post(
        f"/api/versions/{v.id}/mesh/rebuild",
        content=b"{}",
        headers={"Content-Type": "text/plain"},
    )
    assert r.status_code == 415
    assert client.db.exec(select(MeshJob)).all() == []


def test_rebuild_mesh_404_for_unknown_version(client):
    from sqlmodel import select

    from server.db import MeshJob

    r = client.post("/api/versions/999/mesh/rebuild", json={})
    assert r.status_code == 404
    assert r.json()["detail"] == "version not found"
    assert client.db.exec(select(MeshJob)).all() == []


@pytest.mark.parametrize(
    ("case", "expected_code"),
    [
        ("no_frames", "mesh_no_frames"),
        ("not_aligned", "mesh_not_aligned"),
        ("busy_queued", "mesh_busy"),
        ("busy_running", "mesh_busy"),
        ("inactive_rejected", "mesh_version_inactive"),
        ("inactive_retired", "mesh_version_inactive"),
    ],
)
def test_rebuild_mesh_conflicts(client, case, expected_code):
    from sqlmodel import select

    from server import mesh_jobs
    from server.db import MeshJob

    if case == "no_frames":
        v = make_version(client, job=False)
        _apply_alignment(client, v.id)
        before = None
    elif case == "not_aligned":
        v = make_version(client)
        before = None
    elif case == "busy_queued":
        v = make_version(client)
        _apply_alignment(client, v.id)
        mj = mesh_jobs.queue_mesh(client.db, v.id, force=True)
        before = (mj.id, mj.status, mj.stage, mj.align_hash)
    elif case == "busy_running":
        v = make_version(client)
        _apply_alignment(client, v.id)
        mesh_jobs.queue_mesh(client.db, v.id, force=True)
        mj = mesh_jobs.claim_next(client.db)
        mesh_jobs.set_stage(client.db, mj, "dense")
        before = (mj.id, mj.status, mj.stage, mj.align_hash)
    else:
        v = make_version(client)
        _apply_alignment(client, v.id)
        v.status = "rejected" if case == "inactive_rejected" else "retired"
        client.db.add(v)
        client.db.commit()
        before = None

    r = client.post(f"/api/versions/{v.id}/mesh/rebuild", json={})
    assert r.status_code == 409
    assert r.json()["detail"]["code"] == expected_code

    client.db.expire_all()
    row = client.db.exec(select(MeshJob).where(MeshJob.map_version_id == v.id)).first()
    if before is None:
        assert row is None
    else:
        assert (row.id, row.status, row.stage, row.align_hash) == before


def test_rebuild_mesh_refused_while_its_job_is_being_deleted(client):
    from sqlmodel import select

    from server.db import MeshJob

    v = make_version(client)
    _apply_alignment(client, v.id)
    j = client.db.exec(select(MapJob).where(MapJob.map_version_id == v.id)).first()
    jobs.request_delete(client.db, j)

    r = client.post(f"/api/versions/{v.id}/mesh/rebuild", json={})
    assert r.status_code == 409
    assert "deleted" in r.json()["detail"]
    assert client.db.exec(select(MeshJob)).all() == []


def test_rebuild_mesh_returns_500_when_queue_returns_none(client, monkeypatch):
    from server import mesh_jobs

    v = make_version(client)
    _apply_alignment(client, v.id)
    monkeypatch.setattr(mesh_jobs, "queue_mesh", lambda *args, **kwargs: None)

    c = TestClient(client.app, raise_server_exceptions=False)
    r = c.post(f"/api/versions/{v.id}/mesh/rebuild", json={})
    assert r.status_code == 500
    assert r.json()["detail"] == "mesh job could not be queued"
