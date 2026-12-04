"""Awan titik peta aktif dalam kerangka gedung G untuk editor Unity (GET /mapcloud).

Titik 3D dan pusat kamera model SfM diubah ke meter dengan align.json versi aktif, rumus yang sama
dengan Localizer.to_building: p_G = s * R(q_xyzw) * p + t. Tanpa identitas pengguna, sama seperti
/navgraph (Cloudflare Access service token di depan).
"""

import numpy as np
from fastapi import APIRouter, HTTPException, Request


def _matrix(q_xyzw) -> np.ndarray:
    x, y, z, w = (float(v) for v in q_xyzw)
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def to_building(xyz: np.ndarray, meter_from_model: dict) -> np.ndarray:
    """Titik N x 3 kerangka model ke G (meter)."""
    m = meter_from_model
    rot = _matrix(m["rotation_xyzw"])
    return m["scale"] * (np.asarray(xyz, dtype=float) @ rot.T) + np.asarray(m["translation"])


router = APIRouter()


@router.get("/mapcloud")
def get_mapcloud(request: Request) -> dict:
    st = request.app.state
    loc = getattr(st, "localizer", None)
    if loc is None:
        raise HTTPException(503, "no active map")
    align = loc.align
    if align is None:
        raise HTTPException(409, "map version not aligned")
    sim = align["meter_from_model"]
    pts = list(loc.model.points3D.values())
    xyz = to_building(np.array([p.xyz for p in pts]).reshape(-1, 3), sim).round(3)
    rgb = [[int(c) for c in p.color] for p in pts]
    centers = np.array([im.projection_center() for im in loc.model.images.values()])
    cams = to_building(centers.reshape(-1, 3), sim).round(3)
    return {
        "area_id": getattr(st, "area_id", None),
        "map_version": getattr(st, "map_version", None),
        "frame": "building",
        "units": "m",
        "points": [[*p, *c] for p, c in zip(xyz.tolist(), rgb, strict=True)],
        "cameras": cams.tolist(),
    }
