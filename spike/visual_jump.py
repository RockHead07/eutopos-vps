"""Deteksi lompatan posisi visual antar-foto berurutan pada peta berpose akhir.

Untuk setiap pasangan foto berurutan dalam satu segmen, ambil titik 3D dari foto pertama
yang cocok dengan foto kedua, hitung PnP foto kedua, lalu bandingkan dengan posenya di peta.
Lakukan dua arah dan ambil selisih posisi yang lebih kecil.
"""

import itertools
import math
from pathlib import Path, PurePosixPath

import h5py
import numpy as np
from hloc.utils.io import find_pair

# Ambang yang dipatok rencana (jangan disetel ulang diam-diam).
VISUAL_JUMP_M = 1.0
PHOTO_ROTATION_WARN_DEG = 10.0
MIN_JUMP_INLIERS = 30


def _basename(name: str) -> str:
    return PurePosixPath(name.replace("\\", "/")).name


def classify_measurements(
    measurements: list[dict],
    skipped: int,
    *,
    jump_m: float = VISUAL_JUMP_M,
    rotation_warn_deg: float = PHOTO_ROTATION_WARN_DEG,
) -> dict:
    """Klasifikasikan daftar hasil ukur pasangan menjadi lompatan dan anomali putaran."""
    max_pos = 0.0
    max_rot = 0.0
    jumps: list[dict] = []
    rotation_outliers: list[dict] = []

    for item in measurements:
        pos = float(item["position_m"])
        rot = float(item["rotation_deg"])
        if pos > max_pos:
            max_pos = pos
        if rot > max_rot:
            max_rot = rot
        entry = {
            "frame_a": _basename(str(item["frame_a"])),
            "frame_b": _basename(str(item["frame_b"])),
            "position_m": round(pos, 2),
            "rotation_deg": round(rot, 1),
            "inliers": int(item["inliers"]),
        }
        if pos > jump_m:
            jumps.append(entry)
        if rot > rotation_warn_deg:
            rotation_outliers.append(entry)

    return {
        "measured": len(measurements),
        "skipped": int(skipped),
        "max_position_m": round(max_pos, 2),
        "max_rotation_deg": round(max_rot, 1),
        "jumps": jumps,
        "rotation_outliers": rotation_outliers,
    }


def _check_direction(
    model,
    images: dict,
    kps: dict[str, np.ndarray],
    matches_h5,
    src_name: str,
    dst_name: str,
    min_inliers: int,
) -> tuple[float, float, int] | None:
    import pycolmap

    img_src = images.get(src_name)
    img_dst = images.get(dst_name)
    if img_src is None or img_dst is None or not img_dst.has_pose:
        return None
    if dst_name not in kps:
        return None
    try:
        pair, reverse = find_pair(matches_h5, src_name, dst_name)
    except ValueError:
        return None

    m0 = matches_h5[pair]["matches0"][:]
    valid = np.flatnonzero(m0 >= 0)
    idx_src, idx_dst = (valid, m0[valid]) if not reverse else (m0[valid], valid)
    pts2d = img_src.points2D
    n_pts2d = len(pts2d)
    corr = [
        (pts2d[int(i)].point3D_id, int(j))
        for i, j in zip(idx_src, idx_dst, strict=False)
        if int(i) < n_pts2d and pts2d[int(i)].has_point3D()
    ]
    if len(corr) < min_inliers:
        return None

    xyz = np.array([model.points3D[pid].xyz for pid, _ in corr], dtype=np.float64)
    uv = kps[dst_name][[j for _, j in corr]].astype(np.float64)
    cam = model.cameras[img_dst.camera_id]
    res = pycolmap.estimate_and_refine_absolute_pose(uv, xyz, cam)
    if res is None or int(res["num_inliers"]) < min_inliers:
        return None

    t_cw = res["cam_from_world"]
    est_center = np.asarray(t_cw.inverse().translation, dtype=np.float64)
    map_center = np.asarray(img_dst.projection_center(), dtype=np.float64)
    pos_diff = float(np.linalg.norm(est_center - map_center))

    r_est = np.asarray(t_cw.rotation.matrix(), dtype=np.float64)
    r_map = np.asarray(img_dst.cam_from_world().rotation.matrix(), dtype=np.float64)
    r_rel = r_est @ r_map.T
    rot_deg = math.degrees(math.acos(float(np.clip((np.trace(r_rel) - 1.0) / 2.0, -1.0, 1.0))))
    return pos_diff, rot_deg, int(res["num_inliers"])


def check(
    model,
    features: Path,
    matches: Path,
    refs: list[str],
    segments: dict[str, object] | None = None,
    *,
    min_inliers: int = MIN_JUMP_INLIERS,
) -> dict:
    """Ukur konsistensi posisi dan putaran tiap pasangan foto berurutan satu segmen."""
    if len(refs) < 2:
        return classify_measurements([], 0)

    images = {img.name: img for img in model.images.values()}
    measurements: list[dict] = []
    skipped = 0

    with (
        h5py.File(str(features), "r", libver="latest") as f_h5,
        h5py.File(str(matches), "r", libver="latest") as m_h5,
    ):
        # Konvensi hloc memakai pusat piksel pertama (0); COLMAP memakai tepi piksel (+0,5).
        kps = {
            name: f_h5[name]["keypoints"][:].astype(np.float64) + 0.5
            for name in refs
            if name in f_h5
        }
        for name_a, name_b in itertools.pairwise(refs):
            if (
                segments is not None
                and name_a in segments
                and name_b in segments
                and segments[name_a] != segments[name_b]
            ):
                continue

            fwd = _check_direction(model, images, kps, m_h5, name_a, name_b, min_inliers)
            bwd = _check_direction(model, images, kps, m_h5, name_b, name_a, min_inliers)
            candidates = [res for res in (fwd, bwd) if res is not None]
            if not candidates:
                skipped += 1
                continue

            pos_m, rot_deg, inliers = min(candidates, key=lambda item: item[0])
            measurements.append(
                {
                    "frame_a": name_a,
                    "frame_b": name_b,
                    "position_m": pos_m,
                    "rotation_deg": rot_deg,
                    "inliers": inliers,
                }
            )

    return classify_measurements(measurements, skipped)
