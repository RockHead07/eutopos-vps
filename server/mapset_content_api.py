"""API draf dan publikasi navigasi milik MapSet."""

from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError

from server import mapset_content as content
from server import uploads
from server.buildings_api import _admin_json
from server.db import MapSet

router = APIRouter(prefix="/api/map-sets/{group_id}")
WRITE = [Depends(_admin_json)]


@contextmanager
def _transaction(s, group_id, body, **options):
    try:
        with s.begin():
            yield content.lock_revision(s, group_id, body, **options)
    except content.Missing as exc:
        raise HTTPException(404, str(exc)) from exc
    except content.Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except IntegrityError as exc:
        raise HTTPException(409, "conflicting content") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/content")
def get_content(group_id: int, user: uploads.User, s: uploads.DB) -> dict:
    try:
        return content.read_content(s, content.group_for(s, group_id))
    except content.Missing as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/content/setup", dependencies=WRITE)
def setup_content(group_id: int, body: dict, user: uploads.User, s: uploads.DB) -> dict:
    with _transaction(s, group_id, body, setup=True) as group:
        return content.setup_content(s, group, body, user)


@router.post("/content/ops", dependencies=WRITE)
def change_content(group_id: int, body: dict, user: uploads.User, s: uploads.DB) -> dict:
    with _transaction(s, group_id, body) as group:
        return content.apply_ops(s, group, body, user)


@router.post("/content/check", dependencies=WRITE)
def check_content(group_id: int, body: dict, s: uploads.DB) -> dict:
    with _transaction(s, group_id, body, check=True) as group:
        blocking, warnings, _ = content.evaluate(s, group, body)
        return dict(blocking=blocking, warnings=warnings)


@router.post("/content/publish", dependencies=WRITE)
def publish_content(group_id: int, body: dict, user: uploads.User, s: uploads.DB):
    with _transaction(s, group_id, body, bump=False) as group:
        blocking, warnings, payload = content.evaluate(s, group, body, publish=True)
        if blocking:
            return JSONResponse(
                dict(detail="content cannot be published", blocking=blocking), status_code=409
            )
        return dict(publication=content.publish_content(s, group, payload, user), warnings=warnings)


@router.post("/content/revert", dependencies=WRITE)
def revert_content(group_id: int, body: dict, s: uploads.DB) -> dict:
    with _transaction(s, group_id, body, bump=False) as group:
        return {"publication": content.revert(s, group, body)}


@router.delete("/content", status_code=204, dependencies=WRITE)
def delete_content(group_id: int, body: dict, s: uploads.DB) -> None:
    with _transaction(s, group_id, body):
        content.clear_content(s, group_id)


class StairGuidanceIn(BaseModel):
    mode: Literal["text", "arrows"]


@router.put("/stair-guidance", dependencies=WRITE)
def set_stair_guidance(group_id: int, body: StairGuidanceIn, s: uploads.DB) -> dict:
    with s.begin():
        group = s.get(MapSet, group_id, with_for_update=True)
        if group is None:
            raise HTTPException(404, "map set not found")
        if not content.is_managed(s, group_id):
            raise HTTPException(409, "content not set up")
        group.stair_guidance = body.mode
    return {"stair_guidance": body.mode}
