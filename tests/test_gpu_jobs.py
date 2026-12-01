"""Shared GPU worker queue and failure handling."""

import pytest
from sqlmodel import Session, SQLModel, create_engine

from server import gpu_jobs, jobs
from server.db import Area, MapJob
from server.jobs import ERROR_MAX
from tests.conftest import make_building


@pytest.fixture
def case(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'jobs.sqlite'}")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        building = make_building(session)
        session.add(Area(id="floor10", name="Test floor", building_id=building.id))
        session.commit()
        job = MapJob(area_id="floor10", created_by="test", status="queued")
        session.add(job)
        session.commit()
        yield session, job
    engine.dispose()


def test_claim_when_idle_waits_for_map_jobs(case):
    session, map_job = case
    calls = []
    claimed = object()

    def claim_next(s):
        calls.append(s)
        return claimed

    for status in ("queued", "running"):
        map_job.status = status
        session.commit()
        assert gpu_jobs.claim_when_idle(session, claim_next) is None
        assert calls == []

    map_job.status = "done"
    session.commit()
    assert gpu_jobs.claim_when_idle(session, claim_next) is claimed
    assert calls == [session]


def test_fail_with_log_truncates_message_and_persists_log_tail(case, tmp_path):
    session, job = case
    message = "failure start: " + "m" * (2 * ERROR_MAX)
    log = tmp_path / "log.txt"
    log.write_text("discard this: " + "l" * (2 * ERROR_MAX) + " keep log end", encoding="utf-8")

    gpu_jobs.fail_with_log(session, jobs.fail, job, RuntimeError(message), log, "mesh")

    session.refresh(job)
    assert job.status == "failed"
    assert job.error.startswith(message[: ERROR_MAX // 2] + "\n")
    assert job.error.endswith("keep log end")
    assert len(job.error) <= ERROR_MAX


def test_fail_with_log_marks_failed_when_tail_raises(case, tmp_path):
    session, job = case
    log = tmp_path / "log.txt"
    calls = []

    def bad_tail(path):
        calls.append(path)
        raise OSError("log unreadable")

    gpu_jobs.fail_with_log(
        session, jobs.fail, job, RuntimeError("boom"), log, "mesh", tail=bad_tail
    )

    session.refresh(job)
    assert calls == [log]
    assert job.status == "failed"
    assert job.error == "boom"


def test_fail_with_log_tolerates_deleted_row(case, capsys):
    session, job = case

    def cannot_mark_failed(s, row, error):
        row.status = "failed"
        s.flush()
        raise RuntimeError("job row deleted\nconcurrent cleanup")

    gpu_jobs.fail_with_log(session, cannot_mark_failed, job, RuntimeError("boom"), None, "mesh")

    session.refresh(job)
    assert job.status == "queued"
    assert (
        capsys.readouterr().err
        == "warning: could not mark mesh job failed: job row deleted concurrent cleanup\n"
    )
