"""API draf dan publikasi navigasi milik MapSet."""

from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError

from server import mapset_content as content
from server import uploads
from server.buildings_api import _admin_json

router = APIRouter(prefix="/api/map-sets/{group_id}/content")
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


@router.get("")
def get_content(group_id: int, user: uploads.User, s: uploads.DB) -> dict:
    try:
        return content.read_content(s, content.group_for(s, group_id))
    except content.Missing as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/setup", dependencies=WRITE)
def setup_content(group_id: int, body: dict, user: uploads.User, s: uploads.DB) -> dict:
    with _transaction(s, group_id, body, setup=True) as group:
        return content.setup_content(s, group, body, user)


@router.post("/ops", dependencies=WRITE)
def change_content(group_id: int, body: dict, user: uploads.User, s: uploads.DB) -> dict:
    with _transaction(s, group_id, body) as group:
        return content.apply_ops(s, group, body, user)
