"""Konten navigasi NavMesh per area untuk klien eutopos-mobile (spesifikasi 2026-10-21 bagian 5, 7).

Berkas <maps>/<area_id>/navcontent.json, kerangka gedung G (meter, tangan kanan, z ke atas, lantai
z = 0), diekspor dari editor Unity:
    {"schema": 1, "frame": "building", "units": "m",
     "agent": {"radius_m", "height_m", "step_height_m", "max_slope_deg"},
     "floor": {"vertices": [[x, y, z], ...], "triangles": [[i, j, k], ...]},
     "targets": [{"id", "name", "x", "y", "z"} atau {"id", "name", "at_point"}],
     "reference_points": [{"id", "x", "y"}, ...]}
Target terikat (at_point) mengambil posisinya dari titik ukur; posisinya tidak disimpan.
Per area, bukan per versi peta, sama seperti navgraph.json.
"""

import copy
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request

from server.navgraph import _number, _rows, maps_root

FILE_NAME = "navcontent.json"
SCHEMA = 1
AGENT_KEYS = ("radius_m", "height_m", "step_height_m", "max_slope_deg")


def content_path(root: Path, area_id: str) -> Path:
    if not area_id or area_id in (".", "..") or Path(area_id).name != area_id:
        raise ValueError(f"area_id tidak sah: {area_id!r}")
    return root / area_id / FILE_NAME


def _point_ids(points) -> set[str]:
    if not isinstance(points, list):
        raise ValueError("reference_points harus daftar")
    ids = set()
    for p in points:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str) or not p["id"]:
            raise ValueError(f"titik ukur tanpa id: {p!r}")
        if p["id"] in ids:
            raise ValueError(f"id titik ukur ganda: {p['id']}")
        for k in ("x", "y"):
            if not _number(p.get(k)):
                raise ValueError(f"titik ukur {p['id']}: {k} bukan angka")
        ids.add(p["id"])
    return ids


def _floor(floor) -> None:
    if not isinstance(floor, dict):
        raise ValueError("floor harus objek")
    verts, tris = floor.get("vertices"), floor.get("triangles")
    if not isinstance(verts, list) or not verts:
        raise ValueError("floor.vertices kosong")
    for i, v in enumerate(verts):
        if not (isinstance(v, list) and len(v) == 3 and all(_number(c) for c in v)):
            raise ValueError(f"floor.vertices {i}: harus 3 angka")
    if not isinstance(tris, list) or not tris:
        raise ValueError("floor.triangles kosong")
    for i, t in enumerate(tris):
        if not (isinstance(t, list) and len(t) == 3):
            raise ValueError(f"segitiga {i}: harus 3 indeks")
        for k in t:
            if isinstance(k, bool) or not isinstance(k, int) or not 0 <= k < len(verts):
                raise ValueError(f"segitiga {i}: indeks {k!r} di luar {len(verts)} titik")
        if len(set(t)) < 3:
            raise ValueError(f"segitiga {i}: titik sama")


def _targets(targets, point_ids: set[str]) -> None:
    if not isinstance(targets, list):
        raise ValueError("targets harus daftar")
    ids = set()
    for t in targets:
        if not isinstance(t, dict) or not isinstance(t.get("id"), str) or not t["id"]:
            raise ValueError(f"target tanpa id: {t!r}")
        tid = t["id"]
        if tid in ids:
            raise ValueError(f"id target ganda: {tid}")
        if not isinstance(t.get("name"), str) or not t["name"]:
            raise ValueError(f"target {tid}: name kosong")
        has_xyz = any(k in t for k in ("x", "y", "z"))
        if has_xyz == ("at_point" in t):
            raise ValueError(f"target {tid}: isi tepat salah satu dari x,y,z atau at_point")
        if has_xyz:
            for k in ("x", "y", "z"):
                if not _number(t.get(k)):
                    raise ValueError(f"target {tid}: {k} bukan angka")
        elif t["at_point"] not in point_ids:
            point = t["at_point"]
            raise ValueError(f"target {tid}: at_point {point!r} tidak ada di reference_points")
        ids.add(tid)


def validate(data) -> dict:
    """Periksa isi navcontent dan kembalikan apa adanya. ValueError menyebut kesalahan pertama."""
    if not isinstance(data, dict):
        raise ValueError("navcontent harus objek JSON")
    if data.get("schema") != SCHEMA:
        raise ValueError(f"schema harus {SCHEMA}")
    if data.get("frame") != "building":
        raise ValueError('frame harus "building"')
    if data.get("units") != "m":
        raise ValueError('units harus "m"')
    agent = data.get("agent")
    if not isinstance(agent, dict):
        raise ValueError("agent harus objek")
    for k in AGENT_KEYS:
        if not _number(agent.get(k)) or agent[k] <= 0:
            raise ValueError(f"agent.{k} harus angka positif")
    _floor(data.get("floor"))
    _targets(data.get("targets"), _point_ids(data.get("reference_points")))
    return data


def with_reference_points(content: dict, points_csv: Path) -> dict:
    """Salinan konten dengan reference_points dari lembar lapangan (pemiliknya CSV)."""
    points = []
    for i, r in enumerate(_rows(points_csv, ("point", "x_m", "y_m")), start=2):
        try:
            points.append({"id": r["point"], "x": float(r["x_m"]), "y": float(r["y_m"])})
        except ValueError as e:
            raise ValueError(f"{points_csv.name} baris {i} ({r['point']}): {e}") from e
    return validate({**copy.deepcopy(content), "reference_points": points})


router = APIRouter()


@router.get("/navcontent")
def get_navcontent(request: Request) -> dict:
    """Konten navigasi area aktif. Tanpa identitas pengguna, sama seperti /localize."""
    st = request.app.state
    area_id = getattr(st, "area_id", None)
    if area_id is None:
        raise HTTPException(503, "no active map")
    path = content_path(maps_root(), area_id)
    if not path.exists():
        raise HTTPException(404, f"no navcontent for area {area_id}")
    try:
        content = validate(json.loads(path.read_text(encoding="utf-8")))
    except ValueError as e:  # json.JSONDecodeError juga ValueError
        raise HTTPException(500, f"navcontent.json invalid: {e}") from e
    return {"area_id": area_id, "map_version": getattr(st, "map_version", None), "content": content}
