"""Rute navigasi MapSet v2: grid gabungan per lantai dan mesh penghalang per anggota."""

import hashlib
import json
import logging
import math
from collections.abc import Sequence
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlmodel import Session

from server import area_api, mapset_grid, mapset_localize, nav_api, navgraph, occluder, walkable
from server.contract import MAPSET_CONTRACT_VERSION
from server.db import DB, MapVersion, NavBake, PublishedGraph
from server.mapset_grid import NavMember
from server.mapset_serving import MemberPlan, ServedSet

log = logging.getLogger("eutopos")
router = APIRouter(prefix="/v2")


def _clean_zero(value: float) -> float:
    return 0.0 if value == 0.0 else value


def _finite_number(value) -> bool:
    try:
        return (
            isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        )
    except OverflowError:
        return False


def _decode_targets(raw) -> tuple[dict, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise TypeError("targets must be a list")
    out: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            raise TypeError("target must be a dict")
        if not isinstance(item.get("name"), str):
            raise ValueError("target name must be a string")
        if not _finite_number(item.get("x")) or not _finite_number(item.get("y")):
            raise ValueError("target coordinates must be finite")
        out.append(item)
    return tuple(out)


def _decode_walkable(payload) -> tuple[walkable.Grid, tuple[dict, ...]]:
    if not isinstance(payload, dict):
        raise TypeError("walkable must be a dict")
    grid = walkable.decode(payload)
    if (
        grid.width <= 0
        or grid.height <= 0
        or not _finite_number(grid.cell_m)
        or grid.cell_m <= 0
        or not _finite_number(grid.origin[0])
        or not _finite_number(grid.origin[1])
    ):
        raise ValueError("walkable metadata invalid")
    return grid, _decode_targets(payload.get("targets"))


def load_members(s: Session, plans: Sequence[MemberPlan]) -> tuple[list[NavMember], list[dict]]:
    """Muat grid terbit dan floor_z tiap anggota yang dilayani, plus alasan yang dilewati."""
    routable: list[NavMember] = []
    issues: list[dict] = []
    for plan in plans:
        area_id = plan.area_id
        pub = s.get(PublishedGraph, area_id)
        if pub is None or pub.walkable is None:
            issues.append({"kind": "no_walkable", "area_id": area_id})
            continue
        try:
            grid, targets = _decode_walkable(pub.walkable)
        except (LookupError, TypeError, ValueError, OverflowError):
            issues.append({"kind": "invalid_walkable", "area_id": area_id})
            continue
        if not grid.cells.any():
            issues.append({"kind": "no_walkable", "area_id": area_id})
            continue
        bake = s.get(NavBake, area_id)
        if bake is None or not _finite_number(bake.floor_z):
            issues.append({"kind": "no_floor_z", "area_id": area_id})
            continue
        routable.append(
            NavMember(
                area_id=area_id,
                pose=plan.pose,
                floor_z=float(bake.floor_z),
                grid=grid,
                targets=targets,
            )
        )
    return routable, issues


def _member_floor_z_m(s: Session, plan) -> float | None:
    bake = s.get(NavBake, plan.area_id)
    if bake is None or not _finite_number(bake.floor_z):
        return None
    return _clean_zero(round(plan.pose.tz + float(bake.floor_z), 6))


def nav_payload(s: Session, slug: str, set_revision: str, plans: Sequence[MemberPlan]) -> dict:
    """Grid gabungan per lantai, daftar anggota, dan isu navigasi dalam kerangka M."""
    # ponytail: tanpa cache hasil; dua grid nyata (281 x 269 sel) digabung dan diperiksa dalam
    # kurang dari 0,1 detik. Tambah cache hanya jika jumlah anggota atau ukuran grid membesar.
    routable, top_issues = load_members(s, plans)
    plans_by_area = {p.area_id: p for p in plans}
    floor_id_by_area: dict[str, str] = {}
    floors: list[dict] = []

    for floor_members in mapset_grid.group_floors(routable):
        first = floor_members[0]
        first_plan = plans_by_area[first.area_id]
        floor_id = first.area_id
        for member in floor_members:
            floor_id_by_area[member.area_id] = floor_id
        targets = [t for member in floor_members for t in mapset_grid.targets_in_set(member)]
        try:
            grid, masks = mapset_grid.merge_grids(floor_members)
        except ValueError:
            walkable_payload = None
            issues = [{"kind": "grid_too_large"}]
        else:
            walkable_payload = {**walkable.encode(grid), "targets": targets}
            issues = mapset_grid.floor_issues(grid, masks, floor_members, targets)
        floors.append(
            {
                "floor_id": floor_id,
                "label": first_plan.label,
                "floor_z": _clean_zero(round(first.floor_z_m, 6)),
                "area_ids": [member.area_id for member in floor_members],
                "walkable": walkable_payload,
                "issues": issues,
            }
        )

    members_out: list[dict] = []
    for plan in plans:
        floor_z = _member_floor_z_m(s, plan)
        has_occluder = (
            floor_z is not None
            and area_api.version_mesh(s.get(MapVersion, plan.version_id), check_root=False)
            is not None
        )
        pose = plan.pose
        members_out.append(
            {
                "area_id": plan.area_id,
                "label": plan.label,
                "map_version": plan.map_version,
                "floor_id": floor_id_by_area.get(plan.area_id),
                "floor_z": floor_z,
                "pose": {
                    "tx": _clean_zero(float(pose.tx)),
                    "ty": _clean_zero(float(pose.ty)),
                    "tz": _clean_zero(float(pose.tz)),
                    "yaw_deg": _clean_zero(float(pose.yaw_deg)),
                },
                "occluder": has_occluder,
            }
        )

    body = {
        "contract_version": MAPSET_CONTRACT_VERSION,
        "map_set": slug,
        "map_set_revision": set_revision,
        "floors": floors,
        "members": members_out,
        "issues": top_issues,
    }
    revision = hashlib.sha256(json.dumps(body, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    return {
        "contract_version": MAPSET_CONTRACT_VERSION,
        "map_set": slug,
        "map_set_revision": set_revision,
        "revision": revision,
        "floors": floors,
        "members": members_out,
        "issues": top_issues,
    }


@router.get("/nav")
def get_nav(
    request: Request,
    served: Annotated[ServedSet, Depends(mapset_localize._ready)],
    s: DB,
) -> Response:
    payload = nav_payload(s, served.plan.slug, served.revision, [m.plan for m in served.members])
    etag = f'"{payload["revision"]}"'
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if nav_api._etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)
    return JSONResponse(payload, headers=headers)


@router.get("/occluder.bin")
def get_occluder(
    area_id: str,
    request: Request,
    served: Annotated[ServedSet, Depends(mapset_localize._ready)],
    s: DB,
) -> Response:
    """EOCC milik satu anggota MapSet dalam kerangka G anggota tersebut."""
    member = next((m for m in served.members if m.plan.area_id == area_id), None)
    if member is None:
        raise HTTPException(404, "area is not a served map set member")
    path = area_api.version_mesh(s.get(MapVersion, member.plan.version_id), check_root=False)
    try:
        payload = occluder.occluder_for_mesh(s, area_id, path)
    except (OSError, ValueError):
        log.warning("mesh penghalang anggota %s tidak tersedia", area_id, exc_info=True)
        payload = None
    return navgraph.occluder_response(request, payload)
