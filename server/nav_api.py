"""API editor navigasi 3D: objek navigasi, pengaturan bake, mesh GLB, check, dan simpan bake.

Spesifikasi `docs/specs/2026-11-29-editor-3d-bake-walkable-design.md` bagian 5, 6.1, 6.2, dan 7A.
Semua endpoint memakai gerbang `_aligned` dari `server/area_api.py`; penulisan memakai revisi
optimistik pada `AreaNav.nav_revision` dan hanya diizinkan untuk admin.
"""

import functools
import gzip
import math
from datetime import UTC, datetime
from pathlib import Path
from statistics import median
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from server import area_api, auth, navmesh, uploads, walkable
from server.db import AreaNav, NavBake, NavObject, PublishedGraph, iso_utc

router = APIRouter()

_SHAPES = frozenset({"plane", "box"})
_ROLES = frozenset({"walkable", "obstacle", "no_walk", "ignore", "none"})
_BOX_ONLY_ROLES = frozenset({"obstacle", "no_walk", "ignore"})
_SOURCES = frozenset({"scan", "mesh"})
_PARAM_RANGES: dict[str, tuple[float, float]] = {
    "agent_radius_m": (0.05, 1.0),
    "agent_height_m": (0.5, 2.5),
    "step_height_m": (0.0, 0.5),
    "max_slope_deg": (0.0, 60.0),
    "cell_height_m": (0.01, 0.2),
}


class NavObjectIn(BaseModel):
    # Bidang numerik divalidasi manual agar NaN/Inf menghasilkan 422 rapi, bukan 500 dari Pydantic.
    revision: Any
    name: Any
    shape: Any
    role: Any
    occluder: Any = False
    center: Any
    size: Any
    yaw_deg: Any


class NavObjectPatch(BaseModel):
    revision: Any
    name: Any = None
    shape: Any = None
    role: Any = None
    occluder: Any = None
    center: Any = None
    size: Any = None
    yaw_deg: Any = None


class NavSettingsPatch(BaseModel):
    revision: Any
    source: Any = None
    floor_z_override: Any = None
    params: Any = None


class CheckIn(BaseModel):
    grid: Any


class BakeIn(BaseModel):
    grid: Any
    revision: Any
    mesh_sha256: Any
    settings: Any
    recast_version: Any
    floor_z: Any


def _is_finite_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _check_revision_int(val: Any) -> int:
    if not isinstance(val, int) or isinstance(val, bool) or val < 0:
        raise HTTPException(422, "revision must be a non-negative integer")
    return val


def _validate_object_fields(data: dict[str, Any]) -> dict[str, Any]:
    name = data.get("name")
    if not isinstance(name, str):
        raise HTTPException(422, "name must be a string")
    name = name.strip()
    if not 1 <= len(name) <= 80:
        raise HTTPException(422, "name must be 1 to 80 characters")

    shape = data.get("shape")
    if shape not in _SHAPES:
        raise HTTPException(422, "shape must be plane or box")

    role = data.get("role")
    if role not in _ROLES:
        raise HTTPException(422, "invalid role")
    if role == "walkable" and shape != "plane":
        raise HTTPException(422, "walkable role is only allowed for plane")
    if role in _BOX_ONLY_ROLES and shape != "box":
        raise HTTPException(422, f"{role} role is only allowed for box")

    occluder = data.get("occluder", False)
    if not isinstance(occluder, bool):
        raise HTTPException(422, "occluder must be a boolean")

    center = data.get("center")
    if (
        not isinstance(center, list)
        or len(center) != 3
        or not all(_is_finite_number(v) for v in center)
    ):
        raise HTTPException(422, "center must be 3 finite numbers")
    cx, cy, cz = float(center[0]), float(center[1]), float(center[2])

    size = data.get("size")
    if not isinstance(size, list) or len(size) != 3 or not all(_is_finite_number(v) for v in size):
        raise HTTPException(422, "size must be 3 finite numbers")
    sx, sy, sz = float(size[0]), float(size[1]), float(size[2])
    if not (0.0 < sx <= 100.0 and 0.0 < sy <= 100.0):
        raise HTTPException(422, "size x and y must be > 0 and <= 100")
    if shape == "box":
        if not (0.0 < sz <= 20.0):
            raise HTTPException(422, "box size z must be > 0 and <= 20")
    elif sz != 0.0:
        raise HTTPException(422, "plane size z must be 0")

    yaw_deg = data.get("yaw_deg")
    if not _is_finite_number(yaw_deg) or not (-360.0 <= float(yaw_deg) <= 360.0):
        raise HTTPException(422, "yaw_deg must be between -360 and 360")

    return {
        "name": name,
        "shape": shape,
        "role": role,
        "occluder": occluder,
        "cx": cx,
        "cy": cy,
        "cz": cz,
        "sx": sx,
        "sy": sy,
        "sz": sz,
        "yaw_deg": float(yaw_deg),
    }


def _obj_dict(obj: NavObject) -> dict[str, Any]:
    return {
        "id": obj.id,
        "name": obj.name,
        "shape": obj.shape,
        "role": obj.role,
        "occluder": obj.occluder,
        "center": [obj.cx, obj.cy, obj.cz],
        "size": [obj.sx, obj.sy, obj.sz],
        "yaw_deg": obj.yaw_deg,
    }


def _bump_revision(s: Session, area_id: str, expected_revision: int) -> int:
    """Naikkan nav_revision secara atomik lewat UPDATE bersyarat dalam transaksi yang sama."""
    if s.get(AreaNav, area_id) is None:
        s.add(AreaNav(area_id=area_id))
        try:
            s.flush()
        except IntegrityError as e:
            s.rollback()
            raise HTTPException(409, "stale revision") from e
    res = s.execute(
        update(AreaNav)
        .where(AreaNav.area_id == area_id, AreaNav.nav_revision == expected_revision)
        .values(nav_revision=AreaNav.nav_revision + 1)
    )
    if res.rowcount != 1:
        s.rollback()
        raise HTTPException(409, "stale revision")
    return expected_revision + 1


def _params(nav: AreaNav) -> dict[str, float]:
    """Parameter bake yang berlaku untuk area (satu sumber untuk respons dan metadata bake)."""
    return {
        "agent_radius_m": nav.agent_radius_m,
        "agent_height_m": nav.agent_height_m,
        "step_height_m": nav.step_height_m,
        "max_slope_deg": nav.max_slope_deg,
        "cell_height_m": nav.cell_height_m,
    }


def _settings_dict(
    nav: AreaNav, grid: walkable.Grid, mesh_file: Path | None, camera_z_median: float | None
) -> dict[str, Any]:
    return {
        "source": nav.walkable_source,
        "revision": nav.nav_revision,
        "floor_z_override": nav.floor_z_override,
        "camera_z_median": camera_z_median,
        "params": _params(nav),
        "grid": {
            "origin": [grid.origin[0], grid.origin[1]],
            "cell_m": grid.cell_m,
            "width": grid.width,
            "height": grid.height,
        },
        "mesh": {
            "available": mesh_file is not None,
            "sha256": area_api.mesh_sha(mesh_file) if mesh_file is not None else None,
        },
    }


def _camera_z_median(area_id: str, loc) -> float | None:
    cams = area_api._scene(area_id, loc)["cams"]
    return round(float(median(cams[:, 2])), 4) if len(cams) else None


def _get_object(s: Session, area_id: str, oid: int) -> NavObject:
    obj = s.get(NavObject, oid)
    if obj is None or obj.area_id != area_id:
        raise HTTPException(404, "navigation object not found")
    return obj


@router.get("/api/areas/{area_id}/nav-objects")
def list_nav_objects(area_id: str, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    area_api._aligned(request, s, area_id)
    rows = s.exec(
        select(NavObject).where(NavObject.area_id == area_id).order_by(NavObject.id)
    ).all()
    nav = s.get(AreaNav, area_id)
    return {
        "objects": [_obj_dict(o) for o in rows],
        "revision": nav.nav_revision if nav is not None else 0,
    }


@router.post("/api/areas/{area_id}/nav-objects", status_code=201)
def create_nav_object(
    area_id: str, body: NavObjectIn, request: Request, user: uploads.User, s: uploads.DB
) -> dict:
    area_api._write_content(request, user, s, area_id)
    area_api._aligned(request, s, area_id)
    rev = _check_revision_int(body.revision)
    fields = _validate_object_fields(body.model_dump())
    new_rev = _bump_revision(s, area_id, rev)
    obj = NavObject(area_id=area_id, created_by=user, **fields)
    s.add(obj)
    s.commit()
    s.refresh(obj)
    return {"object": _obj_dict(obj), "revision": new_rev}


@router.patch("/api/areas/{area_id}/nav-objects/{oid}")
def patch_nav_object(
    area_id: str,
    oid: int,
    body: NavObjectPatch,
    request: Request,
    user: uploads.User,
    s: uploads.DB,
) -> dict:
    area_api._write_content(request, user, s, area_id)
    area_api._aligned(request, s, area_id)
    rev = _check_revision_int(body.revision)
    obj = _get_object(s, area_id, oid)
    merged = _obj_dict(obj)
    patch_data = body.model_dump(include=body.model_fields_set - {"revision"})
    merged.update(patch_data)
    fields = _validate_object_fields(merged)
    new_rev = _bump_revision(s, area_id, rev)
    for k, v in fields.items():
        setattr(obj, k, v)
    obj.updated_at = datetime.now(UTC)
    s.add(obj)
    s.commit()
    s.refresh(obj)
    return {"object": _obj_dict(obj), "revision": new_rev}


@router.delete("/api/areas/{area_id}/nav-objects/{oid}")
def delete_nav_object(
    area_id: str,
    oid: int,
    revision: int,
    request: Request,
    user: uploads.User,
    s: uploads.DB,
) -> dict:
    if not auth.is_admin(user):
        raise HTTPException(403, "only admins can change navigation objects")
    from server.mapset_content import require_unmanaged

    require_unmanaged(s, area_id)
    area_api._aligned(request, s, area_id)
    rev = _check_revision_int(revision)
    obj = _get_object(s, area_id, oid)
    new_rev = _bump_revision(s, area_id, rev)
    s.delete(obj)
    s.commit()
    return {"revision": new_rev}


@router.get("/api/areas/{area_id}/nav-settings")
def get_nav_settings(area_id: str, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    loc = area_api._aligned(request, s, area_id)
    grid = area_api.expected_grid(area_id, loc)
    mesh_file = area_api.active_mesh(request, s, area_id, version_id=loc.version_id)
    nav = s.get(AreaNav, area_id) or AreaNav(area_id=area_id)
    return _settings_dict(nav, grid, mesh_file, _camera_z_median(area_id, loc))


@router.patch("/api/areas/{area_id}/nav-settings")
def patch_nav_settings(
    area_id: str, body: NavSettingsPatch, request: Request, user: uploads.User, s: uploads.DB
) -> dict:
    area_api._write_content(request, user, s, area_id)
    loc = area_api._aligned(request, s, area_id)
    rev = _check_revision_int(body.revision)
    fields_set = body.model_fields_set

    new_source = None
    if "source" in fields_set:
        if body.source not in _SOURCES:
            raise HTTPException(422, "source must be scan or mesh")
        new_source = body.source

    has_floor_override = "floor_z_override" in fields_set
    new_floor_override = None
    if has_floor_override:
        if body.floor_z_override is not None:
            if not _is_finite_number(body.floor_z_override):
                raise HTTPException(422, "floor_z_override must be a finite number or null")
            new_floor_override = float(body.floor_z_override)

    new_params: dict[str, float] = {}
    if "params" in fields_set:
        if not isinstance(body.params, dict):
            raise HTTPException(422, "params must be an object")
        for key, val in body.params.items():
            if key not in _PARAM_RANGES:
                raise HTTPException(422, f"unknown param: {key}")
            lo, hi = _PARAM_RANGES[key]
            if not _is_finite_number(val) or not (lo <= float(val) <= hi):
                raise HTTPException(422, f"{key} must be between {lo} and {hi}")
            new_params[key] = float(val)

    grid = area_api.expected_grid(area_id, loc)
    mesh_file = area_api.active_mesh(request, s, area_id, version_id=loc.version_id)
    if new_source == "mesh" and mesh_file is None:
        raise HTTPException(409, "no mesh for the active version")

    _bump_revision(s, area_id, rev)
    nav = s.get(AreaNav, area_id)
    s.refresh(nav)
    if new_source is not None:
        nav.walkable_source = new_source
    if has_floor_override:
        nav.floor_z_override = new_floor_override
    for key, val in new_params.items():
        setattr(nav, key, val)
    s.add(nav)
    s.commit()
    s.refresh(nav)
    return _settings_dict(nav, grid, mesh_file, _camera_z_median(area_id, loc))


def _accepts_gzip(request: Request) -> bool:
    header = request.headers.get("accept-encoding", "")
    for part in header.split(","):
        tokens = [p.strip().lower() for p in part.split(";") if p.strip()]
        if not tokens or tokens[0] != "gzip":
            continue
        q = 1.0
        for param in tokens[1:]:
            if param.startswith("q="):
                try:
                    q = float(param[2:])
                except ValueError:
                    q = 0.0
        if q > 0:
            return True
    return False


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    for raw in if_none_match.split(","):
        tag = raw.strip()
        if tag == "*" or tag == etag or tag == f"W/{etag}":
            return True
    return False


# Dua entri (sekitar 8 MB per mesh): kompresi sekali per isi berkas. lru_cache aman antar-thread,
# penting karena endpoint ini berjalan di threadpool. sha ikut kunci, jadi berkas baru = entri baru.
@functools.lru_cache(maxsize=2)
def _mesh_gzip_bytes(path: str, sha: str) -> bytes:
    """Kompresi gzip berkas mesh di memori (cache terbatas per jalur dan sha)."""
    return gzip.compress(Path(path).read_bytes(), compresslevel=6, mtime=0)


@router.get("/api/areas/{area_id}/mesh.glb")
def get_mesh_glb(
    area_id: str,
    request: Request,
    user: uploads.User,
    s: uploads.DB,
    sha: str | None = None,
) -> Response:
    loc = area_api._aligned(request, s, area_id)
    mesh_file = area_api.active_mesh(request, s, area_id, version_id=loc.version_id)
    if mesh_file is None:
        raise HTTPException(404, "mesh not available")
    return mesh_response(mesh_file, request, sha)


def mesh_response(mesh_file: Path, request: Request, sha: str | None) -> Response:
    """Sajikan GLB yang sudah diotorisasi pemanggil."""
    current_sha = area_api.mesh_sha(mesh_file)
    size = mesh_file.stat().st_size
    etag = f'"{current_sha}"'
    cache_control = "private, max-age=31536000, immutable" if sha == current_sha else "no-cache"
    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(
            status_code=304,
            headers={
                "ETag": etag,
                "Cache-Control": cache_control,
                "Vary": "Accept-Encoding",
            },
        )
    headers = {
        "ETag": etag,
        "Cache-Control": cache_control,
        "X-Mesh-Sha256": current_sha,
        "X-Mesh-Size": str(size),
        "Vary": "Accept-Encoding",
    }
    if _accepts_gzip(request):
        return Response(
            content=_mesh_gzip_bytes(str(mesh_file), current_sha),
            media_type="model/gltf-binary",
            headers={**headers, "Content-Encoding": "gzip"},
        )
    return FileResponse(
        mesh_file,
        media_type="model/gltf-binary",
        headers=headers,
    )


@router.post("/api/areas/{area_id}/walkable/check")
def check_walkable(
    area_id: str, body: CheckIn, request: Request, user: uploads.User, s: uploads.DB
) -> dict:
    loc = area_api._aligned(request, s, area_id)
    expected = area_api.expected_grid(area_id, loc)
    try:
        grid = navmesh.validate_bake(body.grid, expected)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    issues = walkable.room_issues(grid, area_api._rooms(s, area_id))
    return {
        "warnings": walkable.room_warning_messages(issues),
        "room_issues": issues,
        "islands": navmesh.islands(grid),
    }


@router.get("/api/areas/{area_id}/nav-published")
def get_nav_published(area_id: str, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    area_api._aligned(request, s, area_id)
    row = s.get(PublishedGraph, area_id)
    return {
        "walkable": (
            {key: value for key, value in row.walkable.items() if key != "targets"}
            if row is not None and row.walkable is not None
            else None
        ),
        "published_at": iso_utc(row.published_at) if row is not None else None,
    }


@router.put("/api/areas/{area_id}/bake")
def put_bake(
    area_id: str, body: BakeIn, request: Request, user: uploads.User, s: uploads.DB
) -> dict:
    area_api._write_content(request, user, s, area_id)
    loc = area_api._aligned(request, s, area_id)

    mesh_file = area_api.active_mesh(request, s, area_id, version_id=loc.version_id)
    if mesh_file is None:
        raise HTTPException(409, "no mesh for the active version")
    current_sha = area_api.mesh_sha(mesh_file)
    if body.mesh_sha256 != current_sha:
        raise HTTPException(409, "mesh changed: bake again")

    nav = s.get(AreaNav, area_id)
    current_rev = nav.nav_revision if nav is not None else 0
    if (
        not isinstance(body.revision, int)
        or isinstance(body.revision, bool)
        or body.revision != current_rev
    ):
        raise HTTPException(409, "stale revision")

    expected = area_api.expected_grid(area_id, loc)
    try:
        grid = navmesh.validate_bake(body.grid, expected)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e

    if not _is_finite_number(body.floor_z):
        raise HTTPException(422, "floor_z must be a finite number")
    if not isinstance(body.recast_version, str) or not body.recast_version.strip():
        raise HTTPException(422, "recast_version must be a non-empty string")
    if not isinstance(body.settings, dict):
        raise HTTPException(422, "settings must be an object")

    # Metadata dari parameter area yang berlaku, bukan kiriman klien (settings hanya divalidasi).
    params = _params(nav if nav is not None else AreaNav(area_id=area_id))
    now = datetime.now(UTC)
    encoded_grid = walkable.encode(grid)
    row = s.get(NavBake, area_id)
    if row is None:
        row = NavBake(
            area_id=area_id,
            grid=encoded_grid,
            nav_revision=current_rev,
            mesh_sha256=current_sha,
            settings=params,
            recast_version=body.recast_version.strip(),
            floor_z=float(body.floor_z),
            baked_by=user,
            baked_at=now,
        )
    else:
        row.grid = encoded_grid
        row.nav_revision = current_rev
        row.mesh_sha256 = current_sha
        row.settings = params
        row.recast_version = body.recast_version.strip()
        row.floor_z = float(body.floor_z)
        row.baked_by = user
        row.baked_at = now
    s.add(row)
    s.commit()
    s.refresh(row)
    return {
        "baked_at": iso_utc(row.baked_at),
        "warnings": walkable.room_warnings(grid, area_api._rooms(s, area_id)),
        "islands": navmesh.islands(grid),
    }
