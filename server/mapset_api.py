"""API admin untuk MapSet, anggota, dan riwayat pose."""

from dataclasses import asdict
from datetime import UTC, datetime
from math import isfinite
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from sqlalchemy import delete, or_, update
from sqlalchemy.exc import IntegrityError
from sqlmodel import select

from server import (
    active_map,
    area_api,
    candidate_map,
    mapset,
    mapset_content,
    mapset_nav,
    mapset_registration,
    mapset_serving,
    nav_api,
    uploads,
)
from server.buildings_api import _admin_json
from server.db import (
    Area,
    AreaNav,
    Building,
    MapJob,
    MapSet,
    MapSetEntry,
    MapSetFloor,
    MapSetPose,
    MapSetRegistration,
    MapVersion,
    NavBake,
    NavLink,
    NavObject,
    PublishedGraph,
    active_version,
    iso_utc,
    lock_area,
    publish,
)
from server.mapset_math import IDENTITY, Pose4

router = APIRouter()
WRITE = [Depends(_admin_json)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class MapSetIn(BaseModel):
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,39}$")
    name: Name
    origin_area_id: str
    origin_label: Name


class EntryIn(BaseModel):
    area_id: str
    label: Name
    floor_id: str | None = None


class RegisterIn(BaseModel):
    map_version_id: int | None = None


class LabelIn(BaseModel):
    label: Name


class RevisionIn(BaseModel):
    revision: int = Field(ge=0)


class OriginVersionIn(RevisionIn):
    map_version_id: int


class PoseIn(RevisionIn):
    tx: float
    ty: float
    tz: float
    yaw_deg: float


def _get(s, model, row_id, name):
    row = s.get(model, row_id)
    if row is None:
        raise HTTPException(404, f"{name} not found")
    return row


def _is_origin(s, entry):
    return entry.area_id == _get(s, MapSet, entry.map_set_id, "map set").origin_area_id


def _require_non_origin(s, entry):
    if _is_origin(s, entry):
        raise HTTPException(409, "origin is locked")


def _commit(s):
    try:
        s.commit()
    except IntegrityError as exc:
        s.rollback()
        raise HTTPException(409, "another map set edit conflicts with this change") from exc


def _current(s, area_id):
    value = mapset.current_version_and_hash(s, area_id)
    if value is None:
        raise HTTPException(409, "area has no published aligned version")
    return value


def _eligible(s, building_id, area_id):
    area = _get(s, Area, area_id, "area")
    if area.building_id != building_id:
        raise HTTPException(409, "area belongs to another building")
    lock_area(s, area_id)
    if mapset.member_entry(s, area_id) is not None:
        raise HTTPException(409, "area already belongs to a map set")
    return _current(s, area_id)


def _pose_out(row):
    if row is None:
        return None
    return {
        **row.model_dump(
            include={
                "id",
                "tx",
                "ty",
                "tz",
                "yaw_deg",
                "source",
                "status",
                "map_version_id",
                "stats",
                "created_by",
            }
        ),
        "created_at": iso_utc(row.created_at),
        "applied_at": iso_utc(row.applied_at) if row.applied_at is not None else None,
    }


def _latest_proposed(s, entry_id):
    return s.exec(
        select(MapSetPose)
        .where(MapSetPose.entry_id == entry_id, MapSetPose.status == "proposed")
        .order_by(MapSetPose.id.desc())
        .limit(1)
    ).first()


def _latest_registration(s, entry_id):
    return s.exec(
        select(MapSetRegistration)
        .where(MapSetRegistration.entry_id == entry_id)
        .order_by(MapSetRegistration.id.desc())
        .limit(1)
    ).first()


def _entry_out(s, entry):
    version = active_version(s, entry.area_id)
    registration = _latest_registration(s, entry.id)
    return {
        "id": entry.id,
        "area_id": entry.area_id,
        "label": entry.label,
        "is_origin": _is_origin(s, entry),
        "revision": entry.revision,
        "published_version": {"id": version.id, "version": version.version} if version else None,
        "freshness": mapset.freshness(s, entry),
        "applied": _pose_out(mapset.applied_pose(s, entry.id)),
        "proposed": _pose_out(_latest_proposed(s, entry.id)),
        "registration": registration.model_dump(include={"id", "status", "progress", "error"})
        if registration
        else None,
    }


def _entries(s, group_id):
    return s.exec(
        select(MapSetEntry).where(MapSetEntry.map_set_id == group_id).order_by(MapSetEntry.id)
    ).all()


def _detail(s, group):
    managed = mapset_content.is_managed(s, group.id)
    return {
        **({"managed": True} if managed else {}),
        "id": group.id,
        "slug": group.slug,
        "name": group.name,
        "building_id": group.building_id,
        "origin_area_id": group.origin_area_id,
        "entries": [
            dict(_entry_out(s, entry), floor_id=entry.floor_id) if managed else _entry_out(s, entry)
            for entry in _entries(s, group.id)
        ],
    }


def _install(s, entry, pose, *, source, version, digest, stats, user, revision, switch=False):
    try:
        if switch:
            publish(s, version.id, by=user, commit=False)
        mapset.install_pose(
            s,
            entry,
            pose,
            source=source,
            map_version_id=version.id,
            align_hash=digest,
            stats=stats,
            user=user,
            base_revision=revision,
        )
        _commit(s)
    except (ValueError, IntegrityError) as exc:
        s.rollback()
        message = "origin is locked" if str(exc) == "origin" else "stale revision"
        raise HTTPException(409, message) from exc
    return _entry_out(s, entry)


@router.get("/api/buildings/{building_id}/map-sets")
def list_map_sets(building_id: int, user: uploads.User, s: uploads.DB) -> list[dict]:
    _get(s, Building, building_id, "building")
    groups = s.exec(select(MapSet).where(MapSet.building_id == building_id).order_by(MapSet.id))
    return [
        {
            **group.model_dump(include={"id", "slug", "name", "origin_area_id"}),
            "entry_count": len(_entries(s, group.id)),
        }
        for group in groups
    ]


@router.post("/api/buildings/{building_id}/map-sets", status_code=201, dependencies=WRITE)
def create_map_set(
    building_id: int,
    body: MapSetIn,
    user: uploads.User,
    s: uploads.DB,
) -> dict:
    _get(s, Building, building_id, "building")
    version, digest = _eligible(s, building_id, body.origin_area_id)
    group = MapSet(
        building_id=building_id,
        slug=body.slug,
        name=body.name,
        origin_area_id=body.origin_area_id,
        created_by=user,
    )
    try:
        s.add(group)
        s.flush()
        origin = MapSetEntry(
            map_set_id=group.id, area_id=body.origin_area_id, label=body.origin_label
        )
        s.add(origin)
        s.flush()
        mapset.install_pose(
            s,
            origin,
            IDENTITY,
            source="origin",
            map_version_id=version.id,
            align_hash=digest,
            stats={},
            user=user,
            base_revision=0,
        )
        _commit(s)
    except IntegrityError as exc:
        s.rollback()
        raise HTTPException(409, "slug or membership already exists") from exc
    return _detail(s, group)


@router.get("/api/map-sets/{group_id}/nav")
def get_map_set_nav(group_id: int, user: uploads.User, s: uploads.DB) -> dict:
    plan = mapset_serving.plan_group(s, _get(s, MapSet, group_id, "map set"))
    revision = mapset_serving.plans_revision(plan.slug, plan.members)
    payload = mapset_nav.nav_payload(s, plan.slug, revision, plan.members, group_id=group_id)
    return {**payload, "skipped": [asdict(item) for item in plan.skipped]}


@router.get("/api/map-sets/{group_id}")
def get_map_set(group_id: int, user: uploads.User, s: uploads.DB) -> dict:
    return _detail(s, _get(s, MapSet, group_id, "map set"))


@router.get("/api/areas/{area_id}/map-set")
def get_area_map_set(area_id: str, user: uploads.User, s: uploads.DB) -> dict | None:
    _get(s, Area, area_id, "area")
    entry = mapset.member_entry(s, area_id)
    if entry is None:
        return None
    group = _get(s, MapSet, entry.map_set_id, "map set")
    return {
        "id": group.id,
        "slug": group.slug,
        "name": group.name,
        "entry_id": entry.id,
        "is_origin": area_id == group.origin_area_id,
        **(
            {"managed": True, "floor_id": entry.floor_id}
            if mapset_content.is_managed(s, group.id)
            else {}
        ),
    }


def _remove_entries(s, ids):
    # Registrasi bisa menunjuk pose hasil, jadi hapus registrasi lebih dulu.
    for model in (MapSetRegistration, MapSetPose):
        s.execute(delete(model).where(model.entry_id.in_(ids)))
    s.execute(delete(MapSetEntry).where(MapSetEntry.id.in_(ids)))


@router.delete("/api/map-sets/{group_id}", status_code=204, dependencies=WRITE)
def delete_map_set(group_id: int, s: uploads.DB) -> None:
    group = _get(s, MapSet, group_id, "map set")
    mapset_content.clear_content(s, group_id)
    s.execute(delete(NavLink).where(NavLink.map_set_id == group_id))
    _remove_entries(s, [entry.id for entry in _entries(s, group_id)])
    s.delete(group)
    _commit(s)


@router.post("/api/map-sets/{group_id}/entries", status_code=201, dependencies=WRITE)
def add_entry(group_id: int, body: EntryIn, user: uploads.User, s: uploads.DB) -> dict:
    group = _get(s, MapSet, group_id, "map set")
    version, _ = _eligible(s, group.building_id, body.area_id)
    if body.floor_id is not None:
        s.execute(
            update(MapSet)
            .where(MapSet.id == group_id)
            .values(content_revision=MapSet.content_revision + 1)
        )
        floor = s.get(MapSetFloor, body.floor_id)
        if floor is None or floor.map_set_id != group_id:
            raise HTTPException(404, "floor not found")
    entry = MapSetEntry(
        map_set_id=group_id, area_id=body.area_id, label=body.label, floor_id=body.floor_id
    )
    try:
        s.add(entry)
        s.flush()
        if entry.floor_id is None or mapset_registration.same_floor_entries(s, entry):
            _queue(s, entry, version.id, user)
    except IntegrityError as exc:
        s.rollback()
        raise HTTPException(409, "area already belongs to a map set") from exc
    _commit(s)
    return _entry_out(s, entry)


def _queue(s, entry, version_id, user):
    try:
        return mapset_registration.queue_registration(s, entry, version_id, user)
    except ValueError as exc:
        s.rollback()
        raise HTTPException(409, "registration is already active") from exc


def _testable(s, entry, version_id, *, require_files=True):
    version = _get(s, MapVersion, version_id, "version")
    if version.area_id != entry.area_id or version.status not in candidate_map.TESTABLE:
        raise HTTPException(409, "version cannot be tested for this area")
    if require_files:
        try:
            candidate_map.testable_version(s, version_id)
        except candidate_map.CandidateUnavailable as exc:
            raise HTTPException(exc.status, str(exc)) from exc
    digest = mapset.version_hash(s, version)
    if digest is None:
        raise HTTPException(409, "version has no alignment")
    return version, digest


@router.post("/api/map-set-entries/{entry_id}/origin-version", dependencies=WRITE)
def switch_origin_version(
    entry_id: int, body: OriginVersionIn, request: Request, user: uploads.User, s: uploads.DB
) -> dict:
    entry = _get(s, MapSetEntry, entry_id, "entry")
    if not _is_origin(s, entry):
        raise HTTPException(
            409, "only the origin switches versions here; register other members instead"
        )
    lock_area(s, entry.area_id)
    s.refresh(entry)
    version = _get(s, MapVersion, body.map_version_id, "version")
    switch = version.status != "published"
    if switch and version.area_id == entry.area_id:
        s.exec(
            select(MapJob.id).where(MapJob.map_version_id == version.id).with_for_update()
        ).first()
    version, digest = _testable(s, entry, version.id, require_files=switch)
    if entry.revision != body.revision:
        raise HTTPException(409, "stale revision")
    old = mapset.applied_pose(s, entry.id)
    if not switch and old and old.map_version_id == version.id and old.align_hash == digest:
        raise HTTPException(409, "origin already uses this version and alignment")
    stats = {
        "previous_version_id": old.map_version_id if old else None,
        "previous_align_hash": old.align_hash if old else None,
    }
    if switch and entry.area_id == active_map.serving_area():
        state = request.app.state
        if state.reloading:
            raise HTTPException(409, "a map is still loading; try again shortly")

        def install(session, published):
            s_entry = _get(session, MapSetEntry, entry_id, "entry")
            session.exec(
                select(MapJob.id).where(MapJob.map_version_id == published.id).with_for_update()
            ).first()
            candidate_map.testable_version(session, published.id)
            if mapset.version_hash(session, published) != digest:
                raise ValueError("alignment")
            mapset.install_pose(
                session,
                s_entry,
                IDENTITY,
                source="origin",
                map_version_id=published.id,
                align_hash=digest,
                stats=stats,
                user=user,
                base_revision=body.revision,
            )

        entry_out = _entry_out(s, entry)
        engine, version_id = s.get_bind(), version.id
        s.commit()
        # Cegah dua request origin memulai reload bersamaan sesudah transaksi berakhir.
        with state.lock:
            if state.reloading:
                raise HTTPException(409, "a map is still loading; try again shortly")
            active_map.reload_in_background(state, engine, version_id, user, install=install)
        reload = "started"
    else:
        entry_out = _install(
            s,
            entry,
            IDENTITY,
            source="origin",
            version=version,
            digest=digest,
            stats=stats,
            user=user,
            revision=body.revision,
            switch=switch,
        )
        reload = "not_needed"
    return {
        "entry": entry_out,
        "reload": reload,
        "warning": (
            "other members keep their poses; they stay correct only if the new version is "
            "aligned to the same building frame"
        ),
    }


def _registration_out(row):
    return {
        **row.model_dump(),
        "created_at": iso_utc(row.created_at),
        "started_at": iso_utc(row.started_at) if row.started_at else None,
        "finished_at": iso_utc(row.finished_at) if row.finished_at else None,
    }


@router.post("/api/map-set-entries/{entry_id}/register", status_code=202, dependencies=WRITE)
def register_entry(entry_id: int, body: RegisterIn, user: uploads.User, s: uploads.DB) -> dict:
    entry = _get(s, MapSetEntry, entry_id, "entry")
    _require_non_origin(s, entry)
    if entry.floor_id is not None and not mapset_registration.same_floor_entries(s, entry):
        raise HTTPException(409, "no_same_floor_target")
    if body.map_version_id is None:
        version, _ = _current(s, entry.area_id)
    else:
        version, _ = _testable(s, entry, body.map_version_id)
    job = _queue(s, entry, version.id, user)
    _commit(s)
    s.refresh(job)
    return _registration_out(job)


@router.get("/api/map-set-entries/{entry_id}/assets")
def get_entry_assets(entry_id: int, user: uploads.User, s: uploads.DB) -> dict:
    """Aset editor di G dari versi terbit anggota dan navigasi area."""
    entry = _get(s, MapSetEntry, entry_id, "entry")
    area_id = entry.area_id
    version = active_version(s, area_id)
    mesh = area_api.version_mesh(version)
    sha = area_api.mesh_sha(mesh) if mesh is not None else None
    nav = s.get(AreaNav, area_id)
    bake = s.get(NavBake, area_id)
    published = s.get(PublishedGraph, area_id)
    floor_z = nav.floor_z_override if nav else None
    if floor_z is None and sha is not None and bake and bake.mesh_sha256 == sha:
        floor_z = bake.floor_z
    objects = s.exec(select(NavObject).where(NavObject.area_id == area_id).order_by(NavObject.id))
    return {
        "map_version_id": version.id if version else None,
        "mesh": {"available": mesh is not None, "sha256": sha},
        "floor_z": floor_z,
        "rooms": area_api._rooms(s, area_id),
        "objects": [nav_api._obj_dict(obj) for obj in objects],
        "walkable": published.walkable if published else None,
    }


@router.get("/api/map-set-entries/{entry_id}/mesh.glb")
def get_entry_mesh(
    entry_id: int,
    version_id: int,
    request: Request,
    user: uploads.User,
    s: uploads.DB,
    sha: str | None = None,
):
    entry = _get(s, MapSetEntry, entry_id, "entry")
    version = active_version(s, entry.area_id)
    mesh = area_api.version_mesh(version) if version and version.id == version_id else None
    if mesh is None:
        raise HTTPException(404, "mesh not available")
    if sha is not None and area_api.mesh_sha(mesh) != sha:
        raise HTTPException(409, "mesh changed")
    return nav_api.mesh_response(mesh, request, sha)


@router.get("/api/map-set-entries/{entry_id}/registration")
def get_registration(entry_id: int, user: uploads.User, s: uploads.DB) -> dict | None:
    _get(s, MapSetEntry, entry_id, "entry")
    job = _latest_registration(s, entry_id)
    return _registration_out(job) if job else None


@router.patch("/api/map-set-entries/{entry_id}", dependencies=WRITE)
def rename_entry(entry_id: int, body: LabelIn, s: uploads.DB) -> dict:
    entry = _get(s, MapSetEntry, entry_id, "entry")
    entry.label = body.label
    s.add(entry)
    _commit(s)
    return _entry_out(s, entry)


@router.delete("/api/map-set-entries/{entry_id}", status_code=204, dependencies=WRITE)
def delete_entry(entry_id: int, s: uploads.DB) -> None:
    entry = _get(s, MapSetEntry, entry_id, "entry")
    _require_non_origin(s, entry)
    s.execute(
        delete(NavLink).where(
            NavLink.map_set_id == entry.map_set_id,
            or_(NavLink.a_area_id == entry.area_id, NavLink.b_area_id == entry.area_id),
        )
    )
    _remove_entries(s, [entry_id])
    _commit(s)


@router.put("/api/map-set-entries/{entry_id}/pose", dependencies=WRITE)
def save_pose(entry_id: int, body: PoseIn, user: uploads.User, s: uploads.DB) -> dict:
    entry = _get(s, MapSetEntry, entry_id, "entry")
    _require_non_origin(s, entry)
    values = (body.tx, body.ty, body.tz, body.yaw_deg)
    if not all(map(isfinite, values)):
        raise HTTPException(422, "pose must be finite")
    version, digest = _current(s, entry.area_id)
    group = _get(s, MapSet, entry.map_set_id, "map set")
    origin = mapset.member_entry(s, group.origin_area_id)
    reference = mapset.applied_pose(s, origin.id) if origin is not None else None
    return _install(
        s,
        entry,
        Pose4(*values),
        source="manual",
        version=version,
        digest=digest,
        stats={
            "reference_entry_id": origin.id if origin is not None else None,
            "reference_pose_id": reference.id if reference is not None else None,
        },
        user=user,
        revision=body.revision,
    )


@router.get("/api/map-set-entries/{entry_id}/poses")
def list_poses(entry_id: int, user: uploads.User, s: uploads.DB) -> list[dict]:
    _get(s, MapSetEntry, entry_id, "entry")
    poses = s.exec(
        select(MapSetPose).where(MapSetPose.entry_id == entry_id).order_by(MapSetPose.id.desc())
    )
    return [_pose_out(pose) for pose in poses]


@router.post("/api/map-set-poses/{pose_id}/apply", dependencies=WRITE)
def apply_pose(pose_id: int, body: RevisionIn, user: uploads.User, s: uploads.DB) -> dict:
    target = _get(s, MapSetPose, pose_id, "pose")
    entry = _get(s, MapSetEntry, target.entry_id, "entry")
    _require_non_origin(s, entry)
    lock_area(s, entry.area_id)
    s.refresh(entry)
    s.refresh(target)
    reference_id = target.stats.get("reference_entry_id")
    if entry.floor_id is not None and reference_id is not None:
        reference = s.get(MapSetEntry, reference_id)
        if reference and reference.floor_id is not None and reference.floor_id != entry.floor_id:
            raise HTTPException(409, "proposal is from another floor")
    latest = _latest_proposed(s, entry.id)
    if latest is None or latest.id != pose_id:
        raise HTTPException(409, "pose is not the latest proposal")
    current = active_version(s, entry.area_id)
    switch = current is None or current.id != target.map_version_id
    if switch and entry.area_id == active_map.serving_area():
        raise HTTPException(409, "this area is being served; switch its version in map set mode")
    if switch:
        s.exec(
            select(MapJob.id)
            .where(MapJob.map_version_id == target.map_version_id)
            .with_for_update()
        ).first()
    version, digest = _testable(s, entry, target.map_version_id, require_files=switch)
    if target.align_hash != digest:
        raise HTTPException(409, "pose alignment has changed")
    return _install(
        s,
        entry,
        Pose4(target.tx, target.ty, target.tz, target.yaw_deg),
        source=target.source,
        version=version,
        digest=digest,
        stats=target.stats,
        user=user,
        revision=body.revision,
        switch=switch,
    )


@router.post("/api/map-set-poses/{pose_id}/revert", dependencies=WRITE)
def revert_pose(pose_id: int, body: RevisionIn, user: uploads.User, s: uploads.DB) -> dict:
    target = _get(s, MapSetPose, pose_id, "pose")
    entry = _get(s, MapSetEntry, target.entry_id, "entry")
    _require_non_origin(s, entry)
    version, digest = _current(s, entry.area_id)
    if (
        target.status != "superseded"
        or target.applied_at is None
        or target.map_version_id != version.id
        or target.align_hash != digest
    ):
        raise HTTPException(409, "pose is not historical for the published aligned version")
    return _install(
        s,
        entry,
        Pose4(target.tx, target.ty, target.tz, target.yaw_deg),
        source="revert",
        version=version,
        digest=digest,
        stats=target.stats,
        user=user,
        revision=body.revision,
    )


class LinkEndpoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    area_id: str
    x: float
    y: float
    z: float


class LinkIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    kind: Literal["stairs", "elevator"]
    a: LinkEndpoint
    b: LinkEndpoint
    bidirectional: bool = True
    cost_factor: float = 1.0


def _link_out(row):
    return {
        "id": row.id,
        "name": row.name,
        "kind": row.kind,
        "a": {"area_id": row.a_area_id, "x": row.ax, "y": row.ay, "z": row.az},
        "b": {"area_id": row.b_area_id, "x": row.bx, "y": row.by, "z": row.bz},
        "bidirectional": row.bidirectional,
        "cost_factor": row.cost_factor,
    }


def _link_fields(s, group_id, body):
    if body.a.area_id == body.b.area_id:
        raise HTTPException(422, "link endpoints must be in different areas")
    if not isfinite(body.cost_factor) or body.cost_factor <= 0:
        raise HTTPException(422, "link cost factor must be finite and positive")
    fields = body.model_dump(exclude={"a", "b"})
    for prefix, endpoint in (("a", body.a), ("b", body.b)):
        if not all(map(isfinite, (endpoint.x, endpoint.y, endpoint.z))):
            raise HTTPException(422, "link coordinates must be finite")
        entry = mapset.member_entry(s, endpoint.area_id)
        if entry is None or entry.map_set_id != group_id:
            raise HTTPException(409, "link endpoints must belong to the map set")
        fields[f"{prefix}_area_id"] = endpoint.area_id
        for axis in "xyz":
            fields[f"{prefix}{axis}"] = getattr(endpoint, axis)
    return fields


@router.get("/api/map-sets/{group_id}/links")
def list_links(group_id: int, user: uploads.User, s: uploads.DB) -> list[dict]:
    _get(s, MapSet, group_id, "map set")
    links = s.exec(select(NavLink).where(NavLink.map_set_id == group_id).order_by(NavLink.id))
    return [_link_out(link) for link in links]


@router.post("/api/map-sets/{group_id}/links", status_code=201, dependencies=WRITE)
def create_link(group_id: int, body: LinkIn, user: uploads.User, s: uploads.DB) -> dict:
    _get(s, MapSet, group_id, "map set")
    row = NavLink(map_set_id=group_id, created_by=user, **_link_fields(s, group_id, body))
    s.add(row)
    _commit(s)
    return _link_out(row)


@router.patch("/api/map-set-links/{link_id}", dependencies=WRITE)
def update_link(link_id: int, body: dict, s: uploads.DB) -> dict:
    row = _get(s, NavLink, link_id, "link")
    data = _link_out(row)
    data.pop("id")
    for key, value in body.items():
        data[key] = (
            {**data[key], **value} if key in ("a", "b") and isinstance(value, dict) else value
        )
    try:
        values = LinkIn.model_validate(data)
    except ValidationError as exc:
        raise HTTPException(422, "invalid link fields") from exc
    row.sqlmodel_update(
        _link_fields(s, row.map_set_id, values), update={"updated_at": datetime.now(UTC)}
    )
    _commit(s)
    return _link_out(row)


@router.delete("/api/map-set-links/{link_id}", status_code=204, dependencies=WRITE)
def delete_link(link_id: int, s: uploads.DB) -> None:
    s.delete(_get(s, NavLink, link_id, "link"))
    _commit(s)
