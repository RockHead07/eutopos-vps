"""Aturan domain MapSet dan riwayat pose."""

from datetime import UTC, datetime

from sqlalchemy import update
from sqlmodel import Session, select

from server import alignment, mesh_jobs, navgraph
from server.db import MapSet, MapSetEntry, MapSetPose, MapVersion, active_version
from server.mapset_math import IDENTITY, Pose4


def member_entry(s: Session, area_id: str) -> MapSetEntry | None:
    return s.exec(select(MapSetEntry).where(MapSetEntry.area_id == area_id)).first()


def applied_pose(s: Session, entry_id: int) -> MapSetPose | None:
    return s.exec(
        select(MapSetPose).where(MapSetPose.entry_id == entry_id, MapSetPose.status == "applied")
    ).first()


def version_hash(s: Session, version: MapVersion) -> str | None:
    align = alignment.version_alignment(s, version, navgraph.maps_root())
    return mesh_jobs.align_hash(align) if align is not None else None


def current_version_and_hash(s: Session, area_id: str) -> tuple[MapVersion, str] | None:
    version = active_version(s, area_id)
    if version is not None and (digest := version_hash(s, version)) is not None:
        return version, digest
    return None


def freshness(s: Session, entry: MapSetEntry) -> str:
    version = active_version(s, entry.area_id)
    if version is None:
        return "no_published_version"
    pose = applied_pose(s, entry.id)
    if pose is not None and pose.map_version_id != version.id:
        return "version_changed"
    digest = version_hash(s, version)
    if digest is None:
        return "no_alignment"
    if pose is None:
        return "no_pose"
    return "ok" if pose.align_hash == digest else "alignment_changed"


def install_pose(
    s: Session,
    entry: MapSetEntry,
    pose: Pose4,
    *,
    source: str,
    map_version_id: int,
    align_hash: str,
    stats: dict,
    user: str,
    base_revision: int,
) -> MapSetPose:
    group = s.get(MapSet, entry.map_set_id)
    if entry.area_id == group.origin_area_id and (
        source != "origin" or pose != IDENTITY or applied_pose(s, entry.id) is not None
    ):
        raise ValueError("origin")
    # Pembaruan bersyarat mengunci revisi juga ketika permintaan datang bersamaan.
    result = s.execute(
        update(MapSetEntry)
        .where(MapSetEntry.id == entry.id, MapSetEntry.revision == base_revision)
        .values(revision=base_revision + 1)
    )
    if result.rowcount != 1:
        raise ValueError("revision")
    s.execute(
        update(MapSetPose)
        .where(MapSetPose.entry_id == entry.id, MapSetPose.status.in_(("applied", "proposed")))
        .values(status="superseded")
    )
    row = MapSetPose(
        entry_id=entry.id,
        tx=pose.tx,
        ty=pose.ty,
        tz=pose.tz,
        yaw_deg=pose.yaw_deg,
        map_version_id=map_version_id,
        align_hash=align_hash,
        stats=stats,
        source=source,
        status="applied",
        created_by=user,
        applied_at=datetime.now(UTC),
    )
    s.add(row)
    s.flush()
    return row
