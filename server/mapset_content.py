"""Isi navigasi dalam kerangka M. Draf terpisah dari publikasi pengunjung."""

import math
from dataclasses import asdict, dataclass
from itertools import pairwise
from uuid import UUID, uuid4

import numpy as np
from fastapi import HTTPException
from sqlalchemy import delete, update
from sqlmodel import Session, select

from server import area_api, mapset_grid, mapset_serving, nav_api, walkable
from server.db import (
    AreaNav,
    MapSet,
    MapSetConnector,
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
    StairSurvey,
    iso_utc,
    lock_area,
)
from server.mapset_math import Pose4

MIN_FLOOR_GAP_M = 2.0
CONNECTOR_SNAP_M = 0.5
SLOPE_DEG = (15.0, 45.0)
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


def _coordinate(value):
    # anchor menghitung kuadrat selisih dua koordinat untuk sel terdekat.
    v = _number(value)
    if not math.isfinite((4 * v) * (4 * v)):
        raise ValueError("coordinate too large")
    return v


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
    data = dict(
        floor_id=clean_id(value.get("floor_id")),
        name=_name(value.get("name")),
        category=category,
        aliases=list(aliases.values()),
        x=_coordinate(value.get("x")),
        y=_coordinate(value.get("y")),
    )
    if "featured" in value:
        if type(value["featured"]) is not bool:
            raise ValueError("featured must be a boolean")
        data["featured"] = value["featured"]
    return data


def clean_object(value: dict) -> dict:
    try:
        fields = nav_api._validate_object_fields(value)
    except HTTPException as exc:
        raise ValueError(exc.detail) from exc
    except (TypeError, OverflowError) as exc:
        raise ValueError("invalid object") from exc
    return dict(floor_id=clean_id(value.get("floor_id")), **fields)


def clean_connector(value: dict) -> dict:
    kind = value.get("kind")
    raw = value.get("points")
    if kind not in ("stairs", "elevator") or not isinstance(raw, list) or not 2 <= len(raw) <= 20:
        raise ValueError("invalid connector")
    points = []
    stops = set()
    for i, item in enumerate(raw):
        point = _dict(item)
        floor_id, z = point.get("floor_id"), point.get("z")
        if "floor_id" not in point or "z" not in point:
            raise ValueError("incomplete connector point")
        if kind == "elevator" or i in (0, len(raw) - 1):
            floor_id = clean_id(floor_id)
            if floor_id in stops or z is not None:
                raise ValueError("invalid connector stop")
            stops.add(floor_id)
        else:
            if floor_id is not None:
                raise ValueError("invalid landing")
            z = _coordinate(z)
        current = dict(
            floor_id=floor_id, x=_coordinate(point.get("x")), y=_coordinate(point.get("y")), z=z
        )
        if points and points[-1] == current:
            raise ValueError("duplicate connector point")
        points.append(current)
    return dict(name=_name(value.get("name")), kind=kind, points=points)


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
        or not all(math.isfinite(_coordinate(v) / cell) for v in origin)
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


def lock_revision(s, group_id, body, *, bump=True, setup=False, check=False):
    revision = body.get("revision")
    if type(revision) is not int or not 0 <= revision < 2**31:
        raise ValueError("invalid revision")
    if check:
        group = group_for(s, group_id)
        if group.content_revision != revision:
            raise Conflict("stale revision")
        if not is_managed(s, group_id):
            raise Conflict("content not set up")
        return group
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
            try:
                path = area_api.version_mesh(s.get(MapVersion, p.version_id))
                if path:
                    sha = area_api.mesh_sha(path)
            except OSError:
                pass
            if not sha:
                reason = "no_mesh"
            # Tinggi bake mesh lama tidak mengikat hasil hitung mesh pengganti.
            if (
                bake
                and (not bake.mesh_sha256 or bake.mesh_sha256 == sha)
                and math.isfinite(bake.floor_z + p.pose.tz)
            ):
                z = bake.floor_z + p.pose.tz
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


def _connectors(s, group_id):
    return [c.model_dump(exclude={"map_set_id"}) for c in _rows(s, MapSetConnector, group_id)]


def read_content(s, group):
    floors = _rows(s, MapSetFloor, group.id, MapSetFloor.order_index)
    members = members_for(s, group)
    return dict(
        managed=bool(floors),
        stair_guidance=group.stair_guidance,
        connectors=_connectors(s, group.id),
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


def import_entry(s, entry, pose: Pose4, floor: MapSetFloor, user: str, *, sources=None) -> dict:
    """Salin sekali. Jangan ubah satu pun baris sumber di G."""
    report = _import_report()
    # Simpan nama asal selama satu impor, termasuk POI yang mendapat akhiran angka.
    if sources is None:
        sources = {}
    existing = set()
    by_source = {}
    for p in s.exec(select(MapSetPoi).where(MapSetPoi.floor_id == floor.id)):
        existing.add(p.name.casefold())
        by_source.setdefault(sources.get(p.id, p.name.casefold()), []).append(p)
    rooms = s.exec(select(Room).where(Room.area_id == entry.area_id).order_by(Room.id))
    for room in rooms:
        try:
            x, y, _ = pose.apply(np.array([_number(room.x), _number(room.y), 0.0]))
            data = clean_poi(dict(floor_id=floor.id, name=room.name, x=float(x), y=float(y)))
        except ValueError as exc:
            report["skipped"].append(dict(name=room.name, reason=str(exc)))
            continue
        name = data["name"]
        key = name.casefold()
        if any(math.hypot(p.x - x, p.y - y) <= 1.0 for p in by_source.get(key, ())):
            report["merged"].append(name)
            continue
        if key in existing:
            n = 2
            while data["name"].casefold() in existing:
                suffix = f" {n}"
                data["name"] = name[: 80 - len(suffix)] + suffix
                n += 1
            report["renamed"].append({"from": name, "to": data["name"]})
        poi = MapSetPoi(id=str(uuid4()), map_set_id=floor.map_set_id, **data)
        existing.add(poi.name.casefold())
        by_source.setdefault(key, []).append(poi)
        sources[poi.id] = key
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


def _import(s, entry, floor, member, user, sources):
    if member["pose"] is not None:
        return import_entry(s, entry, Pose4(**member["pose"]), floor, user, sources=sources)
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
    sources = {}
    s.exec(
        select(MapSetEntry.id)
        .where(MapSetEntry.map_set_id == group.id)
        .order_by(MapSetEntry.id)
        .with_for_update()
    ).all()
    for member in members_for(s, group):
        key = member["entry_id"]
        floor = assigned.pop(key, None)
        if floor:
            entry = s.get(MapSetEntry, key)
            entry.floor_id = floor.id
            reports[str(key)] = _import(s, entry, floor, member, user, sources)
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


def _assign(s, group, op, user, sources):
    entry = _owned(s, MapSetEntry, _id(op.get("entry_id")), group.id)
    s.refresh(entry, with_for_update=True)
    if "floor_id" not in op or type(op.get("import_content", False)) is not bool:
        raise ValueError("invalid assignment")
    if op["floor_id"] is None:
        entry.floor_id = None
        return
    floor = _owned(s, MapSetFloor, clean_id(op["floor_id"]), group.id)
    if entry.floor_id is None and op.get("import_content"):
        member = next(m for m in members_for(s, group) if m["entry_id"] == entry.id)
        _import(s, entry, floor, member, user, sources)
    entry.floor_id = floor.id


def _apply(s, group, op, user, sources):
    action = op.get("op")
    if action == "assign":
        _assign(s, group, op, user, sources)
        return
    models = {
        "floor": (MapSetFloor, clean_floor),
        "poi": (MapSetPoi, clean_poi),
        "object": (MapSetObject, clean_object),
        "connector": (MapSetConnector, clean_connector),
    }
    kind = op.get("kind")
    if action not in ("put", "delete") or not isinstance(kind, str) or kind not in models:
        raise ValueError("invalid operation")
    cls, clean = models[kind]
    key = clean_id(op.get("id"))
    if cls is MapSetPoi:
        sources.pop(key, None)
    row = _owned(s, cls, key, group.id, optional=action == "put")
    if action == "delete":
        if cls is MapSetFloor:
            for child in (MapSetEntry, MapSetPoi, MapSetObject):
                if (
                    s.exec(select(child.id).where(child.floor_id == key).limit(1)).first()
                    is not None
                ):
                    raise Conflict("floor still in use")
            if any(
                p["floor_id"] == key for c in _rows(s, MapSetConnector, group.id) for p in c.points
            ):
                raise Conflict("floor still in use")
            if len(_rows(s, MapSetFloor, group.id)) == 1:
                raise Conflict("cannot delete last floor")
        s.delete(row)
        return
    fields = clean(_dict(op.get("value")))
    if cls is MapSetConnector:
        for point in fields["points"]:
            if point["floor_id"] is not None:
                _owned(s, MapSetFloor, point["floor_id"], group.id)
    elif cls is not MapSetFloor:
        _owned(s, MapSetFloor, fields["floor_id"], group.id)
    if row is None:
        s.add(cls(id=key, map_set_id=group.id, **fields))
    else:
        row.sqlmodel_update(fields)


def apply_ops(s, group, body, user):
    ops = body.get("ops")
    if not isinstance(ops, list) or not 1 <= len(ops) <= 200:
        raise ValueError("expected 1 to 200 operations")
    sources = {}
    for i, op in enumerate(ops):
        try:
            _apply(s, group, _dict(op), user, sources)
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


@dataclass
class _FloorInput:
    floor: MapSetFloor
    floor_z: float | None
    grid: walkable.Grid | None
    placements: dict[str, dict]
    issues: list[dict]


def _read_floor(floor, raw, members):
    key = floor.id
    expected = {m["entry_id"]: m for m in members if m["floor_id"] == key and m["usable"]}
    supplied = raw.get("members")
    if not isinstance(supplied, list):
        raise ValueError("expected members")
    heights = {}
    for member in supplied:
        eid = _id(_dict(member).get("entry_id"))
        ref = expected.get(eid)
        if ref is None or eid in heights:
            raise Conflict("map inputs changed")
        for field in ("version_id", "pose_id", "mesh_sha256"):
            if type(member.get(field)) is not type(ref[field]) or member[field] != ref[field]:
                raise Conflict("map inputs changed")
        z = _coordinate(member.get("floor_z"))
        if ref["floor_z"] is not None and z != ref["floor_z"]:
            raise Conflict("map inputs changed")
        heights[eid] = z
    if heights.keys() != expected.keys():
        raise Conflict("map inputs changed")

    z = raw.get("floor_z")
    if z is not None:
        z = _coordinate(z)
    if expected and z != heights[next(iter(expected))]:
        raise Conflict("map inputs changed")
    grid = decode_floor_grid(raw["grid"]) if raw.get("grid") is not None else None
    placements = {
        str(eid): dict(area_id=expected[eid]["area_id"], floor_id=key, floor_z=h)
        for eid, h in heights.items()
    }
    return _FloorInput(floor, z, grid, placements, [])


def _targets(pois, key):
    return [
        {
            "id": p.id,
            "name": p.name,
            "category": p.category,
            "aliases": p.aliases,
            "x": p.x,
            "y": p.y,
            "area_id": None,
            **({"featured": True} if p.featured else {}),
        }
        for p in pois
        if p.floor_id == key
    ]


def content_issues(floors, pois, members) -> tuple[list[dict], list[dict]]:
    blocking, warnings = [], []
    for m in members:
        item = dict(entry_id=m["entry_id"], area_id=m["area_id"], floor_id=m["floor_id"])
        if m["floor_id"] is None:
            warnings.append(dict(kind="member_unplaced", **item))
        if not m["usable"]:
            warnings.append(dict(kind="member_skipped", reason=m["reason"], **item))
    for f in floors:
        key = f.floor.id
        if not any(m["floor_id"] == key for m in members):
            warnings.append(dict(kind="empty_floor", floor_id=key))
        elif f.grid is None or not f.grid.cells.any():
            blocking.append(dict(kind="no_walkable", floor_id=key))
            continue
        # Grid gabungan dari browser tidak menyertakan masker per peta.
        if f.grid is not None:
            f.issues = mapset_grid.floor_issues(f.grid, [], [], _targets(pois, key))
            warnings.extend(dict(issue, floor_id=key) for issue in f.issues)
    usable = {m["floor_id"] for m in members if m["usable"]}
    heights = sorted(
        (f.floor_z, f.floor.id) for f in floors if f.floor.id in usable and f.floor_z is not None
    )
    for (low, other), (high, current) in pairwise(heights):
        if high - low < MIN_FLOOR_GAP_M:
            warnings.append(
                dict(kind="floor_height_conflict", floor_id=current, other_floor_id=other)
            )
    return blocking, warnings


def _near_walkable(grid, x, y):
    """Ukur ke tepi sel, termasuk saat titik berada di luar batas grid."""
    if grid is None:
        return False
    ox, oy = grid.origin
    cell = grid.cell_m
    r = CONNECTOR_SNAP_M
    left = max(0, math.ceil((x - r - ox) / cell) - 1)
    right = min(grid.width - 1, math.floor((x + r - ox) / cell))
    bottom = max(0, math.ceil((y - r - oy) / cell) - 1)
    top = min(grid.height - 1, math.floor((y + r - oy) / cell))
    for row in range(bottom, top + 1):
        y0 = oy + row * cell
        dy = max(y0 - y, y - (y0 + cell), 0)
        for col in range(left, right + 1):
            if grid.cells[row, col]:
                x0 = ox + col * cell
                dx = max(x0 - x, x - (x0 + cell), 0)
                if math.hypot(dx, dy) <= r:
                    return True
    return False


def _connector_warnings(connector, points, floors):
    first = points[0]

    def issue(kind, p, **extra):
        return dict(
            kind=kind,
            connector_id=connector["id"],
            name=connector["name"],
            floor_id=p["floor_id"] or first["floor_id"],
            x=p["x"],
            y=p["y"],
            **extra,
        )

    stops = [p for p in points if p["floor_id"] is not None]
    missing = [p for p in stops if p["z"] is None]
    if missing:
        return [issue("connector_floor_empty", p) for p in missing]
    warnings = [
        issue("connector_off_walkable", p)
        for p in stops
        if not _near_walkable(floors[p["floor_id"]].grid, p["x"], p["y"])
    ]
    if connector["kind"] == "elevator":
        return warnings
    low, high = sorted((first["z"], points[-1]["z"]))
    for p in points[1:-1]:
        if not low <= p["z"] <= high:
            warnings.append(issue("connector_height_order", p))
    for a, b in pairwise(points):
        rise = abs(b["z"] - a["z"])
        if rise <= 0.01 or math.isclose(rise, 0.01, rel_tol=0, abs_tol=1e-12):
            continue
        run = math.hypot(b["x"] - a["x"], b["y"] - a["y"])
        slope = math.degrees(math.atan2(rise, run))
        if not SLOPE_DEG[0] - 0.05 <= slope <= SLOPE_DEG[1] + 0.05:
            warnings.append(issue("connector_slope", a, slope_deg=round(slope, 1)))
    return warnings


def connector_issues(floors, connectors, members) -> tuple[list[dict], list[dict]]:
    """Salin tinggi titik henti hanya untuk terbitan, tanpa mengubah draf."""
    usable = {m["floor_id"] for m in members if m["usable"]}
    by_id = {f.floor.id: f for f in floors if f.floor.id in usable}
    published, warnings = [], []
    for connector in connectors:
        points = []
        for p in connector["points"]:
            point = p.copy()
            if p["floor_id"] is not None:
                floor = by_id.get(p["floor_id"])
                point["z"] = floor.floor_z if floor else None
            points.append(point)
        issues = _connector_warnings(connector, points, by_id)
        warnings.extend(issues)
        if not any(
            i["kind"] in ("connector_floor_empty", "connector_height_order") for i in issues
        ):
            published.append(dict(connector, points=points))
    return published, warnings


def publication_payload(floors, pois, objects) -> dict:
    snapshots = []
    members = {}
    for f in floors:
        key = f.floor.id
        grid = (
            None if f.grid is None else dict(walkable.encode(f.grid), targets=_targets(pois, key))
        )
        ignores = [
            nav_api._obj_dict(o)
            for o in objects
            if o.floor_id == key and o.shape == "box" and o.role == "ignore"
        ]
        snapshots.append(
            dict(
                id=key,
                name=f.floor.name,
                order_index=f.floor.order_index,
                floor_z=f.floor_z,
                walkable=grid,
                issues=f.issues,
                ignores=ignores,
            )
        )
        members.update(f.placements)
    return dict(floors=snapshots, members=members)


def evaluate(s, group, body, *, publish=False):
    if publish:
        # Kunci area sebelum baris pose, seperti jalur pergantian versi anggota.
        for area in sorted(e.area_id for e in _entries(s, group)):
            lock_area(s, area)
        s.exec(
            select(MapSetEntry.id)
            .where(MapSetEntry.map_set_id == group.id)
            .order_by(MapSetEntry.id)
            .with_for_update()
        ).all()
    members = members_for(s, group)
    rows = _rows(s, MapSetFloor, group.id, MapSetFloor.order_index)
    raw = body.get("floors")
    if not isinstance(raw, list):
        raise ValueError("expected floors")
    by_id = {clean_id(_dict(f).get("floor_id")): f for f in raw}
    if len(raw) != len(rows) or by_id.keys() != {f.id for f in rows}:
        raise Conflict("map inputs changed")
    floors = [_read_floor(f, by_id[f.id], members) for f in rows]
    pois = _rows(s, MapSetPoi, group.id)
    blocking, warnings = content_issues(floors, pois, members)
    connectors, issues = connector_issues(floors, _connectors(s, group.id), members)
    warnings.extend(issues)
    if not publish or blocking:
        return blocking, warnings, None
    payload = publication_payload(floors, pois, _rows(s, MapSetObject, group.id))
    payload["connectors"] = connectors
    return blocking, warnings, payload


def _deactivate(s, group_id):
    s.execute(
        update(MapSetPublication)
        .where(MapSetPublication.map_set_id == group_id, MapSetPublication.active)
        .values(active=False)
    )


def publish_content(s, group, payload, user):
    _deactivate(s, group.id)
    row = MapSetPublication(
        map_set_id=group.id,
        content_revision=group.content_revision,
        payload=payload,
        published_by=user,
        active=True,
    )
    s.add(row)
    s.flush()
    old = s.exec(
        select(MapSetPublication.id)
        .where(MapSetPublication.map_set_id == group.id)
        .order_by(MapSetPublication.id.desc())
        .offset(KEEP_PUBLICATIONS)
    ).all()
    if old:
        s.execute(
            delete(MapSetPublication).where(
                MapSetPublication.id.in_(old), ~MapSetPublication.active
            )
        )
    return publication_info(row)


def revert(s, group, body):
    row = _owned(s, MapSetPublication, _id(body.get("publication_id")), group.id)
    if not row.active:
        _deactivate(s, group.id)
        row.active = True
    return publication_info(row)


def clear_content(s, group_id):
    """Hapus eksplisit juga pada SQLite yang tidak menegakkan foreign key."""
    s.execute(update(MapSetEntry).where(MapSetEntry.map_set_id == group_id).values(floor_id=None))
    s.execute(update(MapSet).where(MapSet.id == group_id).values(stair_guidance="text"))
    for cls in (
        StairSurvey,
        MapSetPublication,
        MapSetConnector,
        MapSetPoi,
        MapSetObject,
        MapSetFloor,
    ):
        s.execute(delete(cls).where(cls.map_set_id == group_id))


def require_unmanaged(s: Session, area_id: str) -> None:
    entry = s.exec(
        select(MapSetEntry).where(MapSetEntry.area_id == area_id).with_for_update()
    ).first()
    if entry and entry.floor_id is not None:
        raise HTTPException(409, "content is managed by the map set")
