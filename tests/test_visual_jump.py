import math
import sys
from pathlib import Path

import h5py
import numpy as np
import pycolmap
from hloc.utils.io import names_to_pair

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "spike"))
import posed_sfm
import visual_jump


def _rodrigues(axis: np.ndarray, angle_rad: float) -> np.ndarray:
    k = axis / np.linalg.norm(axis)
    kx = np.array([[0.0, -k[2], k[1]], [k[2], 0.0, -k[0]], [-k[1], k[0], 0.0]])
    return np.eye(3) + math.sin(angle_rad) * kx + (1.0 - math.cos(angle_rad)) * (kx @ kx)


def _build_model_with_perturbation(
    tmp_path: Path,
    *,
    shift_from_6_m: float = 0.0,
    rotate_frame_6_deg: float = 0.0,
):
    """Bangun model pycolmap sintetis 12 foto beserta features.h5 dan matches.h5.

    Titik 3D di setiap separuh (0..5 dan 6..11) konsisten dengan pose peta separuhnya sendiri,
    sedangkan cocokan antara foto 5 dan 6 menghubungkan titik dinding yang sama.
    """
    rng = np.random.default_rng(42)
    wall_l = np.column_stack(
        [np.zeros(220), rng.uniform(0.0, 10.0, 220), rng.uniform(0.0, 3.0, 220)]
    )
    wall_r = np.column_stack(
        [np.full(220, 4.0), rng.uniform(0.0, 10.0, 220), rng.uniform(0.0, 3.0, 220)]
    )
    wall_end = np.column_stack(
        [rng.uniform(0.0, 4.0, 160), np.full(160, 10.0), rng.uniform(0.0, 3.0, 160)]
    )
    points3d = np.vstack([wall_l, wall_r, wall_end])

    width, height = 640, 480
    f_true, cx, cy = 500.0, 320.0, 240.0
    cam = pycolmap.Camera(
        model="SIMPLE_RADIAL",
        width=width,
        height=height,
        params=[f_true, cx, cy, 0.0],
        camera_id=1,
    )
    r_base = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]], dtype=np.float64)
    refs = [f"mapping/{i:06d}.jpg" for i in range(12)]

    true_poses: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    map_poses: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    kps_by_ref: dict[str, np.ndarray] = {}
    pt_idx_by_ref: dict[str, dict[int, int]] = {}

    shift_vec = np.array([shift_from_6_m, 0.0, 0.0], dtype=np.float64)
    r_extra = _rodrigues(np.array([0.0, 0.0, 1.0]), math.radians(rotate_frame_6_deg))

    for i, name in enumerate(refs):
        c_true = np.array(
            [2.0 + 0.3 * math.sin(i * 0.7), 0.45 * i, 1.5],
            dtype=np.float64,
        )
        r_true = r_base @ _rodrigues(np.array([0.0, 0.0, 1.0]), math.radians(12.0 * math.sin(i)))
        t_true = -r_true @ c_true
        true_poses[name] = (r_true, t_true)

        # Proyeksikan titik 3D nyata untuk membentuk fitur citra yang konsisten secara visual.
        cam_pts = (r_true @ points3d.T).T + t_true
        valid = cam_pts[:, 2] > 0.5
        uv = np.zeros((len(points3d), 2), dtype=np.float64)
        uv[valid, 0] = f_true * (cam_pts[valid, 0] / cam_pts[valid, 2]) + cx
        uv[valid, 1] = f_true * (cam_pts[valid, 1] / cam_pts[valid, 2]) + cy
        in_bounds = (
            valid
            & (uv[:, 0] >= 2.0)
            & (uv[:, 0] <= width - 2.0)
            & (uv[:, 1] >= 2.0)
            & (uv[:, 1] <= height - 2.0)
        )
        vis = np.where(in_bounds)[0]
        kps_by_ref[name] = (uv[vis] + rng.normal(0.0, 0.2, (len(vis), 2)) - 0.5).astype(np.float32)
        pt_idx_by_ref[name] = {int(pid): k for k, pid in enumerate(vis)}

        c_map = c_true + (shift_vec if i >= 6 else np.zeros(3))
        r_map = r_true @ r_extra.T if (rotate_frame_6_deg != 0.0 and i == 6) else r_true
        map_poses[name] = (r_map, -r_map @ c_map)

    model = posed_sfm._build_reference_model(refs, map_poses, cam)
    for idx, name in enumerate(refs, 1):
        uv_colmap = kps_by_ref[name].astype(np.float64) + 0.5
        model.images[idx].points2D = pycolmap.Point2DList(
            [pycolmap.Point2D([float(u), float(v)]) for u, v in uv_colmap]
        )

    # Titik 3D separuh 0..5 pada posisi asli, dan separuh 6..11 pada posisi bergeser.
    for pid in range(len(points3d)):
        obs_a = [
            (i + 1, pt_idx_by_ref[refs[i]][pid]) for i in range(6) if pid in pt_idx_by_ref[refs[i]]
        ]
        if len(obs_a) >= 2:
            track = pycolmap.Track(
                [pycolmap.TrackElement(img_id, kp_id) for img_id, kp_id in obs_a]
            )
            model.add_point3D(points3d[pid], track)

        obs_b = [
            (i + 1, pt_idx_by_ref[refs[i]][pid])
            for i in range(6, 12)
            if pid in pt_idx_by_ref[refs[i]]
        ]
        # Bila hanya foto 6 diputar, kecualikan foto 6 dari track agar titik 3D tetap akurat.
        if rotate_frame_6_deg != 0.0 and shift_from_6_m == 0.0:
            obs_b = [(img_id, kp_id) for img_id, kp_id in obs_b if img_id != 7]
        if len(obs_b) >= 2:
            track = pycolmap.Track(
                [pycolmap.TrackElement(img_id, kp_id) for img_id, kp_id in obs_b]
            )
            model.add_point3D(points3d[pid] + shift_vec, track)

    features_path = tmp_path / "features.h5"
    with h5py.File(features_path, "w") as f_h5:
        for name in refs:
            grp = f_h5.create_group(name)
            grp.create_dataset("keypoints", data=kps_by_ref[name])
            grp.create_dataset("image_size", data=np.array([width, height], dtype=np.int32))

    matches_path = tmp_path / "matches.h5"
    with h5py.File(matches_path, "w") as m_h5:
        for i in range(len(refs) - 1):
            a, b = refs[i], refs[i + 1]
            m0 = np.full(len(kps_by_ref[a]), -1, dtype=np.int32)
            scores = np.zeros(len(kps_by_ref[a]), dtype=np.float32)
            for pid, ia in pt_idx_by_ref[a].items():
                if pid in pt_idx_by_ref[b]:
                    m0[ia] = pt_idx_by_ref[b][pid]
                    scores[ia] = 1.0
            grp = m_h5.create_group(names_to_pair(a, b))
            grp.create_dataset("matches0", data=m0)
            grp.create_dataset("matching_scores0", data=scores)

    return model, features_path, matches_path, refs


def test_visual_jump_detects_2m_shift(tmp_path):
    model, feats, matches, refs = _build_model_with_perturbation(tmp_path, shift_from_6_m=2.0)

    res = visual_jump.check(model, feats, matches, refs, segments=None)

    assert res["measured"] >= 1
    assert res["max_position_m"] > 1.5
    assert len(res["jumps"]) == 1
    jump = res["jumps"][0]
    assert (jump["frame_a"], jump["frame_b"]) == ("000005.jpg", "000006.jpg")
    assert jump["position_m"] > 1.5
    assert jump["inliers"] >= visual_jump.MIN_JUMP_INLIERS


def test_visual_jump_ignores_small_0_3m_shift(tmp_path):
    model, feats, matches, refs = _build_model_with_perturbation(tmp_path, shift_from_6_m=0.3)

    res = visual_jump.check(model, feats, matches, refs, segments=None)

    assert res["measured"] >= 1
    assert res["jumps"] == []
    assert res["max_position_m"] < visual_jump.VISUAL_JUMP_M


def test_visual_jump_ignores_segment_boundary(tmp_path):
    model, feats, matches, refs = _build_model_with_perturbation(tmp_path, shift_from_6_m=2.0)
    segments = {name: (0 if i < 6 else 1) for i, name in enumerate(refs)}

    res = visual_jump.check(model, feats, matches, refs, segments=segments)

    assert res["jumps"] == []
    assert res["max_position_m"] < 0.2


def test_visual_jump_flags_15deg_rotation_outlier(tmp_path):
    model, feats, matches, refs = _build_model_with_perturbation(tmp_path, rotate_frame_6_deg=15.0)

    res = visual_jump.check(model, feats, matches, refs, segments=None)

    assert res["jumps"] == []
    assert res["max_rotation_deg"] > visual_jump.PHOTO_ROTATION_WARN_DEG
    assert res["rotation_outliers"]
    flagged_frames = {
        frame for item in res["rotation_outliers"] for frame in (item["frame_a"], item["frame_b"])
    }
    assert "000006.jpg" in flagged_frames
