"""API halaman area di dashboard: graf rute otomatis, ruangan, grid walkable, uji rute, terbitkan.

Spesifikasi `docs/specs/2026-10-21-dashboard-rute-otomatis-design.md` bagian 5 dan 6. Semua
endpoint di bawah /api (Cloudflare Access + JWT); menulis dan menerbitkan hanya admin. Graf dasar
diturunkan dari jalur kamera versi area yang dibuka; ruangan, editan, dan graf terbit di database.
"""

import hashlib
import json
import math
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from threading import Lock
from typing import Annotated
from weakref import finalize

import numpy as np
import pycolmap
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, StringConstraints
from sqlmodel import Session, select

from server import alignment, auth, floorplan, navgraph, navmesh, routegraph, uploads, walkable
from server.db import (
    AreaNav,
    MapVersion,
    NavBake,
    PublishedGraph,
    Room,
    RouteEdit,
    WalkableStroke,
    active_version,
    iso_utc,
)
from server.floorplan import to_building
from server.pipeline import run_dir

router = APIRouter()
_cache: dict = {}
_sha_cache: dict[tuple[str, int, int], str] = {}
_model_load_lock = Lock()


@dataclass(frozen=True)
class AreaModel:
    model: pycolmap.Reconstruction
    align: dict | None
    version_id: int | None


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
XY = Annotated[list[float], Field(min_length=2, max_length=2)]


class RoomIn(BaseModel):
    name: Name
    x: float
    y: float


class RoomPatch(BaseModel):
    name: Name | None = None
    x: float | None = None
    y: float | None = None


class RouteIn(BaseModel):
    start: XY = Field(alias="from")
    room_id: int


def clear_cache() -> None:
    _cache.clear()
    _sha_cache.clear()


def _served_version(s: Session, area_id: str, number: int | None) -> MapVersion | None:
    if number is None:
        return None
    return s.exec(
        select(MapVersion).where(MapVersion.area_id == area_id, MapVersion.version == number)
    ).first()


def _drop_model_cache(model_id: int) -> None:
    for key in tuple(_cache):
        if key[0] == model_id:
            _cache.pop(key, None)


@lru_cache(maxsize=2)
def _read_model(
    version_id: int, path: Path, stamps: tuple[tuple[str, int], ...]
) -> pycolmap.Reconstruction:
    # ponytail: cache dua model luar layanan. Ukur RSS sebelum memilih batas berbasis byte.
    model = pycolmap.Reconstruction(path)
    finalize(model, _drop_model_cache, id(model))
    return model


def _area(request: Request, s: Session, area_id: str) -> AreaModel:
    st = request.app.state
    if area_id == getattr(st, "area_id", None):
        with getattr(st, "lock", nullcontext()):
            served = area_id == getattr(st, "area_id", None)
            localizer, number = getattr(st, "localizer", None), getattr(st, "map_version", None)
        if served and localizer is not None:
            version = _served_version(s, area_id, number)
            return AreaModel(localizer.model, localizer.align, version.id if version else None)

    version = active_version(s, area_id)
    if version is None:
        raise HTTPException(409, "area has no published version")
    root = navgraph.maps_root().resolve()
    path = (run_dir(Path(version.path)) / "sfm").resolve()
    try:
        if not path.is_relative_to(root):
            raise FileNotFoundError(path)
        files = sorted(p for p in path.iterdir() if p.suffix in {".bin", ".txt"} and p.is_file())
        if any(not p.resolve().is_relative_to(root) for p in files):
            raise FileNotFoundError(path)
        stamps = tuple((p.name, p.stat().st_mtime_ns) for p in files)
        with _model_load_lock:
            model = _read_model(version.id, path, stamps)
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(409, "map files are missing") from exc
    return AreaModel(model, alignment.version_alignment(s, version, root), version.id)


def _aligned(request: Request, s: Session, area_id: str) -> AreaModel:
    loc = _area(request, s, area_id)
    if loc.align is None:
        raise HTTPException(409, "map version not aligned")
    return loc


def _write(request: Request, user: str) -> None:
    # Sama dengan Terbitkan versi peta: application/json butuh preflight CORS (menutup CSRF lewat
    # cookie Access), dan menulis hanya admin.
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "send with Content-Type: application/json")
    if not auth.is_admin(user):
        raise HTTPException(403, "only admins can change rooms and routes")


def _write_content(request: Request, user: str, s: Session, area_id: str) -> None:
    from server.mapset_content import require_unmanaged

    _write(request, user)
    require_unmanaged(s, area_id)


def _cache_key(kind, area_id, loc) -> tuple:
    version_id = getattr(loc, "version_id", None)
    return id(loc.model), kind, area_id, version_id, json.dumps(loc.align, sort_keys=True)


def _sequences(area_id: str, loc) -> list[list[tuple[float, float]]]:
    """Urutan pusat kamera (urut nama frame) di G, dipotong bila loncat; di-cache."""
    key = _cache_key("seq", area_id, loc)
    if key not in _cache:
        imgs = sorted(loc.model.images.values(), key=lambda im: im.name)
        seqs = []
        if imgs:
            centers = np.array([im.projection_center() for im in imgs])
            g = to_building(centers, loc.align["meter_from_model"])
            seqs = routegraph.split_sequences([(float(x), float(y)) for x, y, _ in g])
        _cache[key] = seqs
    return _cache[key]


def base_graph(area_id: str, loc) -> routegraph.Graph:
    """Graf dasar dari urutan kamera, di-cache per area dan align.json."""
    key = _cache_key("graph", area_id, loc)
    if key not in _cache:
        _cache[key] = routegraph.build_base_graph(_sequences(area_id, loc))
    return _cache[key]


def _rooms(s, area_id: str) -> list[dict]:
    rows = s.exec(select(Room).where(Room.area_id == area_id).order_by(Room.id)).all()
    return [{"id": r.id, "name": r.name, "x": r.x, "y": r.y} for r in rows]


def _edits(s, area_id: str) -> list[dict]:
    rows = s.exec(select(RouteEdit).where(RouteEdit.area_id == area_id).order_by(RouteEdit.id))
    return [{"id": e.id, "kind": e.kind, "a": [e.ax, e.ay], "b": [e.bx, e.by]} for e in rows]


def _draft(s, area_id: str, loc):
    base = base_graph(area_id, loc)
    edited, unmatched = routegraph.apply_edits(base, _edits(s, area_id))
    nav, warnings = routegraph.compose_navgraph(edited, _rooms(s, area_id))
    if unmatched:
        warnings.append(f"{len(unmatched)} route edit(s) no longer match the route graph")
    return base, nav, warnings, unmatched


@router.get("/api/areas/{area_id}/graph")
def get_graph(area_id: str, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    loc = _aligned(request, s, area_id)
    base, nav, warnings, unmatched = _draft(s, area_id, loc)
    pub = s.get(PublishedGraph, area_id)
    return {
        "base": routegraph.compose_navgraph(base, [])[0],
        "edits": _edits(s, area_id),
        "rooms": _rooms(s, area_id),
        "draft": nav,
        "warnings": warnings,
        "unmatched_edits": unmatched,
        "published_at": iso_utc(pub.published_at) if pub else None,
    }


def _unique_name(s, area_id: str, name: str, room_id: int | None = None) -> None:
    other = s.exec(select(Room).where(Room.area_id == area_id, Room.name == name)).first()
    if other is not None and other.id != room_id:
        raise HTTPException(409, f"a room named {name} already exists")


@router.post("/api/areas/{area_id}/rooms", status_code=201)
def add_room(area_id: str, body: RoomIn, request: Request, user: uploads.User, s: uploads.DB):
    _write_content(request, user, s, area_id)
    _area(request, s, area_id)
    _unique_name(s, area_id, body.name)
    room = Room(area_id=area_id, name=body.name, x=body.x, y=body.y, created_by=user)
    s.add(room)
    s.commit()
    return {"id": room.id, "name": room.name, "x": room.x, "y": room.y}


def _room(s, area_id: str, room_id: int) -> Room:
    room = s.get(Room, room_id)
    if room is None or room.area_id != area_id:
        raise HTTPException(404, "room not found")
    return room


@router.patch("/api/areas/{area_id}/rooms/{room_id}")
def edit_room(
    area_id: str, room_id: int, body: RoomPatch, request: Request, user: uploads.User, s: uploads.DB
):
    _write_content(request, user, s, area_id)
    room = _room(s, area_id, room_id)
    if body.name is not None:
        _unique_name(s, area_id, body.name, room_id)
        room.name = body.name
    room.x = room.x if body.x is None else body.x
    room.y = room.y if body.y is None else body.y
    s.add(room)
    s.commit()
    return {"id": room.id, "name": room.name, "x": room.x, "y": room.y}


@router.delete("/api/areas/{area_id}/rooms/{room_id}", status_code=204)
def delete_room(area_id: str, room_id: int, user: uploads.User, s: uploads.DB) -> Response:
    if not auth.is_admin(user):
        raise HTTPException(403, "only admins can change rooms and routes")
    from server.mapset_content import require_unmanaged

    require_unmanaged(s, area_id)
    s.delete(_room(s, area_id, room_id))
    s.commit()
    return Response(status_code=204)


def _strokes(s, area_id: str) -> list[WalkableStroke]:
    q = select(WalkableStroke).where(WalkableStroke.area_id == area_id)
    return list(s.exec(q.order_by(WalkableStroke.id)).all())


def plan_bounds(area_id: str, loc) -> tuple[float, float, float, float]:
    """Batas 2D denah (minx, miny, maxx, maxy) di kerangka G dari meta denah area."""
    m = _scene(area_id, loc)["meta"]
    res = m["res_m"]
    return (
        m["origin_x"],
        m["origin_y"],
        m["origin_x"] + m["width"] * res,
        m["origin_y"] + m["height"] * res,
    )


def _grid(s, area_id: str, loc) -> walkable.Grid:
    """Grid rencana (seed jalur scan + goresan kuas, dierosi); di-cache per area, align, goresan."""
    rows = [{"mode": r.mode, "radius": r.radius, "points": r.points} for r in _strokes(s, area_id)]
    # Isi goresan ikut kunci: id bisa dipakai ulang setelah hapus (sqlite), id saja tidak cukup.
    digest = hashlib.sha1(json.dumps(rows).encode()).hexdigest()
    key = (*_cache_key("grid", area_id, loc), digest)
    if key not in _cache:
        bounds = plan_bounds(area_id, loc)
        try:
            _cache[key] = walkable.planning_grid(bounds, _sequences(area_id, loc), rows)
        except ValueError as e:
            raise HTTPException(409, "area too large for a walkable grid") from e
    return _cache[key]


def version_mesh(version: MapVersion | None, *, check_root: bool = True) -> Path | None:
    """Jalur GLB versi terpilih, dibatasi ke akar peta untuk aset editor luar layanan."""
    if version is None:
        return None
    path = navmesh.mesh_path(version.path)
    if check_root:
        path = path.resolve()
        if not path.is_relative_to(navgraph.maps_root().resolve()):
            return None
    return path if path.is_file() else None


def served_mesh(request: Request, s: Session, area_id: str) -> Path | None:
    """Jalur mesh versi yang digunakan layanan publik."""
    version = _served_version(s, area_id, getattr(request.app.state, "map_version", None))
    return version_mesh(version, check_root=False)


def active_mesh(
    request: Request, s: Session, area_id: str, *, version_id: int | None = None
) -> Path | None:
    """Jalur mesh editor, memakai versi model yang telah dipilih bila tersedia."""
    served = area_id == getattr(request.app.state, "area_id", None)
    if version_id is not None:
        return version_mesh(s.get(MapVersion, version_id), check_root=not served)
    if served:
        return served_mesh(request, s, area_id)
    return version_mesh(active_version(s, area_id))


def mesh_sha(path: Path) -> str:
    """SHA-256 berkas mesh, di-cache per (jalur, st_mtime_ns, st_size)."""
    st = path.stat()
    key = (str(path), st.st_mtime_ns, st.st_size)
    if key not in _sha_cache:
        _sha_cache[key] = navmesh.file_sha256(path)
    return _sha_cache[key]


def expected_grid(area_id: str, loc) -> walkable.Grid:
    """Grid kosong yang diharapkan untuk bounds denah area; 409 bila terlalu besar."""
    try:
        return navmesh.expected_grid(plan_bounds(area_id, loc))
    except ValueError as e:
        raise HTTPException(409, "area too large for a walkable grid") from e


def bake_state(s, request: Request, area_id: str, loc) -> tuple[str, walkable.Grid | None]:
    """Status kesegaran draf bake (`missing`, `stale`, `fresh`) dan grid hasil decode bila ada."""
    bake = s.get(NavBake, area_id)
    if bake is None:
        return "missing", None
    decoded = walkable.decode(bake.grid)
    nav = s.get(AreaNav, area_id)
    current_rev = nav.nav_revision if nav is not None else 0
    if bake.nav_revision < current_rev:
        return "stale", decoded
    mesh = active_mesh(request, s, area_id, version_id=loc.version_id)
    if mesh is None or bake.mesh_sha256 != mesh_sha(mesh):
        return "stale", decoded
    expected = expected_grid(area_id, loc)
    try:
        navmesh.validate_bake(bake.grid, expected)
    except ValueError:
        return "stale", decoded
    return "fresh", decoded


def active_grid(s, request: Request, area_id: str, loc) -> walkable.Grid:
    """Grid aktif untuk rute uji dan terbit: `_grid` untuk scan, atau draf segar untuk mesh."""
    nav = s.get(AreaNav, area_id)
    if nav is None or nav.walkable_source != "mesh":
        return _grid(s, area_id, loc)
    state, grid = bake_state(s, request, area_id, loc)
    if state != "fresh" or grid is None:
        raise HTTPException(409, "bake is stale: bake again")
    return grid


@router.get("/api/areas/{area_id}/walkable")
def get_walkable(area_id: str, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    loc = _aligned(request, s, area_id)
    nav = s.get(AreaNav, area_id)
    source = nav.walkable_source if nav is not None else "scan"
    revision = nav.nav_revision if nav is not None else 0
    if source == "mesh":
        state, grid = bake_state(s, request, area_id, loc)
        if grid is None:
            grid = expected_grid(area_id, loc)
        b_state: str | None = state
    else:
        grid = _grid(s, area_id, loc)
        b_state = None
    return {
        **walkable.encode(grid),
        "walkable_cells": int(grid.cells.sum()),
        "strokes": [
            {"id": r.id, "mode": r.mode, "radius": r.radius, "points_count": len(r.points)}
            for r in _strokes(s, area_id)
        ],
        "warnings": walkable.room_warnings(grid, _rooms(s, area_id)),
        "source": source,
        "revision": revision,
        "bake_state": b_state,
    }


@router.post("/api/areas/{area_id}/route")
def test_route(area_id: str, body: RouteIn, request: Request, user: uploads.User, s: uploads.DB):
    loc = _aligned(request, s, area_id)
    room = _room(s, area_id, body.room_id)
    route = walkable.plan_route(
        active_grid(s, request, area_id, loc), tuple(body.start), (room.x, room.y)
    )
    return {"status": "unreachable"} if route is None else {"status": "ok", **route}


@router.post("/api/areas/{area_id}/publish-graph")
def publish_graph(area_id: str, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    _write_content(request, user, s, area_id)
    loc = _aligned(request, s, area_id)
    base, nav, _, _ = _draft(s, area_id, loc)  # graf lama tetap diterbitkan untuk APK lama
    if not base["edges"]:
        raise HTTPException(409, "no route graph to publish: the scan path is empty")
    try:
        navgraph.validate(nav)
    except ValueError as e:
        raise HTTPException(409, f"route graph is invalid: {e}") from e
    rooms = _rooms(s, area_id)
    if not rooms:
        raise HTTPException(409, "add a room first")
    grid = active_grid(s, request, area_id, loc)
    if not grid.cells.any():
        raise HTTPException(409, "no walkable area to publish")
    targets = [{"id": f"R{r['id']}", "name": r["name"], "x": r["x"], "y": r["y"]} for r in rooms]
    row = s.get(PublishedGraph, area_id) or PublishedGraph(
        area_id=area_id, graph={}, published_by=""
    )
    row.graph, row.walkable = nav, {**walkable.encode(grid), "targets": targets}
    # Selalu UTC: SQLite mengembalikan waktu tanpa zona, dan jam lokal host bukan UTC.
    row.published_by, row.published_at = user, datetime.now(UTC)
    s.add(row)
    s.commit()
    return {
        "published_at": iso_utc(row.published_at),
        "warnings": walkable.room_warnings(grid, rooms),
    }


def _scene(area_id: str, loc):
    """Pusat kamera (urut nama), titik, dan peta 2D di G; di-cache per area dan align.json."""
    key = _cache_key("scene", area_id, loc)
    if key not in _cache:
        m = loc.align["meter_from_model"]
        ids = sorted(loc.model.images, key=lambda image_id: loc.model.images[image_id].name)
        centers = np.array([loc.model.images[image_id].projection_center() for image_id in ids])
        cams = to_building(centers.reshape(-1, 3), m)
        xyz = to_building(np.array([p.xyz for p in loc.model.points3D.values()]).reshape(-1, 3), m)
        _, meta = floorplan.render_floorplan(xyz, cams)
        # Simpan id, supaya cache adegan tidak ikut menahan objek SfM dalam memori.
        _cache[key] = {"image_ids": ids, "cams": cams, "meta": meta}
    return _cache[key]


@router.get("/api/areas/{area_id}/photo")
def get_photo(
    area_id: str, x: float, y: float, request: Request, user: uploads.User, s: uploads.DB
) -> Response:
    loc = _aligned(request, s, area_id)
    sc = _scene(area_id, loc)
    v = s.get(MapVersion, loc.version_id) if loc.version_id is not None else None
    if v is None or not len(sc["cams"]):
        raise HTTPException(404, "photo not available")
    i = int(np.argmin(np.hypot(sc["cams"][:, 0] - x, sc["cams"][:, 1] - y)))
    image = loc.model.images[sc["image_ids"][i]]
    path = Path(v.path) / "thumbs" / Path(image.name).name
    outside_root = False
    if area_id != getattr(request.app.state, "area_id", None):
        path = path.resolve()
        outside_root = not path.is_relative_to(navgraph.maps_root().resolve())
    if outside_root or not path.is_file():
        raise HTTPException(404, "photo not available: scan photos were not prepared for this map")
    # Arah depan kamera COLMAP (z) di dunia = baris ketiga cam_from_world, lalu diputar ke G.
    fwd = floorplan.to_building(
        image.cam_from_world().rotation.matrix()[2][None, :],
        {**loc.align["meter_from_model"], "scale": 1.0, "translation": [0, 0, 0]},
    )[0]
    heading = math.degrees(math.atan2(fwd[1], fwd[0]))
    return Response(
        path.read_bytes(), media_type="image/jpeg", headers={"X-Heading-Deg": f"{heading:.1f}"}
    )
