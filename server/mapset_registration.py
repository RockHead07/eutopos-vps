"""Pekerjaan latar registrasi area terhadap anggota MapSet yang siap."""

import logging
import math
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pycolmap
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from server import active_map, alignment, mapset, mesh_jobs, navgraph
from server.db import MapSetEntry, MapSetPose, MapSetRegistration, MapVersion, active_version
from server.gpu_lock import gpu_lock
from server.map_frames import MapFrame, frame_params_from_env, read_map_frames
from server.mapset_math import FramePair, Pose4, Registration, heading_deg, register_pairs

ACTIVE = ("queued", "running")
log = logging.getLogger("eutopos")


def queue_registration(
    s: Session, entry: MapSetEntry, map_version_id: int, user: str
) -> MapSetRegistration:
    if (
        s.exec(
            select(MapSetRegistration.id).where(
                MapSetRegistration.entry_id == entry.id, MapSetRegistration.status.in_(ACTIVE)
            )
        ).first()
        is not None
    ):
        raise ValueError("active")
    row = MapSetRegistration(entry_id=entry.id, map_version_id=map_version_id, created_by=user)
    s.add(row)
    try:
        s.flush()
    except IntegrityError as exc:
        raise ValueError("active") from exc
    return row


def recover_interrupted(engine) -> int:
    with Session(engine) as s:
        rows = s.execute(
            update(MapSetRegistration)
            .where(MapSetRegistration.status == "running")
            .values(status="failed", error="interrupted", finished_at=datetime.now(UTC))
        )
        s.commit()
        return rows.rowcount


@dataclass(frozen=True)
class Target:
    area_id: str
    path: Path
    version_id: int
    entry_id: int
    pose_id: int
    pose: Pose4


def same_floor_entries(s: Session, entry: MapSetEntry) -> list[MapSetEntry]:
    """Tanpa lantai, semua anggota lain tetap boleh menjadi acuan."""
    query = select(MapSetEntry).where(
        MapSetEntry.map_set_id == entry.map_set_id, MapSetEntry.id != entry.id
    )
    if entry.floor_id is not None:
        query = query.where(MapSetEntry.floor_id == entry.floor_id)
    return list(s.exec(query.order_by(MapSetEntry.id)).all())


def _targets(s: Session, entries: Sequence[MapSetEntry]) -> list[Target]:
    targets = []
    for entry in entries:
        pose = mapset.applied_pose(s, entry.id)
        version = active_version(s, entry.area_id)
        if pose is None or version is None or pose.map_version_id != version.id:
            continue
        digest = mapset.version_hash(s, version)
        if digest is None and not Path(version.path).is_dir():
            raise FileNotFoundError(version.path)
        if digest == pose.align_hash and not mapset.reference_changed(s, pose):
            targets.append(
                Target(
                    entry.area_id,
                    Path(version.path),
                    version.id,
                    entry.id,
                    pose.id,
                    Pose4(pose.tx, pose.ty, pose.tz, pose.yaw_deg),
                )
            )
    return targets


def _record_progress(engine, registration_id: int, progress: float) -> None:
    with Session(engine) as s:
        s.execute(
            update(MapSetRegistration)
            .where(MapSetRegistration.id == registration_id, MapSetRegistration.status == "running")
            .values(progress=progress)
        )
        s.commit()


def _localize_pair(loc, frame: MapFrame) -> FramePair | None:
    result = loc.localize_features(frame)
    if not result.ok or result.ambiguous or result.cam_from_world is None:
        return None
    pose = loc.to_building(result.cam_from_world)
    if pose is None:
        return None
    center, quat = pose
    rotation = pycolmap.Rotation3d(quat).matrix()
    heading = heading_deg(rotation)
    if heading is None:
        return None
    relative = rotation @ frame.rotation_g.T
    tilt = math.degrees(math.acos(float(np.clip(relative[2, 2], -1, 1))))
    return FramePair(
        frame.name, frame.center_g, frame.heading_deg, np.asarray(center), heading, tilt
    )


def _match_target(engine, rid, target, frames, count, total, index, loader):
    loc = loader(target.path, align_source=alignment.DbAlign(engine, target.version_id).get)
    scores = loc.global_scores(np.stack([frame.global_desc for frame in frames]))
    order = np.argsort(-scores, kind="stable")[:count]
    pairs = []
    for completed, i in enumerate(order, start=1):
        if pair := _localize_pair(loc, frames[i]):
            pairs.append(pair)
        _record_progress(engine, rid, (index * count + completed) / total)
    # Localizer hanya dimiliki panggilan ini dan dilepas sebelum anggota berikutnya.
    return pairs, register_pairs(pairs)


def _quality(target: Target | None, pairs: list[FramePair], result: Registration) -> dict:
    return {
        "target_area_id": target.area_id if target else None,
        "pairs": len(pairs),
        "inliers": len(result.inlier_names),
        "median_residual_m": result.median_residual_m,
        "spread_m": result.spread_m,
        "tilt_deg_median": result.tilt_deg_median,
        "reasons": result.reasons,
        "warnings": result.warnings,
    }


def _report(attempts) -> tuple[Pose4 | None, dict]:
    fallback = (None, [], register_pairs([]))
    target, pairs, result = max(
        attempts,
        key=lambda attempt: (attempt[2].passed, len(attempt[2].inlier_names)),
        default=fallback,
    )
    hits = set(result.inlier_names)
    summary = _quality(target, pairs, result)
    if target is not None:
        summary.update(reference_entry_id=target.entry_id, reference_pose_id=target.pose_id)
    summary["per_target"] = [_quality(*attempt) for attempt in attempts]
    summary["frames"] = [
        {
            "name": pair.name,
            "position_m": target.pose.apply(pair.center_a).tolist(),
            "residual_m": result.residuals_m.get(pair.name),
            "inlier": pair.name in hits,
        }
        for pair in pairs[:200]
    ]
    pose = target.pose.compose(result.pose) if result.passed else None
    return pose, summary


def _finish(engine, rid, *, error=None, summary=None, pose=None, digest=None):
    with Session(engine) as s:
        row = s.get(MapSetRegistration, rid)
        if row is None or row.status != "running":
            return
        row.finished_at = datetime.now(UTC)
        row.status = "failed" if error is not None else "done"
        row.error = error
        row.summary = summary or {}
        if pose is not None:
            proposed = MapSetPose(
                entry_id=row.entry_id,
                tx=pose.tx,
                ty=pose.ty,
                tz=pose.tz,
                yaw_deg=pose.yaw_deg,
                map_version_id=row.map_version_id,
                align_hash=digest,
                status="proposed",
                source="registration",
                stats=row.summary,
                created_by=row.created_by,
            )
            s.add(proposed)
            s.flush()
            row.result_pose_id = proposed.id
            row.progress = 1.0
        s.add(row)
        s.commit()


def run_registration(
    engine, registration_id: int, *, loader=active_map.load_localizer, k: int = 60
) -> None:
    targets = []
    skipped = []
    alone = False
    with Session(engine) as s:
        claimed = s.execute(
            update(MapSetRegistration)
            .where(MapSetRegistration.id == registration_id, MapSetRegistration.status == "queued")
            .values(status="running", started_at=datetime.now(UTC))
        )
        s.commit()
        if claimed.rowcount != 1:
            return
        row = s.get(MapSetRegistration, registration_id)
        if row is None:
            return
        version = s.get(MapVersion, row.map_version_id)
        entry = s.get(MapSetEntry, row.entry_id)
        if entry is None or version is None:
            map_dir, align = None, None
        else:
            entries = same_floor_entries(s, entry)
            alone = entry.floor_id is not None and not entries
            map_dir = Path(version.path)
            align = None if alone else alignment.version_alignment(s, version, navgraph.maps_root())
            if align is not None:
                try:
                    targets = _targets(s, entries)
                except FileNotFoundError:
                    targets = None
                else:
                    if not targets:
                        skipped = [
                            {"area_id": other.area_id, "freshness": mapset.freshness(s, other)}
                            for other in entries
                        ]
    if alone:
        _finish(engine, registration_id, error="no_same_floor_target")
        return
    if map_dir is None or targets is None or (align is None and not map_dir.is_dir()):
        _finish(engine, registration_id, error="map_unavailable")
        return
    if align is None:
        _finish(engine, registration_id, error="no_alignment")
        return
    if not targets:
        _finish(engine, registration_id, error="no_ready_target", summary={"skipped": skipped})
        return

    attempts = []
    try:
        # ponytail: fitur seluruh area masuk RAM. Baca bertahap dari HDF5 bila area besar.
        frames = [
            frame
            for frame in read_map_frames(map_dir, align, **frame_params_from_env())
            if frame.heading_deg is not None
        ]
        count = min(k, len(frames))
        if count > 0:
            with gpu_lock(engine):
                for index, target in enumerate(targets):
                    pairs, metrics = _match_target(
                        engine,
                        registration_id,
                        target,
                        frames,
                        count,
                        count * len(targets),
                        index,
                        loader,
                    )
                    attempts.append((target, pairs, metrics))
    except FileNotFoundError:
        _finish(engine, registration_id, error="map_unavailable")
        return

    pose, summary = _report(attempts)
    error = summary["reasons"][0] if pose is None else None
    _finish(
        engine,
        registration_id,
        error=error,
        summary=summary,
        pose=pose,
        digest=mesh_jobs.align_hash(align),
    )


def registration_loop(
    engine, stop: threading.Event, interval: float = 5.0, *, run=run_registration
) -> None:
    while not stop.is_set():
        try:
            with Session(engine) as s:
                rid = s.exec(
                    select(MapSetRegistration.id)
                    .where(MapSetRegistration.status == "queued")
                    .order_by(MapSetRegistration.created_at, MapSetRegistration.id)
                    .limit(1)
                ).first()
            if rid is None:
                stop.wait(interval)
                continue
            try:
                run(engine, rid)
            except Exception as exc:
                log.exception("registrasi MapSet gagal")
                # Jaga giliran berikutnya bahkan jika exception terjadi sebelum klaim.
                with Session(engine) as s:
                    s.execute(
                        update(MapSetRegistration)
                        .where(MapSetRegistration.id == rid, MapSetRegistration.status.in_(ACTIVE))
                        .values(
                            status="failed",
                            error="error",
                            summary={"message": str(exc)},
                            finished_at=datetime.now(UTC),
                        )
                    )
                    s.commit()
        except Exception:
            log.exception("antrean registrasi MapSet tidak dapat dibaca atau diperbarui")
            stop.wait(interval)
