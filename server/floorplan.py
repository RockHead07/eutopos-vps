"""Kerangka gedung G untuk halaman area: konversi dari model SfM dan peta 2D.

Rumus sama dengan Localizer.to_building: p_G = s * R(q_xyzw) * p + t dari align.json versi aktif.
"""

import io

import numpy as np
from PIL import Image


def _matrix(q_xyzw) -> np.ndarray:
    x, y, z, w = (float(v) for v in q_xyzw)
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def rotation_matrix(meter_from_model: dict) -> np.ndarray:
    """Matriks rotasi 3x3 dari kerangka model ke kerangka gedung G."""
    return _matrix(meter_from_model["rotation_xyzw"])


def to_building(xyz: np.ndarray, meter_from_model: dict) -> np.ndarray:
    """Titik N x 3 kerangka model ke G (meter menurut align.json)."""
    m = meter_from_model
    rot = rotation_matrix(m)
    return m["scale"] * (np.asarray(xyz, dtype=float) @ rot.T) + np.asarray(m["translation"])


def to_model(xyz_g: np.ndarray, meter_from_model: dict) -> np.ndarray:
    """Balikan eksak to_building: titik N x 3 kerangka gedung G ke kerangka model."""
    m = meter_from_model
    rot = rotation_matrix(m)
    shifted = np.asarray(xyz_g, dtype=float) - np.asarray(m["translation"], dtype=float)
    return (shifted / float(m["scale"])) @ rot


def render_floorplan(
    points_g: np.ndarray,
    cams_g: np.ndarray,
    res_m: float = 0.03,
    z_min: float = 0.2,
    z_max: float = 2.2,
) -> tuple[bytes, dict]:
    """Peta tampak atas: kerapatan titik setinggi dinding dan meja (lantai dan plafon dibuang).

    Piksel dari (x, y): px = int((x - origin_x) / res_m),
    py = height - 1 - int((y - origin_y) / res_m).
    """
    p = np.asarray(points_g, dtype=float).reshape(-1, 3)
    p = p[(p[:, 2] > z_min) & (p[:, 2] < z_max)]
    xy = np.vstack([p[:, :2], np.asarray(cams_g, dtype=float).reshape(-1, 3)[:, :2]])
    if len(xy) == 0:
        xy = np.zeros((1, 2))
    # Persentil memotong pencilan supaya satu titik nyasar tidak membesarkan kanvas.
    lo = np.percentile(xy, 1, axis=0) - 0.5
    hi = np.percentile(xy, 99, axis=0) + 0.5
    width, height = ((hi - lo) / res_m).astype(int) + 1
    grid = np.zeros((height, width))
    ix = ((p[:, 0] - lo[0]) / res_m).astype(int)
    iy = ((p[:, 1] - lo[1]) / res_m).astype(int)
    ok = (ix >= 0) & (ix < width) & (iy >= 0) & (iy < height)
    np.add.at(grid, (height - 1 - iy[ok], ix[ok]), 1)
    scale = np.log1p(grid.max()) or 1.0
    img = 255 - np.clip(np.log1p(grid) / scale * 255 * 1.6, 0, 255)
    buf = io.BytesIO()
    Image.fromarray(img.astype(np.uint8)).save(buf, "PNG")
    meta = {
        "origin_x": float(lo[0]),
        "origin_y": float(lo[1]),
        "res_m": res_m,
        "width": int(width),
        "height": int(height),
    }
    return buf.getvalue(), meta
