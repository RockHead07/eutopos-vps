"""Cuplikan anggota MapSet yang dilayani bersama pose dan penyelarasannya."""

import hashlib
import json
import logging
import math
import os
import threading
import time
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pycolmap
from sqlmodel import Session, select

from server import active_map, alignment, mapset, mesh_jobs, navgraph
from server.db import MapSet, MapSetEntry, active_version
from server.localizer import Localizer
from server.mapset_math import Pose4

log = logging.getLogger("eutopos")
MAX_MEMBERS = 8
REFRESH_S = 10.0
RETRY_FAILED_S = 300.0


def serving_map_set() -> str | None:
    return os.getenv("EUTOPOS_MAPSET", "").strip() or None


@dataclass(frozen=True)
class MemberPlan:
    entry_id: int
    area_id: str
    label: str
    version_id: int
    map_version: int
    path: Path
    align: dict
    align_hash: str
    pose_id: int
    pose: Pose4


@dataclass(frozen=True)
class Skipped:
    area_id: str
    label: str
    reason: str


@dataclass(frozen=True)
class SetPlan:
    slug: str
    name: str
    origin_area_id: str
    members: tuple[MemberPlan, ...]
    skipped: tuple[Skipped, ...]


class MapSetUnavailable(Exception):
    pass


def _plan_member(s: Session, entry: MapSetEntry) -> MemberPlan | Skipped:
    def skip(reason):
        return Skipped(entry.area_id, entry.label, reason)

    version = active_version(s, entry.area_id)
    if version is not None and not Path(version.path).is_dir():
        return skip("map_unavailable")
    reason = mapset.freshness(s, entry)
    if reason not in ("ok", "reference_changed"):
        return skip(reason)
    pose = mapset.applied_pose(s, entry.id)
    if pose is None:
        return skip("no_pose")
    if version is None or version.id != pose.map_version_id:
        return skip("version_changed")
    # Periksa juga berkas yang bisa berganti di luar transaksi database.
    align = alignment.version_alignment(s, version, navgraph.maps_root())
    if align is None:
        return skip("no_alignment")
    if mesh_jobs.align_hash(align) != pose.align_hash:
        return skip("alignment_changed")
    return MemberPlan(
        entry.id,
        entry.area_id,
        entry.label,
        version.id,
        version.version,
        Path(version.path),
        align,
        pose.align_hash,
        pose.id,
        Pose4(pose.tx, pose.ty, pose.tz, pose.yaw_deg),
    )


def plan_set(s: Session, slug: str) -> SetPlan:
    groups = s.exec(select(MapSet).where(MapSet.slug == slug).limit(2)).all()
    if not groups:
        raise MapSetUnavailable("map set not found")
    if len(groups) > 1:
        raise MapSetUnavailable("map set slug is not unique")
    return plan_group(s, groups[0])


def plan_group(s: Session, group: MapSet) -> SetPlan:
    entries = s.exec(
        select(MapSetEntry)
        .where(MapSetEntry.map_set_id == group.id)
        .order_by((MapSetEntry.area_id == group.origin_area_id).desc(), MapSetEntry.id)
    ).all()
    members, skipped = [], []
    for entry in entries:
        try:
            item = _plan_member(s, entry)
        except OSError:
            log.exception("Gagal membaca berkas anggota %s", entry.area_id)
            item = Skipped(entry.area_id, entry.label, "map_unavailable")
        if isinstance(item, Skipped):
            skipped.append(item)
        elif len(members) >= MAX_MEMBERS:
            skipped.append(Skipped(entry.area_id, entry.label, "member_limit"))
        else:
            members.append(item)
    return SetPlan(group.slug, group.name, group.origin_area_id, tuple(members), tuple(skipped))


@dataclass(frozen=True)
class Member:
    plan: MemberPlan
    localizer: Localizer

    def to_set(self, cam_from_world) -> tuple[list[float], list[float]]:
        pos, quat = self.localizer.to_building(cam_from_world)
        pose = self.plan.pose
        yaw = pycolmap.Rotation3d(np.array([0.0, 0.0, math.radians(pose.yaw_deg)]))
        rotation = yaw * pycolmap.Rotation3d(np.asarray(quat, dtype=float))
        return pose.apply(np.asarray(pos)).round(6).tolist(), rotation.quat.round(6).tolist()


@dataclass(frozen=True)
class ServedSet:
    plan: SetPlan
    members: tuple[Member, ...]
    skipped: tuple[Skipped, ...]
    revision: str


# Pembaca status tidak perlu menunggu inferensi. Penulis mengambil kunci ini terakhir.
_snapshot_lock = threading.Lock()


def snapshot(state) -> tuple[ServedSet | None, str | None]:
    with _snapshot_lock:
        return state.map_set, state.map_set_error


def plans_revision(slug: str, plans: Iterable[MemberPlan]) -> str:
    keys = [(p.area_id, p.version_id, p.pose_id, p.align_hash) for p in plans]
    return hashlib.sha256(json.dumps([slug, keys]).encode()).hexdigest()[:12]


def refresh(
    state, engine, slug: str, *, loader=active_map.load_localizer, clock=time.monotonic
) -> bool:
    """Satu penulis. Tutup transaksi sebelum memuat model dan mengambil kunci."""
    previous = state.map_set
    try:
        with engine.connect() as conn:
            # DbAlign membuka sesi sendiri pada bind yang sama.
            if conn.dialect.name == "postgresql":
                conn.execution_options(isolation_level="REPEATABLE READ")
            with Session(conn) as s:
                plan = plan_set(s, slug)
    except MapSetUnavailable as exc:
        with state.lock, _snapshot_lock:
            state.map_set = None
            state.map_set_error = str(exc)
        return previous is not None

    if previous and previous.plan == plan and clock() < state.map_set_retry_at:
        return False
    reuse = {m.plan.version_id: m.localizer for m in previous.members} if previous else {}
    members, skipped = [], list(plan.skipped)
    for item in plan.members:
        try:
            loc = reuse.get(item.version_id)
            if loc is None:
                loc = loader(item.path, models=state.models)
            members.append(Member(item, loc.with_align(item.align)))
        except Exception:
            log.exception("Gagal memuat anggota %s", item.area_id)
            skipped.append(Skipped(item.area_id, item.label, "load_failed"))
    result = ServedSet(
        plan, tuple(members), tuple(skipped), plans_revision(slug, (m.plan for m in members))
    )
    retry = clock() + RETRY_FAILED_S if len(members) < len(plan.members) else math.inf
    with state.lock, _snapshot_lock:
        state.map_set = result
        state.map_set_error = None
        state.map_set_retry_at = retry
    return True


def refresh_loop(
    state, engine, slug: str, stop: threading.Event, interval: float = REFRESH_S
) -> None:
    while not stop.is_set():
        try:
            refresh(state, engine, slug)
        except Exception:
            log.exception("Gagal menyegarkan MapSet")
        stop.wait(interval)
