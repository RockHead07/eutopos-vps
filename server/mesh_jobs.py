"""Antrean mesh per versi peta, dengan satu pekerja dan pemulihan saat mulai ulang."""

import json
import os
import sys
from datetime import UTC, datetime
from hashlib import sha256

from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from server import alignment, navgraph
from server.db import MapJob, MapVersion, MeshJob, iso_utc
from server.jobs import ERROR_MAX

STATUSES = {"queued", "running", "done", "failed"}


def mesh_auto_enabled() -> bool:
    """Pemicu mesh otomatis hanya hidup bila diminta."""
    return os.environ.get("EUTOPOS_MESH_AUTO", "").strip().lower() in {"1", "true", "yes", "on"}


def align_hash(align: dict) -> str:
    """Hash transformasi dari model ke kerangka gedung."""
    return sha256(json.dumps(align["meter_from_model"], sort_keys=True).encode()).hexdigest()


def _current_hash(session: Session, version: MapVersion) -> str | None:
    align = alignment.version_alignment(session, version, navgraph.maps_root())
    return align_hash(align) if align is not None else None


def _has_build_job(session: Session, version_id: int) -> bool:
    stmt = select(MapJob.id).where(MapJob.map_version_id == version_id)
    return session.exec(stmt).first() is not None


def _save(session: Session, job: MeshJob) -> None:
    # Tanpa refresh: transaksi baru akan tertahan selama subprocess pelatihan yang panjang.
    session.add(job)
    session.commit()


def _existing(session: Session, map_version_id: int) -> MeshJob | None:
    stmt = select(MeshJob).where(MeshJob.map_version_id == map_version_id).with_for_update()
    return session.exec(stmt).first()


def queue_mesh(session: Session, version_id: int, *, force: bool = False) -> MeshJob | None:
    """Antrekan mesh bila versi dan penyelarasannya siap."""
    try:
        if not force and not mesh_auto_enabled():
            return None
        version = session.get(MapVersion, version_id)
        if version is None or version.status in {"rejected", "retired"}:
            return None
        if not _has_build_job(session, version_id):
            return None
        current_hash = _current_hash(session, version)
        if current_hash is None:
            return None

        job = _existing(session, version_id)
        if job is None:
            job = MeshJob(map_version_id=version_id, align_hash=current_hash)
            try:
                _save(session, job)
            except IntegrityError:
                session.rollback()
                existing = _existing(session, version_id)
                if existing is None:
                    raise
                return existing
            return job
        if job.status in {"queued", "running"}:
            return job
        if job.status == "done" and job.align_hash == current_hash and not force:
            return job
        job.status, job.align_hash = "queued", current_hash
        job.error, job.summary, job.stage = None, None, None
        job.started_at, job.finished_at = None, None
        _save(session, job)
        return job
    except Exception as exc:
        try:
            session.rollback()
        except Exception:
            pass
        detail = " ".join(str(exc).splitlines())
        print(
            f"warning: could not queue a mesh build for version {version_id}: {detail}",
            file=sys.stderr,
            flush=True,
        )
        return None


def claim_next(session: Session) -> MeshJob | None:
    """Ambil pekerjaan queued tertua dan tandai running."""
    stmt = (
        select(MeshJob)
        .where(MeshJob.status == "queued")
        .order_by(MeshJob.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    job = session.exec(stmt).first()
    if job is None:
        session.rollback()
        return None
    job.status, job.stage, job.started_at = "running", None, datetime.now(UTC)
    _save(session, job)
    return job


def set_stage(session: Session, job: MeshJob, stage: str) -> None:
    job.stage = stage
    _save(session, job)


def finish(session: Session, job: MeshJob, summary: dict) -> None:
    version_id, built_hash = job.map_version_id, job.align_hash
    job.status, job.summary, job.finished_at = "done", summary, datetime.now(UTC)
    _save(session, job)
    version = session.get(MapVersion, version_id)
    if version is not None:
        current_hash = _current_hash(session, version)
        if current_hash is not None and current_hash != built_hash:
            queue_mesh(session, version_id, force=True)


def fail(session: Session, job: MeshJob, error: str) -> None:
    job.status, job.error, job.finished_at = "failed", error[-ERROR_MAX:], datetime.now(UTC)
    _save(session, job)


def recover_stale(session: Session) -> int:
    """Saat pekerja mulai: semua running kehilangan pemilik (hanya satu instance)."""
    stale = session.exec(select(MeshJob).where(MeshJob.status == "running")).all()
    for job in stale:
        fail(session, job, "the mesh worker stopped mid-job; rebuild it")
    return len(stale)


def status_for(session: Session, version: MapVersion) -> dict:
    """Status mesh dan alasan bila versi belum memperoleh job."""
    stmt = select(MeshJob).where(MeshJob.map_version_id == version.id)
    job = session.exec(stmt).first()
    current_hash = _current_hash(session, version)
    waiting_alignment = job is None and current_hash is None
    reason = None
    if job is None:
        if not _has_build_job(session, version.id):
            reason = "mesh_no_frames"
        elif waiting_alignment:
            reason = "mesh_waiting_alignment"
    return {
        "status": job.status if job else None,
        "stage": job.stage if job else None,
        "error": job.error if job else None,
        "finished_at": iso_utc(job.finished_at) if job and job.finished_at else None,
        "stale": job is not None and job.status == "done" and current_hash != job.align_hash,
        "waiting_alignment": waiting_alignment,
        "reason": reason,
    }


def record_import(session: Session, version_id: int, align: dict, sha: str) -> MeshJob:
    """Catat hasil impor mesh manual sebagai pekerjaan selesai untuk versi ini."""
    job = _existing(session, version_id)
    if job is not None and job.status == "running":
        raise ValueError(f"a mesh build is running for version {version_id}; wait for it to finish")
    digest = align_hash(align)
    summary = {"source": "import", "sha256": sha}
    now = datetime.now(UTC)
    if job is None:
        job = MeshJob(
            map_version_id=version_id,
            status="done",
            stage="import",
            align_hash=digest,
            summary=summary,
            error=None,
            started_at=None,
            finished_at=now,
        )
    else:
        job.status = "done"
        job.stage = "import"
        job.align_hash = digest
        job.summary = summary
        job.error = None
        job.started_at = None
        job.finished_at = now
    _save(session, job)
    return job
