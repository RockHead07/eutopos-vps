"""Periksa rotasi loop visual sebelum gate, tanpa prior posisi atau verifikasi pose tetap."""

from pathlib import Path

import cv2
import h5py
import numpy as np
import posed_sfm
from hloc.utils.io import find_pair

LOOP_K = 5
LOOP_MIN_GAP_S = 30
LOOP_MIN_INLIERS = 120
LOOP_RANSAC_PX = 1.5
WORST_LIMIT = 20


def candidate_pairs(frames: dict, descriptors: dict, k: int = LOOP_K) -> list[tuple[str, str]]:
    """Top K per foto setelah penyaringan waktu. Urutan nama memecah seri."""
    names = sorted(frames.keys() & descriptors.keys())
    if len(names) < 2:
        return []
    vectors = np.stack([descriptors[n] for n in names]).astype(np.float32)
    norms = np.linalg.norm(vectors, axis=1)
    vectors /= np.maximum(norms[:, None], 1e-12)
    scores = vectors @ vectors.T
    times = np.array([frames[n]["t_ns"] for n in names])
    pairs = set()
    for i, name in enumerate(names):
        if not norms[i] > 0:
            continue
        eligible = np.flatnonzero((np.abs(times - times[i]) > LOOP_MIN_GAP_S * 1e9) & (norms > 0))
        for j in eligible[np.argsort(-scores[i, eligible], kind="stable")[:k]]:
            pairs.add(tuple(sorted((name, names[j]))))
    return sorted(pairs)


def _normalize(points, k):
    return (points - [k["cx"], k["cy"]]) / [k["fx"], k["fy"]]


def visual_rotation(a, b, ka, kb) -> tuple[np.ndarray, int] | None:
    """Rotasi kamera a ke b. Hitung inlier yang juga lolos uji kedalaman positif."""
    if len(a) < LOOP_MIN_INLIERS:
        return None
    x, y = _normalize(a, ka), _normalize(b, kb)
    focal = (ka["fx"] + ka["fy"] + kb["fx"] + kb["fy"]) / 4
    essential, mask = cv2.findEssentialMat(
        x,
        y,
        np.eye(3),
        method=cv2.USAC_MAGSAC,
        prob=0.999,
        threshold=LOOP_RANSAC_PX / focal,
        maxIters=1000,
    )
    if essential is None or essential.shape != (3, 3) or mask.sum() < LOOP_MIN_INLIERS:
        return None
    count, rotation, _, _ = cv2.recoverPose(essential, x, y, np.eye(3), mask=mask)
    return (rotation, count) if count >= LOOP_MIN_INLIERS else None


def rotation_errors(visual, q_a, q_b) -> tuple[float, float]:
    """Vektor rotasi galat berada di kamera a. Proyeksikan pada sumbu atas gedung."""
    a = posed_sfm.arcore_cam_from_world((0, 0, 0), q_a)[0]
    b = posed_sfm.arcore_cam_from_world((0, 0, 0), q_b)[0]
    delta = visual.T @ (b @ a.T)
    vector = np.degrees(cv2.Rodrigues(delta)[0].ravel())
    return float(np.linalg.norm(vector)), abs(float(vector @ a[:, 2]))


def _measure(pairs, frames, features_path, matches_path):
    errors = []
    missing = 0
    with h5py.File(features_path, "r") as features, h5py.File(matches_path, "r") as matches:
        # hloc menyimpan keypoint terhadap pusat piksel pertama. K memakai tepi piksel.
        points = {
            n: features[n]["keypoints"][:].astype(float) + 0.5
            for n in {name for pair in pairs for name in pair}
        }
        for a, b in pairs:
            try:
                pair, reverse = find_pair(matches, a, b)
            except ValueError:
                missing += 1
                continue
            indices = matches[pair]["matches0"][:]
            i = np.flatnonzero(indices >= 0)
            j = indices[i]
            if reverse:
                i, j = j, i
            fa, fb = frames[a], frames[b]
            result = visual_rotation(points[a][i], points[b][j], fa["K"], fb["K"])
            if result is None:
                continue
            rotation, count = result
            total, yaw = rotation_errors(rotation, fa["rotation_xyzw"], fb["rotation_xyzw"])
            errors.append(
                {"frame_a": a, "frame_b": b, "error_deg": total, "yaw_deg": yaw, "inliers": count}
            )
    return errors, missing


def check(frames: dict, global_path: Path, features_path: Path, matches_path: Path) -> dict:
    """Gunakan hanya foto peta sesi ini dan pasangan LightGlue yang sudah tersimpan."""
    timed = {
        n: f
        for n, f in frames.items()
        if isinstance(f.get("t_ns"), (int, float))
        and not isinstance(f["t_ns"], bool)
        and np.isfinite(f["t_ns"])
    }
    descriptors = {}
    if len(timed) > 1 and global_path.is_file():
        with h5py.File(global_path, "r") as glob:
            descriptors = {n: glob[n]["global_descriptor"][:] for n in timed if n in glob}
    pairs = candidate_pairs(timed, descriptors)
    errors, missing = _measure(pairs, timed, features_path, matches_path) if pairs else ([], 0)
    times = [timed[e[key]]["t_ns"] for e in errors for key in ("frame_a", "frame_b")]
    summary = {
        "candidates": len(pairs),
        "valid": len(errors),
        "missing_matches": missing,
        "insufficient_geometry": len(pairs) - missing - len(errors),
        "missing_timing": len(frames) - len(timed),
        "missing_descriptors": len(timed) - len(descriptors),
        "time_span_s": (max(times) - min(times)) / 1e9 if times else None,
        "worst_pairs": sorted(errors, key=lambda e: -e["yaw_deg"])[:WORST_LIMIT],
    }
    for key in ("error_deg", "yaw_deg"):
        values = [e[key] for e in errors]
        summary["median_" + key] = float(np.median(values)) if values else None
        summary["p90_" + key] = float(np.percentile(values, 90)) if values else None
    return summary
