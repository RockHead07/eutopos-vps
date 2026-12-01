"""Queue priority and failure reporting shared by GPU workers."""

import sys
from collections.abc import Callable
from pathlib import Path

from sqlmodel import Session, select

from server.db import MapJob
from server.jobs import ERROR_MAX
from server.worker import log_tail


def map_work_pending(session) -> bool:
    return (
        session.exec(select(MapJob.id).where(MapJob.status.in_(["queued", "running"]))).first()
        is not None
    )


def claim_when_idle[T](session: Session, claim_next: Callable[[Session], T | None]) -> T | None:
    # A map queue that never empties can starve splats; accepted for v1.
    if map_work_pending(session):
        return None
    return claim_next(session)


def fail_with_log[T](
    session: Session,
    fail: Callable[[Session, T, str], None],
    job: T,
    exc: BaseException,
    log: Path | None,
    label: str,
    tail: Callable[[Path], str] = log_tail,
) -> None:
    try:
        session.rollback()
        msg = str(exc)[: ERROR_MAX // 2]
        try:
            tail_text = tail(log) if log is not None else ""
        except Exception:
            tail_text = ""
        tail_text = tail_text[-(ERROR_MAX - len(msg) - 1) :]
        fail(session, job, f"{msg}\n{tail_text}".strip())
    except Exception as failure:
        # A deleted version may have CASCADE-deleted this job during training.
        try:
            session.rollback()
        except Exception:
            pass
        detail = " ".join(str(failure).splitlines())
        print(f"warning: could not mark {label} job failed: {detail}", file=sys.stderr, flush=True)
