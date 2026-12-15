"""Isi navigasi dalam kerangka M. Draf terpisah dari publikasi pengunjung."""

import math
from uuid import UUID

from fastapi import HTTPException

from server import nav_api, walkable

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
