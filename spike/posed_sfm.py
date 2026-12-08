"""Konversi pose ARCore, penyaringan pasangan, dan rekonstruksi pose tetap (V4)."""

import math
from collections.abc import Sequence

import numpy as np

# Ambang konfigurasi V4 (hasil uji riset V1-V4, jangan disetel ulang diam-diam).
MAX_DZ_M = 1.8
SPATIAL_RADIUS_M = 3.0
SPATIAL_MAX_K = 10
PRIOR_SIGMA_M = 0.1
VERIFY_MAX_ERROR_PX = 4.0
BA_MAX_ITERATIONS = 300

# Tukar Y dan Z: Unity kidal Y-up -> kerangka gedung tangan kanan Z-up.
_S_UNITY_TO_BUILDING = np.array(
    [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0]], dtype=np.float64
)
# Kamera Unity (+Y atas) -> kamera COLMAP (+Y bawah).
_F_UNITY_CAM_TO_COLMAP = np.diag([1.0, -1.0, 1.0]).astype(np.float64)


def building_center(position: Sequence[float]) -> np.ndarray:
    """Ubah posisi Unity (x, y, z) ke pusat kamera di kerangka gedung (x, z, y)."""
    pos = np.asarray(position, dtype=np.float64)
    if pos.shape != (3,) or not np.isfinite(pos).all():
        raise ValueError("position harus berisi 3 angka berhingga")
    return _S_UNITY_TO_BUILDING @ pos


def _quat_xyzw_to_matrix(rotation_xyzw: Sequence[float]) -> np.ndarray:
    q = np.asarray(rotation_xyzw, dtype=np.float64)
    if q.shape != (4,) or not np.isfinite(q).all():
        raise ValueError("rotation_xyzw harus berisi 4 angka berhingga")
    norm = float(math.sqrt(float(np.dot(q, q))))
    if norm == 0.0:
        raise ValueError("rotation_xyzw tidak boleh kuaternion nol")
    x, y, z, w = (q / norm).tolist()
    return np.array(
        [
            [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
            [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
            [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
        ],
        dtype=np.float64,
    )


def arcore_cam_from_world(
    position: Sequence[float], rotation_xyzw: Sequence[float]
) -> tuple[np.ndarray, np.ndarray]:
    """Konversi pose ARCore/Unity (posisi, kuaternion xyzw) ke (R_cw, t_cw) COLMAP."""
    center = building_center(position)
    r_unity = _quat_xyzw_to_matrix(rotation_xyzw)
    r_cw = _F_UNITY_CAM_TO_COLMAP @ r_unity.T @ _S_UNITY_TO_BUILDING
    t_cw = -r_cw @ center
    return r_cw, t_cw


def pose_filter_pairs(
    pairs: list[tuple[str, str]],
    centers: dict[str, np.ndarray],
    max_dz: float = MAX_DZ_M,
    radius: float = SPATIAL_RADIUS_M,
    max_k: int = SPATIAL_MAX_K,
) -> tuple[list[tuple[str, str]], dict]:
    """Buang pasangan beda tinggi > max_dz, lalu tambah tetangga 3D <= radius per foto.

    Pasangan tak berarah, tanpa duplikat, tanpa pasangan dengan diri sendiri, dan tanpa
    penyaring jarak horizontal.
    """
    unique_input: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for a, b in pairs:
        if a == b:
            continue
        key = (a, b) if a < b else (b, a)
        if key not in seen:
            seen.add(key)
            unique_input.append(key)

    kept: list[tuple[str, str]] = []
    kept_set: set[tuple[str, str]] = set()
    dropped_height = 0
    for a, b in unique_input:
        if a in centers and b in centers and abs(float(centers[a][2] - centers[b][2])) > max_dz:
            dropped_height += 1
            continue
        kept.append((a, b))
        kept_set.add((a, b))

    names = sorted(centers)
    added_spatial = 0
    if names and max_k > 0 and radius >= 0:
        coords = np.array([centers[name] for name in names], dtype=np.float64)
        for i, name_i in enumerate(names):
            dists = np.linalg.norm(coords - coords[i], axis=1)
            dists[i] = np.inf
            within = np.where(dists <= radius)[0]
            if len(within) == 0:
                continue
            nearest = within[np.argsort(dists[within], kind="stable")][:max_k]
            for j in nearest:
                name_j = names[int(j)]
                key = (name_i, name_j) if name_i < name_j else (name_j, name_i)
                if key not in kept_set:
                    kept_set.add(key)
                    kept.append(key)
                    added_spatial += 1

    return kept, {
        "dropped_height": dropped_height,
        "added_spatial": added_spatial,
        "total": len(kept),
    }
