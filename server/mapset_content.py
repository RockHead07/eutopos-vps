"""Isi navigasi dalam kerangka M. Draf terpisah dari publikasi pengunjung."""

import math
from dataclasses import asdict, dataclass
from uuid import UUID, uuid4

import numpy as np
from fastapi import HTTPException
from sqlalchemy import update
from sqlmodel import Session, select

from server import area_api, mapset_grid, mapset_serving, nav_api, walkable
from server.db import (
    AreaNav,
    MapSet,
    MapSetEntry,
    MapSetFloor,
    MapSetObject,
    MapSetPoi,
    MapSetPublication,
    MapVersion,
    NavBake,
    NavObject,
    PublishedGraph,
    Room,
    iso_utc,
)
from server.mapset_math import Pose4

CATEGORIES = frozenset(
    {
        "classroom",
        "lab",
        "office",
        "meeting",
        "toilet",
        "prayer",
        "canteen",
        "lift",
        "stairs",
        "entrance",
        "service",
        "other",
    }
)
KEEP_PUBLICATIONS = 20


def clean_id(value) -> str:
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError("expected canonical uuid")
    return value


def _number(value) -> float:
    try:
        if type(value) in (int, float) and math.isfinite(value):
            return float(value)
    except OverflowError:
        pass
    raise ValueError("expected finite number")


def _name(value) -> str:
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 80 or "\x00" in value:
        raise ValueError("name must be 1 to 80 characters")
    return value.strip()


def clean_floor(value: dict) -> dict:
    order = value.get("order_index")
    if type(order) is not int or not -(2**31) <= order < 2**31:
        raise ValueError("invalid order_index")
    z = value.get("floor_z")
    return dict(
        name=_name(value.get("name")), order_index=order, floor_z=None if z is None else _number(z)
    )


def clean_poi(value: dict) -> dict:
    category = value.get("category", "other")
    if not isinstance(category, str) or category not in CATEGORIES:
        raise ValueError("invalid category")
    raw = value.get("aliases", [])
    if not isinstance(raw, list) or len(raw) > 10:
        raise ValueError("expected up to 10 aliases")
    aliases = {}
    for item in raw:
        if isinstance(item, str) and not item.strip():
            continue
        alias = _name(item)
        aliases.setdefault(alias.casefold(), alias)
    return dict(
        floor_id=clean_id(value.get("floor_id")),
        name=_name(value.get("name")),
        category=category,
        aliases=list(aliases.values()),
        x=_number(value.get("x")),
        y=_number(value.get("y")),
    )


def clean_object(value: dict) -> dict:
    try:
        fields = nav_api._validate_object_fields(value)
    except HTTPException as exc:
        raise ValueError(exc.detail) from exc
    except (TypeError, OverflowError) as exc:
        raise ValueError("invalid object") from exc
    return dict(floor_id=clean_id(value.get("floor_id")), **fields)


def decode_floor_grid(payload) -> walkable.Grid:
    """Batasi ukuran sebelum dekode. Bentuk kanonik juga menjamin bit sisa nol."""
    if (
        not isinstance(payload, dict)
        or payload.get("frame") != "building"
        or payload.get("units") != "m"
    ):
        raise ValueError("invalid grid frame or units")
    w, h = payload.get("width"), payload.get("height")
    if type(w) is not int or type(h) is not int or min(w, h) <= 0 or w * h > walkable.MAX_CELLS:
        raise ValueError("invalid grid dimensions")
    cell = _number(payload.get("cell_m"))
    if cell not in (walkable.CELL_M, walkable.COARSE_CELL_M):
        raise ValueError("invalid cell_m")
    origin = payload.get("origin")
    if (
        not isinstance(origin, list)
        or len(origin) != 2
        or not all(math.isfinite(_number(v) / cell) for v in origin)
    ):
        raise ValueError("invalid grid origin")
    bits = payload.get("bits")
    if not isinstance(bits, str) or len(bits) != 4 * ((w * h + 23) // 24):
        raise ValueError("invalid grid bits")
    grid = walkable.decode(payload)
    if walkable.encode(grid)["bits"] != bits:
        raise ValueError("invalid grid bits")
    return grid


class Conflict(Exception):
    """Draf berubah atau tindakan tidak sesuai dengan keadaan draf."""


class Missing(Exception):
    """Baris tidak ada atau berada di MapSet lain."""


def _dict(value):
    if not isinstance(value, dict):
        raise ValueError("expected object")
    return value


def _id(value):
    if type(value) is not int or not 0 < value < 2**31:
        raise ValueError("invalid id")
    return value


def group_for(s, group_id):
    group = s.get(MapSet, group_id)
    if group is None:
        raise Missing("map set not found")
    return group


def is_managed(s: Session, map_set_id: int) -> bool:
    return (
        s.exec(select(MapSetFloor.id).where(MapSetFloor.map_set_id == map_set_id).limit(1)).first()
        is not None
    )


def lock_revision(s, group_id, body, *, bump=True, setup=False):
    revision = body.get("revision")
    if type(revision) is not int or not 0 <= revision < 2**31:
        raise ValueError("invalid revision")
    col = MapSet.content_revision
    changed = s.execute(
        update(MapSet)
        .where(MapSet.id == group_id, col == revision)
        .values(content_revision=col + int(bump))
    )
    group = group_for(s, group_id)
    if setup and is_managed(s, group_id):
        raise Conflict("content already set up")
    if not changed.rowcount:
        raise Conflict("stale revision")
    if not setup and not is_managed(s, group_id):
        raise Conflict("content not set up")
    return group


def _entries(s, group):
    return s.exec(
        select(MapSetEntry)
        .where(MapSetEntry.map_set_id == group.id)
        .order_by((MapSetEntry.area_id == group.origin_area_id).desc(), MapSetEntry.id)
    ).all()


def members_for(s, group):
    plan = mapset_serving.plan_group(s, group)
    ready = {p.entry_id: p for p in plan.members}
    reasons = {p.area_id: p.reason for p in plan.skipped}
    members = []
    for e in _entries(s, group):
        p = ready.get(e.id)
        sha = z = None
        reason = reasons.get(e.area_id)
        if p:
            bake = s.get(NavBake, e.area_id)
            if bake and math.isfinite(bake.floor_z + p.pose.tz):
                z = bake.floor_z + p.pose.tz
            try:
                path = area_api.version_mesh(s.get(MapVersion, p.version_id))
                if path:
                    sha = area_api.mesh_sha(path)
            except OSError:
                pass
            if not sha:
                reason = "no_mesh"
        members.append(
            dict(
                entry_id=e.id,
                area_id=e.area_id,
                label=e.label,
                floor_id=e.floor_id,
                pose=asdict(p.pose) if p else None,
                pose_id=p.pose_id if p else None,
                version_id=p.version_id if p else None,
                mesh_sha256=sha,
                floor_z=z,
                usable=reason is None,
                reason=reason,
            )
        )
    return members


@dataclass
class _Height:
    entry_id: int
    floor_z_m: float


def _proposal(s, members):
    placed = [_Height(m["entry_id"], m["floor_z"]) for m in members if m["floor_z"] is not None]
    floors = [
        dict(name=f"Lantai {i}", entry_ids=[v.entry_id for v in group], floor_z=group[0].floor_z_m)
        for i, group in enumerate(mapset_grid.group_floors(placed), 1)
    ]
    areas = [m["area_id"] for m in members]

    def count(cls):
        return len(s.exec(select(cls.id).where(cls.area_id.in_(areas))).all())

    graphs = s.exec(select(PublishedGraph).where(PublishedGraph.area_id.in_(areas))).all()
    published = {p.area_id for p in graphs}
    live = {m["entry_id"] for m in members if m["area_id"] in published}
    return dict(
        floors=floors,
        unplaced=[m["entry_id"] for m in members if m["floor_z"] is None],
        counts=dict(pois=count(Room), objects=count(NavObject)),
        published=dict(
            floors=sum(bool(live.intersection(f["entry_ids"])) for f in floors),
            pois=sum(
                len(p.walkable["targets"])
                for p in graphs
                if isinstance(p.walkable, dict) and isinstance(p.walkable.get("targets"), list)
            ),
            objects=0,
        ),
    )


def _rows(s, cls, group_id, *order):
    return s.exec(select(cls).where(cls.map_set_id == group_id).order_by(*order, cls.id)).all()


def publication_info(p):
    return dict(
        id=p.id,
        content_revision=p.content_revision,
        active=p.active,
        published_by=p.published_by,
        published_at=iso_utc(p.published_at),
    )


def read_content(s, group):
    floors = _rows(s, MapSetFloor, group.id, MapSetFloor.order_index)
    members = members_for(s, group)
    return dict(
        managed=bool(floors),
        revision=group.content_revision,
        params=nav_api._params(AreaNav(area_id=group.origin_area_id)),
        floors=[f.model_dump(exclude={"map_set_id"}) for f in floors],
        pois=[p.model_dump(exclude={"map_set_id"}) for p in _rows(s, MapSetPoi, group.id)],
        objects=[
            dict(floor_id=o.floor_id, **nav_api._obj_dict(o))
            for o in _rows(s, MapSetObject, group.id)
        ],
        members=members,
        publications=[publication_info(p) for p in reversed(_rows(s, MapSetPublication, group.id))],
        setup=None if floors else _proposal(s, members),
    )


def _import_report():
    return dict(pois=0, objects=0, merged=[], renamed=[], skipped=[])


def import_entry(s, entry, pose: Pose4, floor: MapSetFloor, user: str) -> dict:
    """Salin sekali. Jangan ubah satu pun baris sumber di G."""
    report = _import_report()
    existing = {
        p.name.casefold(): p
        for p in s.exec(select(MapSetPoi).where(MapSetPoi.floor_id == floor.id))
    }
    rooms = s.exec(select(Room).where(Room.area_id == entry.area_id).order_by(Room.id))
    for room in rooms:
        try:
            x, y, _ = pose.apply(np.array([_number(room.x), _number(room.y), 0.0]))
            data = clean_poi(dict(floor_id=floor.id, name=room.name, x=float(x), y=float(y)))
        except ValueError as exc:
            report["skipped"].append(dict(name=room.name, reason=str(exc)))
            continue
        name = data["name"]
        other = existing.get(name.casefold())
        if other:
            if math.hypot(other.x - x, other.y - y) <= 1.0:
                report["merged"].append(name)
                continue
            n = 2
            while data["name"].casefold() in existing:
                suffix = f" {n}"
                data["name"] = name[: 80 - len(suffix)] + suffix
                n += 1
            report["renamed"].append({"from": name, "to": data["name"]})
        poi = MapSetPoi(id=str(uuid4()), map_set_id=floor.map_set_id, **data)
        existing[poi.name.casefold()] = poi
        s.add(poi)
        report["pois"] += 1

    for obj in s.exec(
        select(NavObject).where(NavObject.area_id == entry.area_id).order_by(NavObject.id)
    ):
        try:
            fields = clean_object(dict(floor_id=floor.id, **nav_api._obj_dict(obj)))
            target = pose.compose(Pose4(obj.cx, obj.cy, obj.cz, obj.yaw_deg))
            fields.update(
                cx=_number(target.tx),
                cy=_number(target.ty),
                cz=_number(target.tz),
                yaw_deg=target.yaw_deg,
            )
        except ValueError as exc:
            report["skipped"].append(dict(name=obj.name, reason=str(exc)))
            continue
        s.add(MapSetObject(id=str(uuid4()), map_set_id=floor.map_set_id, **fields))
        report["objects"] += 1
    return report


def _import(s, entry, floor, member, user):
    if member["pose"] is not None:
        return import_entry(s, entry, Pose4(**member["pose"]), floor, user)
    report = _import_report()
    report["skipped"].append(dict(name=entry.label, reason=member["reason"]))
    return report


def setup_content(s, group, body, user):
    raw = body.get("floors")
    if not isinstance(raw, list) or not raw:
        raise ValueError("expected floors")
    assigned = {}
    for value in raw:
        fid = clean_id(_dict(value).get("id"))
        if s.get(MapSetFloor, fid):
            raise ValueError("duplicate floor")
        floor = MapSetFloor(id=fid, map_set_id=group.id, **clean_floor(value))
        s.add(floor)
        s.flush()
        ids = value.get("entry_ids")
        if not isinstance(ids, list):
            raise ValueError("expected entry_ids")
        for key in ids:
            if _id(key) in assigned:
                raise ValueError("duplicate entry")
            assigned[key] = floor
    reports = {}
    for member in members_for(s, group):
        key = member["entry_id"]
        floor = assigned.pop(key, None)
        if floor:
            entry = s.get(MapSetEntry, key)
            entry.floor_id = floor.id
            reports[str(key)] = _import(s, entry, floor, member, user)
    if assigned:
        raise ValueError("unknown entry")
    s.flush()
    return {**read_content(s, group), "import": reports}


def _owned(s, cls, key, group_id, *, optional=False):
    row = s.get(cls, key)
    if row is None and optional:
        return None
    if row is None or row.map_set_id != group_id:
        raise Missing("content not found")
    return row


def _assign(s, group, op, user):
    entry = _owned(s, MapSetEntry, _id(op.get("entry_id")), group.id)
    if "floor_id" not in op or type(op.get("import_content", False)) is not bool:
        raise ValueError("invalid assignment")
    if op["floor_id"] is None:
        entry.floor_id = None
        return
    floor = _owned(s, MapSetFloor, clean_id(op["floor_id"]), group.id)
    if entry.floor_id is None and op.get("import_content"):
        member = next(m for m in members_for(s, group) if m["entry_id"] == entry.id)
        _import(s, entry, floor, member, user)
    entry.floor_id = floor.id


def _apply(s, group, op, user):
    action = op.get("op")
    if action == "assign":
        _assign(s, group, op, user)
        return
    models = {
        "floor": (MapSetFloor, clean_floor),
        "poi": (MapSetPoi, clean_poi),
        "object": (MapSetObject, clean_object),
    }
    kind = op.get("kind")
    if action not in ("put", "delete") or not isinstance(kind, str) or kind not in models:
        raise ValueError("invalid operation")
    cls, clean = models[kind]
    key = clean_id(op.get("id"))
    row = _owned(s, cls, key, group.id, optional=action == "put")
    if action == "delete":
        if cls is MapSetFloor:
            for child in (MapSetEntry, MapSetPoi, MapSetObject):
                if (
                    s.exec(select(child.id).where(child.floor_id == key).limit(1)).first()
                    is not None
                ):
                    raise Conflict("floor still in use")
            if len(_rows(s, MapSetFloor, group.id)) == 1:
                raise Conflict("cannot delete last floor")
        s.delete(row)
        return
    fields = clean(_dict(op.get("value")))
    if cls is not MapSetFloor:
        _owned(s, MapSetFloor, fields["floor_id"], group.id)
    if row is None:
        s.add(cls(id=key, map_set_id=group.id, **fields))
    else:
        row.sqlmodel_update(fields)


def apply_ops(s, group, body, user):
    ops = body.get("ops")
    if not isinstance(ops, list) or not 1 <= len(ops) <= 200:
        raise ValueError("expected 1 to 200 operations")
    for i, op in enumerate(ops):
        try:
            _apply(s, group, _dict(op), user)
            s.flush()
        except ValueError as exc:
            raise ValueError(f"ops[{i}]: {exc}") from exc

    # Nama boleh bertukar dalam satu transaksi.
    names = set()
    for poi in _rows(s, MapSetPoi, group.id):
        key = poi.floor_id, poi.name.casefold()
        if key in names:
            raise Conflict("duplicate poi name on floor")
        names.add(key)
    return {"revision": group.content_revision}
