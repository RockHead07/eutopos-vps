"""Uji antrean mesh dan migrasi 0011 dengan SQLite sementara."""

from datetime import UTC, datetime
from hashlib import sha256

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect
from sqlmodel import Session, SQLModel, create_engine, select

from server import db, mesh_jobs
from server.jobs import ERROR_MAX
from tests.conftest import make_building


@pytest.fixture
def session(tmp_path, monkeypatch):
    monkeypatch.setenv("EUTOPOS_MESH_AUTO", "1")
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path / "maps"))
    engine = create_engine(f"sqlite:///{tmp_path / 'jobs.sqlite'}")
    SQLModel.metadata.create_all(engine)
    try:
        with Session(engine) as s:
            bld = make_building(s)
            s.add(db.Area(id="test-area", name="Test area", building_id=bld.id))
            s.commit()
            yield s
    finally:
        engine.dispose()


@pytest.fixture
def version(session, tmp_path):
    return db.register(session, "test-area", "Test area", str(tmp_path / "maps" / "v1"))


@pytest.fixture
def built(session, version):
    session.add(
        db.MapJob(
            area_id=version.area_id, map_version_id=version.id, created_by="test", status="done"
        )
    )
    session.commit()
    return version


def apply_alignment(session, version, scale=1):
    params = {
        "reference_points": 4,
        "residual_median_m": 0.0,
        "meter_from_model": {
            "scale": scale,
            "rotation_xyzw": [0, 0, 0, 1],
            "translation": [0, 0, 0],
        },
    }
    current = session.exec(
        select(db.Alignment).where(
            db.Alignment.map_version_id == version.id, db.Alignment.status == "applied"
        )
    ).first()
    if current is not None:
        current.status = "superseded"
        session.flush()
    session.add(
        db.Alignment(
            map_version_id=version.id,
            params=params,
            stats={},
            status="applied",
            source="fit",
            created_by="test",
        )
    )
    session.commit()
    return params


def test_align_hash_uses_only_the_sorted_transform():
    align = {
        "reference_points": 4,
        "meter_from_model": {"translation": [0, 0, 0], "scale": 1, "rotation_xyzw": [0, 0, 0, 1]},
    }
    expected = sha256(
        b'{"rotation_xyzw": [0, 0, 0, 1], "scale": 1, "translation": [0, 0, 0]}'
    ).hexdigest()
    assert mesh_jobs.align_hash(align) == expected


@pytest.mark.parametrize("value", ["1", " TRUE ", "Yes", "oN", "0", "false", ""])
def test_mesh_auto_enabled_parses_env(monkeypatch, value):
    monkeypatch.setenv("EUTOPOS_MESH_AUTO", value)
    assert mesh_jobs.mesh_auto_enabled() is (value in {"1", " TRUE ", "Yes", "oN"})


def test_queue_requires_alignment(session, built):
    assert mesh_jobs.queue_mesh(session, built.id, force=True) is None
    align = apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    assert (job.map_version_id, job.status, job.align_hash) == (
        built.id,
        "queued",
        mesh_jobs.align_hash(align),
    )


def test_queue_skips_version_without_build_job(session, version, capsys):
    apply_alignment(session, version)
    assert mesh_jobs.queue_mesh(session, version.id, force=True) is None
    assert session.exec(select(db.MeshJob)).all() == []
    assert capsys.readouterr().err == ""


def test_queue_is_noop_when_auto_off(session, built, monkeypatch):
    apply_alignment(session, built)
    monkeypatch.delenv("EUTOPOS_MESH_AUTO")
    assert mesh_jobs.queue_mesh(session, built.id) is None
    assert session.exec(select(db.MeshJob)).all() == []
    assert mesh_jobs.queue_mesh(session, built.id, force=True).status == "queued"


@pytest.mark.parametrize("status", ["rejected", "retired"])
def test_queue_skips_ineligible_status(session, built, status):
    apply_alignment(session, built)
    built.status = status
    session.commit()
    assert mesh_jobs.queue_mesh(session, built.id, force=True) is None
    assert session.exec(select(db.MeshJob)).all() == []


def test_queue_skips_missing_version(session):
    assert mesh_jobs.queue_mesh(session, 1, force=True) is None


@pytest.mark.parametrize("status", ["queued", "running"])
def test_queue_idempotent_while_active(session, built, status):
    apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    if status == "running":
        mesh_jobs.claim_next(session)
        mesh_jobs.set_stage(session, job, "dense")
    session.refresh(job)
    snapshot = job.model_dump()
    apply_alignment(session, built, scale=2)
    result = mesh_jobs.queue_mesh(session, built.id, force=True)
    assert result is job
    assert result.model_dump() == snapshot


def test_queue_requeues_on_new_alignment(session, built):
    apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    original_id = job.id
    mesh_jobs.claim_next(session)
    mesh_jobs.set_stage(session, job, "pack")
    mesh_jobs.finish(session, job, {"mesh": True})
    assert mesh_jobs.queue_mesh(session, built.id).status == "done"
    assert job.summary == {"mesh": True}
    assert mesh_jobs.queue_mesh(session, built.id, force=True).status == "queued"

    mesh_jobs.claim_next(session)
    mesh_jobs.set_stage(session, job, "pack")
    mesh_jobs.finish(session, job, {"mesh": True})
    new_align = apply_alignment(session, built, scale=2)
    new_job = mesh_jobs.queue_mesh(session, built.id)
    assert (new_job.id, new_job.status, new_job.align_hash) == (
        original_id,
        "queued",
        mesh_jobs.align_hash(new_align),
    )
    assert (new_job.stage, new_job.summary, new_job.error) == (None, None, None)
    assert (new_job.started_at, new_job.finished_at) == (None, None)


def test_queue_retries_a_failed_job(session, built):
    apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    mesh_jobs.claim_next(session)
    mesh_jobs.set_stage(session, job, "dense")
    mesh_jobs.fail(session, job, "x" * ERROR_MAX + "tail")
    assert job.error == "x" * (ERROR_MAX - 4) + "tail"
    assert mesh_jobs.queue_mesh(session, built.id) is job
    assert job.status == "queued"
    assert (job.stage, job.error, job.started_at, job.finished_at) == (None,) * 4


def test_queue_recovers_concurrent_insert(session, built, monkeypatch, capsys):
    apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    original_id = job.id
    # Simulasikan pembacaan tepat sebelum insert pesaing. Constraint SQLite memicu IntegrityError.
    existing = mesh_jobs._existing

    def simulate_insert_race(s, version_id):
        monkeypatch.setattr(mesh_jobs, "_existing", existing)
        return None

    monkeypatch.setattr(mesh_jobs, "_existing", simulate_insert_race)
    assert mesh_jobs.queue_mesh(session, built.id).id == original_id
    assert len(session.exec(select(db.MeshJob)).all()) == 1
    assert capsys.readouterr().err == ""


def test_finish_requeues_when_alignment_changed_meanwhile(session, built, monkeypatch):
    apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    original_id = job.id
    mesh_jobs.claim_next(session)
    new_align = apply_alignment(session, built, scale=2)
    monkeypatch.delenv("EUTOPOS_MESH_AUTO")
    mesh_jobs.finish(session, job, {"mesh": True})
    assert (job.id, job.status, job.align_hash) == (
        original_id,
        "queued",
        mesh_jobs.align_hash(new_align),
    )
    assert job.finished_at is None and job.summary is None


def test_recover_stale_fails_running(session, built):
    apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    assert mesh_jobs.claim_next(session) is job
    mesh_jobs.set_stage(session, job, "dense")
    assert mesh_jobs.recover_stale(session) == 1
    assert (job.status, job.stage, job.error) == (
        "failed",
        "dense",
        "the mesh worker stopped mid-job; rebuild it",
    )
    assert job.finished_at is not None
    assert mesh_jobs.recover_stale(session) == 0


def test_status_for_reports_stale_and_waiting(session, built, tmp_path):
    assert mesh_jobs.status_for(session, built) == {
        "status": None,
        "stage": None,
        "error": None,
        "finished_at": None,
        "stale": False,
        "waiting_alignment": True,
        "reason": "mesh_waiting_alignment",
    }
    other = db.register(session, built.area_id, "Test area", str(tmp_path / "other"))
    assert mesh_jobs.status_for(session, other)["reason"] == "mesh_no_frames"
    assert mesh_jobs.status_for(session, other)["waiting_alignment"] is True
    apply_alignment(session, other)
    assert mesh_jobs.status_for(session, other)["waiting_alignment"] is False
    assert mesh_jobs.status_for(session, other)["reason"] == "mesh_no_frames"
    apply_alignment(session, built)
    job = mesh_jobs.queue_mesh(session, built.id)
    job.status, job.stage = "done", "pack"
    job.finished_at = datetime(2026, 12, 1, 12, 30, tzinfo=UTC)
    session.commit()
    assert mesh_jobs.status_for(session, built)["stale"] is False
    apply_alignment(session, built, scale=2)
    assert mesh_jobs.status_for(session, built) == {
        "status": "done",
        "stage": "pack",
        "error": None,
        "finished_at": "2026-12-01T12:30:00+00:00",
        "stale": True,
        "waiting_alignment": False,
        "reason": None,
    }


def test_queue_never_raises(session, built, monkeypatch, capsys):
    version_id = built.id

    def broken(s, version, root):
        s.add(db.MeshJob(map_version_id=version.id))
        s.flush()
        raise RuntimeError("first line\nsecond line")

    monkeypatch.setattr(mesh_jobs.alignment, "version_alignment", broken)
    assert mesh_jobs.queue_mesh(session, version_id) is None
    assert capsys.readouterr().err == (
        f"warning: could not queue a mesh build for version {version_id}: first line second line\n"
    )
    assert session.exec(select(db.MeshJob)).all() == []
    assert session.get(db.MapVersion, version_id) is built


def test_migration_0011_up_down(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'mig.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    cfg = Config("server/alembic.ini")

    def check(present):
        engine = create_engine(url)
        try:
            inspector = inspect(engine)
            assert ("mesh_job" in inspector.get_table_names()) is present
            if present:
                assert any(
                    u["column_names"] == ["map_version_id"]
                    for u in inspector.get_unique_constraints("mesh_job")
                )
                (fk,) = inspector.get_foreign_keys("mesh_job")
                assert fk["referred_table"] == "map_version"
                assert fk["options"]["ondelete"] == "CASCADE"
        finally:
            engine.dispose()

    command.upgrade(cfg, "head")
    check(True)
    assert ScriptDirectory.from_config(cfg).get_revision("0011").down_revision == "0010"
    command.downgrade(cfg, "0010")
    check(False)
    command.upgrade(cfg, "head")
    check(True)
