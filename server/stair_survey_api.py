"""API daftar pemindaian tangga dan perhitungan pose/bentuk tangga milik MapSet."""

import hashlib

import h5py
import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import select

from server import mapset_content, stair_survey, uploads
from server.buildings_api import _admin_json
from server.db import Area, MapJob, MapSet, MapSetFloor, StairSurvey, iso_utc
from server.map_frames import frame_params_from_env
from server.quick_align import read_frames
from server.stair_shape import levels

router = APIRouter(prefix="/api/map-sets/{group_id}")
WRITE = [Depends(_admin_json)]
MAX_SURVEY_JOBS = 5


class SurveyCreateIn(BaseModel):
    upper_floor_id: str
    lower_floor_id: str
    job_ids: list[int]


def _survey_out(row: StairSurvey) -> dict:
    return {
        "id": row.id,
        "map_set_id": row.map_set_id,
        "upper_floor_id": row.upper_floor_id,
        "lower_floor_id": row.lower_floor_id,
        "job_ids": row.job_ids,
        "status": row.status,
        "progress": row.progress,
        "error": row.error,
        "summary": row.summary,
        "result_pose_id": row.result_pose_id,
        "created_by": row.created_by,
        "created_at": iso_utc(row.created_at),
        "started_at": iso_utc(row.started_at) if row.started_at is not None else None,
        "finished_at": iso_utc(row.finished_at) if row.finished_at is not None else None,
    }


def _scan_digest(job: MapJob) -> str | None:
    """Sidik jejak rekaman. Unggahan ulang menghasilkan pekerjaan baru dengan isi yang sama."""
    try:
        with (stair_survey.scan_dir(job) / "capture" / "frames.jsonl").open("rb") as source:
            return hashlib.file_digest(source, "sha256").hexdigest()
    except OSError:
        return None


def _scan_item(job: MapJob, params: dict) -> dict | None:
    folder = stair_survey.scan_dir(job)
    frames_path = folder / "capture" / "frames.jsonl"
    features_path = folder / f"kp{params['max_kp']}-r{params['resize']}" / "features.h5"
    global_path = folder / f"global-r{params['global_resize']}.h5"
    if not (frames_path.is_file() and features_path.is_file() and global_path.is_file()):
        return None
    try:
        raw = read_frames(frames_path)
        # Pekerjaan yang terhenti di tengah bisa meninggalkan .h5 setengah tertulis.
        for path in (features_path, global_path):
            h5py.File(path, "r").close()
    except (OSError, ValueError):
        return None
    if not raw:
        return None
    z = np.array([float(frame["position"][1]) for frame in raw], dtype=float)
    lv = levels(z)
    if lv is None:
        return None
    return {
        "job_id": job.id,
        "area_id": job.area_id,
        "status": job.status,
        "created_at": iso_utc(job.created_at),
        "frames": len(raw),
        "rise_m": round(lv[0] - lv[1], 2),
    }


@router.get("/stair-scans")
def list_stair_scans(group_id: int, user: uploads.User, s: uploads.DB) -> list[dict]:
    group = s.get(MapSet, group_id)
    if group is None:
        raise HTTPException(404, "map set not found")
    jobs = s.exec(
        select(MapJob)
        .join(Area, MapJob.area_id == Area.id)
        .where(Area.building_id == group.building_id, MapJob.status.in_(("done", "failed")))
        .order_by(MapJob.created_at.desc(), MapJob.id.desc())
    ).all()
    params = frame_params_from_env()
    out: list[dict] = []
    seen: set[str | None] = set()
    for job in jobs:
        item = _scan_item(job, params)
        if item is not None and (digest := _scan_digest(job)) not in seen:
            seen.add(digest)
            out.append(item)
    return out


@router.post("/stair-surveys", status_code=201, dependencies=WRITE)
def create_stair_survey(
    group_id: int, body: SurveyCreateIn, user: uploads.User, s: uploads.DB
) -> dict:
    if body.upper_floor_id == body.lower_floor_id:
        raise HTTPException(422, "upper and lower floors must differ")
    if not 1 <= len(body.job_ids) <= MAX_SURVEY_JOBS:
        raise HTTPException(422, f"expected 1 to {MAX_SURVEY_JOBS} job_ids")
    if len(set(body.job_ids)) != len(body.job_ids) or any(j <= 0 for j in body.job_ids):
        raise HTTPException(422, "job_ids must be unique positive integers")

    group = s.get(MapSet, group_id)
    if group is None:
        raise HTTPException(404, "map set not found")
    if not mapset_content.is_managed(s, group_id):
        raise HTTPException(409, "content not set up")

    for floor_id in (body.upper_floor_id, body.lower_floor_id):
        floor = s.get(MapSetFloor, floor_id)
        if floor is None or floor.map_set_id != group_id:
            raise HTTPException(404, "floor not found")

    digests: list[str] = []
    for job_id in body.job_ids:
        job = s.get(MapJob, job_id)
        if job is None:
            raise HTTPException(404, "job not found")
        area = s.get(Area, job.area_id)
        if area is None or area.building_id != group.building_id:
            raise HTTPException(404, "job not found")
        if (digest := _scan_digest(job)) is not None:
            digests.append(digest)
    if len(set(digests)) != len(digests):
        raise HTTPException(422, "job_ids contain the same scan twice")

    try:
        row = stair_survey.queue_survey(
            s, group_id, body.upper_floor_id, body.lower_floor_id, body.job_ids, user
        )
        s.commit()
    except ValueError as exc:
        s.rollback()
        raise HTTPException(409, "survey is already active") from exc
    s.refresh(row)
    return _survey_out(row)


@router.get("/stair-surveys/latest")
def latest_stair_survey(group_id: int, user: uploads.User, s: uploads.DB) -> dict | None:
    if s.get(MapSet, group_id) is None:
        raise HTTPException(404, "map set not found")
    row = s.exec(
        select(StairSurvey)
        .where(StairSurvey.map_set_id == group_id)
        .order_by(StairSurvey.id.desc())
        .limit(1)
    ).first()
    return _survey_out(row) if row is not None else None
