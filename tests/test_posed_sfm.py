import json
import math
import sys
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "spike"))
import posed_sfm


def test_identity_pose_looks_north_and_down_is_down():
    pos = (1.0, 2.0, 3.0)
    center = posed_sfm.building_center(pos)
    np.testing.assert_allclose(center, [1.0, 3.0, 2.0])

    r_cw, t_cw = posed_sfm.arcore_cam_from_world(pos, (0.0, 0.0, 0.0, 1.0))
    np.testing.assert_allclose(-r_cw.T @ t_cw, center, atol=1e-12)
    np.testing.assert_allclose(r_cw.T @ np.array([0.0, 0.0, 1.0]), [0.0, 1.0, 0.0], atol=1e-12)
    np.testing.assert_allclose(r_cw.T @ np.array([0.0, 1.0, 0.0]), [0.0, 0.0, -1.0], atol=1e-12)
    assert np.linalg.det(r_cw) == pytest.approx(1.0)


def test_yaw_90_about_unity_up():
    s = math.sin(math.pi / 4.0)
    c = math.cos(math.pi / 4.0)
    r_cw, _ = posed_sfm.arcore_cam_from_world((0.0, 0.0, 0.0), (0.0, s, 0.0, c))
    np.testing.assert_allclose(r_cw.T @ np.array([0.0, 0.0, 1.0]), [1.0, 0.0, 0.0], atol=1e-12)


def test_pose_filter_pairs_drops_height_then_adds_spatial():
    centers = {
        "a": np.array([0.0, 0.0, 0.0]),
        "b": np.array([1.0, 0.0, 0.0]),
        "c": np.array([0.0, 0.0, 4.0]),
        "d": np.array([10.0, 0.0, 0.0]),
        "e": np.array([20.0, 0.0, 0.0]),
    }
    filtered, stats = posed_sfm.pose_filter_pairs([("a", "c"), ("a", "d")], centers)
    normalized = {tuple(sorted(pair)) for pair in filtered}

    assert ("a", "b") in normalized
    assert ("a", "c") not in normalized
    assert ("a", "d") in normalized
    assert stats["dropped_height"] == 1
    assert stats["added_spatial"] >= 1
    assert stats["total"] == len(filtered)


def test_pose_filter_pairs_caps_spatial_neighbours():
    # 15 foto tersusun simetris pada lingkaran berdiameter 1 m (semua jarak berpasangan <= 1 m).
    n = 15
    centers = {
        f"f{i:02d}": np.array(
            [0.5 * math.cos(2 * math.pi * i / n), 0.5 * math.sin(2 * math.pi * i / n), 0.0]
        )
        for i in range(n)
    }
    filtered, stats = posed_sfm.pose_filter_pairs([], centers)

    canonical = {tuple(sorted(pair)) for pair in filtered}
    assert len(canonical) == len(filtered)
    assert all(a != b for a, b in filtered)

    degree = Counter()
    for a, b in filtered:
        degree[a] += 1
        degree[b] += 1
    assert all(count <= posed_sfm.SPATIAL_MAX_K for count in degree.values())
    assert stats["added_spatial"] == len(filtered)
    assert stats["total"] == len(filtered)


def _rodrigues(axis: np.ndarray, angle_rad: float) -> np.ndarray:
    k = axis / np.linalg.norm(axis)
    kx = np.array([[0.0, -k[2], k[1]], [k[2], 0.0, -k[0]], [-k[1], k[0], 0.0]])
    return np.eye(3) + math.sin(angle_rad) * kx + (1.0 - math.cos(angle_rad)) * (kx @ kx)


def _build_synthetic_corridor(
    tmp_path: Path, extra_inconsistent: int = 0, rot_noise_deg: float = 1.0
):
    import h5py
    import pycolmap
    from hloc.utils.io import names_to_pair

    rng = np.random.default_rng(0)
    # Dua dinding sejajar (x=0, x=4) dan dinding ujung (y=10) agar titik tersebar penuh di citra.
    n_per_wall = 250
    wall_l = np.column_stack(
        [
            np.zeros(n_per_wall),
            rng.uniform(0.0, 10.0, n_per_wall),
            rng.uniform(0.0, 3.0, n_per_wall),
        ]
    )
    wall_r = np.column_stack(
        [
            np.full(n_per_wall, 4.0),
            rng.uniform(0.0, 10.0, n_per_wall),
            rng.uniform(0.0, 3.0, n_per_wall),
        ]
    )
    wall_end = np.column_stack(
        [
            rng.uniform(0.0, 4.0, 200),
            np.full(200, 10.0),
            rng.uniform(0.0, 3.0, 200),
        ]
    )
    points3d = np.vstack([wall_l, wall_r, wall_end])

    width, height = 640, 480
    f_true, cx, cy = 500.0, 320.0, 240.0
    r_base = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]], dtype=np.float64)

    refs = [f"mapping/{i:06d}.jpg" for i in range(12)]
    true_centers: dict[str, np.ndarray] = {}
    perturbed_poses: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    kps_by_ref: dict[str, np.ndarray] = {}
    pt_idx_by_ref: dict[str, dict[int, int]] = {}
    base_kp_count: dict[str, int] = {}

    for i, name in enumerate(refs):
        c_true = np.array(
            [2.0 + 0.4 * math.sin(i * 0.9), 0.55 * i, 1.5 + 0.2 * math.cos(i * 0.7)],
            dtype=np.float64,
        )
        # Variasi yaw (+-20 derajat) memecah ambiguitas skala-fokus pada gerak lurus murni.
        yaw = math.radians(20.0 * math.sin(i * 0.8))
        r_true = r_base @ _rodrigues(np.array([0.0, 0.0, 1.0]), yaw)
        true_centers[name] = c_true
        t_true = -r_true @ c_true

        cam_pts = (r_true @ points3d.T).T + t_true
        valid = cam_pts[:, 2] > 0.5
        uv = np.empty((len(points3d), 2), dtype=np.float64)
        uv[valid, 0] = f_true * (cam_pts[valid, 0] / cam_pts[valid, 2]) + cx
        uv[valid, 1] = f_true * (cam_pts[valid, 1] / cam_pts[valid, 2]) + cy
        in_bounds = (
            valid
            & (uv[:, 0] >= 2.0)
            & (uv[:, 0] <= width - 2.0)
            & (uv[:, 1] >= 2.0)
            & (uv[:, 1] <= height - 2.0)
        )
        vis_ids = np.where(in_bounds)[0]
        noisy_uv = uv[vis_ids] + rng.normal(0.0, 0.3, size=(len(vis_ids), 2))
        # Konvensi hloc: piksel berpusat di 0, sedangkan COLMAP menambahkan +0,5 saat impor.
        kps_by_ref[name] = (noisy_uv - 0.5).astype(np.float32)
        pt_idx_by_ref[name] = {int(pid): k for k, pid in enumerate(vis_ids)}
        base_kp_count[name] = len(vis_ids)

        # Gangguan pose awal: RMS 5 cm translasi dan rot_noise_deg derajat rotasi.
        c_pert = c_true + rng.normal(0.0, 0.05 / math.sqrt(3.0), size=3)
        rot_axis = rng.normal(size=3)
        r_pert = _rodrigues(rot_axis, math.radians(float(rng.normal(0.0, rot_noise_deg)))) @ r_true
        t_pert = -r_pert @ c_pert
        perturbed_poses[name] = (r_pert, t_pert)

    if extra_inconsistent > 0:
        for idx in (0, 11):
            extra_uv = np.column_stack(
                [
                    rng.uniform(5.0, width - 5.0, extra_inconsistent),
                    rng.uniform(5.0, height - 5.0, extra_inconsistent),
                ]
            ).astype(np.float32)
            kps_by_ref[refs[idx]] = np.vstack([kps_by_ref[refs[idx]], extra_uv])

    image_dir = tmp_path / "images"
    (image_dir / "mapping").mkdir(parents=True)
    features_path = tmp_path / "features.h5"
    with h5py.File(features_path, "w") as f_h5:
        for name in refs:
            grp = f_h5.create_group(name)
            grp.create_dataset("keypoints", data=kps_by_ref[name])
            grp.create_dataset("image_size", data=np.array([width, height], dtype=np.int32))

    pairs = [(refs[i], refs[j]) for i in range(len(refs)) for j in (i + 1, i + 2) if j < len(refs)]
    if extra_inconsistent > 0:
        pairs.append((refs[0], refs[11]))

    pairs_path = tmp_path / "pairs-sfm.txt"
    pairs_path.write_text("\n".join(f"{a} {b}" for a, b in pairs), encoding="utf-8")

    matches_path = tmp_path / "matches.h5"
    with h5py.File(matches_path, "w") as m_h5:
        for a, b in pairs:
            n_a = len(kps_by_ref[a])
            m0 = np.full(n_a, -1, dtype=np.int32)
            scores = np.zeros(n_a, dtype=np.float32)
            if extra_inconsistent > 0 and (a, b) == (refs[0], refs[11]):
                perm = rng.permutation(extra_inconsistent)
                start_a = base_kp_count[a]
                start_b = base_kp_count[b]
                for k in range(extra_inconsistent):
                    m0[start_a + k] = start_b + int(perm[k])
                    scores[start_a + k] = 0.9
            else:
                map_b = pt_idx_by_ref[b]
                for pid, idx_a in pt_idx_by_ref[a].items():
                    if pid in map_b:
                        m0[idx_a] = map_b[pid]
                        scores[idx_a] = 1.0
            grp = m_h5.create_group(names_to_pair(a, b))
            grp.create_dataset("matches0", data=m0)
            grp.create_dataset("matching_scores0", data=scores)

    init_cam = pycolmap.Camera(
        model="SIMPLE_RADIAL",
        width=width,
        height=height,
        params=[510.0, cx, cy, 0.0],
        camera_id=1,
    )
    return {
        "image_dir": image_dir,
        "pairs_path": pairs_path,
        "features_path": features_path,
        "matches_path": matches_path,
        "refs": refs,
        "true_centers": true_centers,
        "perturbed_poses": perturbed_poses,
        "init_cam": init_cam,
        "base_kp_count": base_kp_count,
    }


def test_posed_reconstruction_triangulates_and_refines(tmp_path):
    scene = _build_synthetic_corridor(tmp_path)
    sfm_dir = tmp_path / "sfm"

    recon, stats = posed_sfm.reconstruct_posed(
        sfm_dir,
        scene["image_dir"],
        scene["pairs_path"],
        scene["features_path"],
        scene["matches_path"],
        scene["refs"],
        scene["perturbed_poses"],
        scene["init_cam"],
    )

    assert stats["points3D"] > 200
    assert recon.num_points3D() == stats["points3D"]
    assert (sfm_dir / "models").is_dir()
    assert list((sfm_dir / "models").iterdir()) == []
    assert stats["mean_reprojection_error_px"] < 1.0
    assert recon.num_reg_images() == 12
    assert stats["verified_pairs"] > 0
    assert stats["ba_termination"]
    assert stats["focal_init"] == pytest.approx(510.0)
    assert abs(stats["focal_final"] - 500.0) < abs(510.0 - 500.0)
    assert stats["pose_shift_m"]["median"] >= 0.0
    assert stats["pose_shift_m"]["max"] >= stats["pose_shift_m"]["median"]

    for name, c_true in scene["true_centers"].items():
        img = recon.find_image_with_name(name)
        assert img is not None
        err_m = float(np.linalg.norm(np.asarray(img.projection_center()) - c_true))
        assert err_m < 0.1


def test_inconsistent_matches_do_not_triangulate(tmp_path):
    extra = 100
    scene = _build_synthetic_corridor(tmp_path, extra_inconsistent=extra)
    sfm_dir = tmp_path / "sfm"

    recon, _ = posed_sfm.reconstruct_posed(
        sfm_dir,
        scene["image_dir"],
        scene["pairs_path"],
        scene["features_path"],
        scene["matches_path"],
        scene["refs"],
        scene["perturbed_poses"],
        scene["init_cam"],
    )

    for idx in (0, 11):
        name = scene["refs"][idx]
        img = recon.find_image_with_name(name)
        assert img is not None
        start = scene["base_kp_count"][name]
        for k in range(start, start + extra):
            assert not img.points2D[k].has_point3D()


def test_reconstruct_posed_clears_stale_submodels(tmp_path):
    scene = _build_synthetic_corridor(tmp_path)
    sfm_dir = tmp_path / "sfm"
    stale = sfm_dir / "models" / "0"
    stale.mkdir(parents=True)
    (stale / "images.bin").write_bytes(b"stale")

    posed_sfm.reconstruct_posed(
        sfm_dir,
        scene["image_dir"],
        scene["pairs_path"],
        scene["features_path"],
        scene["matches_path"],
        scene["refs"],
        scene["perturbed_poses"],
        scene["init_cam"],
    )

    assert (sfm_dir / "models").is_dir()
    assert list((sfm_dir / "models").iterdir()) == []


def test_arcore_jumps_detects_teleport():
    frames = []
    for i in range(10):
        x = 0.1 * i + (3.0 if i in (5, 6) else 0.0)
        frames.append(
            {
                "file": f"images/{i:06d}.jpg",
                "position": [x, 1.3, 0.0],
                "t_ns": (i + 1) * 1_000_000_000,
                "segment": 0,
            }
        )

    res = posed_sfm.arcore_jumps(frames)

    assert res["jump_count"] == 2
    assert res["max_speed_mps"] > posed_sfm.MAX_ARCORE_SPEED_MPS
    assert [(j["frame_a"], j["frame_b"]) for j in res["jumps"]] == [
        ("000004.jpg", "000005.jpg"),
        ("000006.jpg", "000007.jpg"),
    ]


def test_arcore_jumps_ignores_segment_boundary():
    frames = [
        {"file": "000001.jpg", "position": [0.0, 1.3, 0.0], "t_ns": 1_000_000_000, "segment": 0},
        {"file": "000002.jpg", "position": [0.1, 1.3, 0.0], "t_ns": 2_000_000_000, "segment": 0},
        {"file": "000003.jpg", "position": [5.1, 1.3, 0.0], "t_ns": 3_000_000_000, "segment": 1},
        {"file": "000004.jpg", "position": [5.2, 1.3, 0.0], "t_ns": 4_000_000_000, "segment": 1},
    ]

    res = posed_sfm.arcore_jumps(frames)

    assert res["jump_count"] == 0
    assert res["jumps"] == []
    assert res["max_speed_mps"] == pytest.approx(0.1)


def test_arcore_jumps_skips_zero_dt():
    # Dua frame dengan t_ns sama (walau jarak 5 m) dan satu frame dengan t_ns mundur.
    frames = [
        {"file": "000001.jpg", "position": [0.0, 1.3, 0.0], "t_ns": 2_000_000_000, "segment": 0},
        {"file": "000002.jpg", "position": [5.0, 1.3, 0.0], "t_ns": 2_000_000_000, "segment": 0},
        {"file": "000003.jpg", "position": [0.1, 1.3, 0.0], "t_ns": 1_000_000_000, "segment": 0},
    ]

    res = posed_sfm.arcore_jumps(frames)

    assert res["jump_count"] == 0
    assert res["jumps"] == []

    # Tanpa t_ns atau segment -> skipped: no_timing.
    no_timing = [{"file": "000001.jpg", "position": [0.0, 1.3, 0.0]}]
    assert posed_sfm.arcore_jumps(no_timing) == {
        "max_speed_mps": 0.0,
        "jump_count": 0,
        "jumps": [],
        "skipped": "no_timing",
    }


def test_stats_report_shift_and_weak_frames_clean(tmp_path):
    scene = _build_synthetic_corridor(tmp_path, rot_noise_deg=0.2)
    sfm_dir = tmp_path / "sfm"

    _, stats = posed_sfm.reconstruct_posed(
        sfm_dir,
        scene["image_dir"],
        scene["pairs_path"],
        scene["features_path"],
        scene["matches_path"],
        scene["refs"],
        scene["perturbed_poses"],
        scene["init_cam"],
    )

    assert stats["pose_shift_over_1m_count"] == 0
    assert stats["pose_shift_over_1m_percent"] == 0.0
    assert stats["weak_frames_count"] == 0
    assert stats["weak_frames_percent"] == 0.0
    assert len(stats["covisibility"]["components"]) == 1
    assert stats["covisibility"]["boundaries"] == []


def _build_covis_case(
    tmp_path: Path,
    n_frames: int,
    shared_pairs: list[tuple[int, int, int]],
    raw_matches: dict[tuple[int, int], int],
    reverse_pairs: set[tuple[int, int]] | None = None,
):
    import h5py
    import pycolmap
    from hloc.utils.io import names_to_pair

    refs = [f"mapping/{i:06d}.jpg" for i in range(n_frames)]
    cam = pycolmap.Camera(
        model="SIMPLE_RADIAL",
        width=640,
        height=480,
        params=[500.0, 320.0, 240.0, 0.0],
        camera_id=1,
    )
    poses = {
        name: (np.eye(3, dtype=np.float64), np.array([float(-i), 0.0, 0.0], dtype=np.float64))
        for i, name in enumerate(refs)
    }
    model = posed_sfm._build_reference_model(refs, poses, cam)

    per_img_needed = Counter()
    for a, b, count in shared_pairs:
        per_img_needed[a + 1] += count
        per_img_needed[b + 1] += count
    for img_id, needed in per_img_needed.items():
        model.images[img_id].points2D = pycolmap.Point2DList(
            [pycolmap.Point2D([float(k), 0.0]) for k in range(needed)]
        )

    next_p2d = Counter()
    pt_counter = 0
    for a, b, count in shared_pairs:
        id_a, id_b = a + 1, b + 1
        for _ in range(count):
            idx_a = next_p2d[id_a]
            idx_b = next_p2d[id_b]
            next_p2d[id_a] += 1
            next_p2d[id_b] += 1
            track = pycolmap.Track(
                [pycolmap.TrackElement(id_a, idx_a), pycolmap.TrackElement(id_b, idx_b)]
            )
            model.add_point3D(np.array([float(pt_counter), 0.0, 5.0], dtype=np.float64), track)
            pt_counter += 1

    matches_path = tmp_path / "matches.h5"
    rev = reverse_pairs or set()
    with h5py.File(matches_path, "w") as m_h5:
        for (a, b), n_raw in raw_matches.items():
            name_a, name_b = refs[a], refs[b]
            key = names_to_pair(name_b, name_a) if (a, b) in rev else names_to_pair(name_a, name_b)
            # Sertakan juga -1 (tidak cocok) untuk memastikan yang dihitung hanya matches0 >= 0.
            m0 = np.concatenate([np.arange(n_raw, dtype=np.int32), np.full(10, -1, dtype=np.int32)])
            grp = m_h5.create_group(key)
            grp.create_dataset("matches0", data=m0)

    return model, matches_path, refs


def test_single_component(tmp_path):
    shared = [(i, i + 1, 30) for i in range(19)]
    model, matches_path, refs = _build_covis_case(tmp_path, 20, shared, {})

    res = posed_sfm.covisibility_split(model, matches_path, refs)

    assert res["components"] == [{"frames": 20, "first": "000000.jpg", "last": "000019.jpg"}]
    assert res["boundaries"] == []


def test_inconsistent_block(tmp_path):
    # Foto 8..18 (11 foto) hanya terhubung di antara mereka sendiri; 0..7 + 19..29 (19 foto)
    # membentuk komponen koridor utama yang terhubung (seperti loop pada data nyata).
    shared = (
        [(i, i + 1, 30) for i in range(7)]
        + [(7, 19, 30)]
        + [(i, i + 1, 30) for i in range(19, 29)]
        + [(i, i + 1, 30) for i in range(8, 18)]
    )
    model, matches_path, refs = _build_covis_case(
        tmp_path,
        30,
        shared,
        {(7, 8): 400, (18, 19): 400},
        reverse_pairs={(18, 19)},
    )

    res = posed_sfm.covisibility_split(model, matches_path, refs)

    assert len(res["components"]) == 2
    assert res["boundaries"] == [
        {
            "frame_a": "000007.jpg",
            "frame_b": "000008.jpg",
            "raw_matches": 400,
            "kind": "inconsistent",
        },
        {
            "frame_a": "000018.jpg",
            "frame_b": "000019.jpg",
            "raw_matches": 400,
            "kind": "inconsistent",
        },
    ]


def test_visual_gap(tmp_path):
    shared = [(i, i + 1, 30) for i in range(12)] + [(i, i + 1, 30) for i in range(13, 24)]
    model, matches_path, refs = _build_covis_case(tmp_path, 25, shared, {(12, 13): 2})

    res = posed_sfm.covisibility_split(model, matches_path, refs)

    assert len(res["components"]) == 2
    assert res["boundaries"] == [
        {
            "frame_a": "000012.jpg",
            "frame_b": "000013.jpg",
            "raw_matches": 2,
            "kind": "visual_gap",
        }
    ]


def test_missing_pair_is_gap(tmp_path):
    shared = [(i, i + 1, 30) for i in range(12)] + [(i, i + 1, 30) for i in range(13, 24)]
    model, matches_path, refs = _build_covis_case(tmp_path, 25, shared, {})

    res = posed_sfm.covisibility_split(model, matches_path, refs)

    assert len(res["components"]) == 2
    assert res["boundaries"] == [
        {
            "frame_a": "000012.jpg",
            "frame_b": "000013.jpg",
            "raw_matches": 0,
            "kind": "visual_gap",
        }
    ]


def test_lonely_weak_frame_ignored(tmp_path):
    # Foto 10 tidak punya titik bersama; 0..9 terhubung ke 11..19 lewat (9, 11).
    shared = (
        [(i, i + 1, 30) for i in range(9)] + [(9, 11, 30)] + [(i, i + 1, 30) for i in range(11, 19)]
    )
    model, matches_path, refs = _build_covis_case(tmp_path, 20, shared, {})

    res = posed_sfm.covisibility_split(model, matches_path, refs)

    assert res["components"] == [{"frames": 19, "first": "000000.jpg", "last": "000019.jpg"}]
    assert res["boundaries"] == []


def _write_jpeg(path: Path, width: int, height: int) -> None:
    import cv2

    path.parent.mkdir(parents=True, exist_ok=True)
    ok = cv2.imwrite(str(path), np.zeros((height, width, 3), dtype=np.uint8))
    assert ok


def _frame_entry(
    file: str,
    pos=(0.0, 1.3, 0.0),
    rot=(0.0, 0.0, 0.0, 1.0),
    k: dict | None = None,
) -> dict:
    entry = {"file": file, "position": list(pos), "rotation_xyzw": list(rot)}
    if k is not None:
        entry["K"] = k
    return entry


def _write_jsonl(path: Path, rows: list[dict]) -> None:
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")


def test_posed_inputs_ok(tmp_path):
    refs = ["mapping/000001.jpg", "mapping/000002.jpg"]
    for ref in refs:
        _write_jpeg(tmp_path / ref, 640, 480)
    k = {"fx": 500.0, "fy": 520.0, "cx": 320.0, "cy": 240.0, "width": 640, "height": 480}
    frames = tmp_path / "frames.jsonl"
    _write_jsonl(
        frames,
        [
            _frame_entry(r"images\000001.jpg", (1.0, 2.0, 3.0), k=k),
            _frame_entry("images/000002.jpg", (2.0, 2.0, 3.0), k=k),
        ],
    )

    data, reason = posed_sfm.posed_inputs(frames, tmp_path, refs)

    assert reason is None
    assert data is not None
    assert set(data["poses"]) == set(refs)
    assert set(data["centers"]) == set(refs)
    cam = data["camera"]
    assert cam.model.name == "SIMPLE_RADIAL"
    assert (cam.width, cam.height) == (640, 480)
    np.testing.assert_allclose(cam.params, [510.0, 320.0, 240.0, 0.0])


def test_posed_inputs_missing_pose_falls_back(tmp_path):
    refs = ["mapping/000001.jpg", "mapping/000002.jpg"]
    for ref in refs:
        _write_jpeg(tmp_path / ref, 640, 480)
    k = {"fx": 500.0, "fy": 500.0, "cx": 320.0, "cy": 240.0, "width": 640, "height": 480}
    frames = tmp_path / "frames.jsonl"
    _write_jsonl(frames, [_frame_entry("000001.jpg", k=k)])

    assert posed_sfm.posed_inputs(frames, tmp_path, refs) == (None, "missing_pose")


def test_posed_inputs_missing_intrinsics_falls_back(tmp_path):
    refs = ["mapping/000001.jpg", "mapping/000002.jpg"]
    for ref in refs:
        _write_jpeg(tmp_path / ref, 640, 480)
    k = {"fx": 500.0, "fy": 500.0, "cx": 320.0, "cy": 240.0, "width": 640, "height": 480}
    frames = tmp_path / "frames.jsonl"
    _write_jsonl(
        frames,
        [_frame_entry("000001.jpg", k=k), _frame_entry("000002.jpg", k=None)],
    )

    assert posed_sfm.posed_inputs(frames, tmp_path, refs) == (None, "missing_intrinsics")


def test_posed_inputs_size_mismatch_falls_back(tmp_path):
    refs = ["mapping/000001.jpg"]
    _write_jpeg(tmp_path / refs[0], 640, 480)
    # K potret (480x640) melawan foto lanskap (640x480).
    k_portrait = {"fx": 500.0, "fy": 500.0, "cx": 240.0, "cy": 320.0, "width": 480, "height": 640}
    frames = tmp_path / "frames.jsonl"
    _write_jsonl(frames, [_frame_entry("000001.jpg", k=k_portrait)])

    assert posed_sfm.posed_inputs(frames, tmp_path, refs) == (None, "intrinsics_size_mismatch")


def test_posed_inputs_unreadable_frames_falls_back(tmp_path):
    refs = ["mapping/000001.jpg"]
    _write_jpeg(tmp_path / refs[0], 640, 480)
    missing = tmp_path / "missing.jsonl"
    assert posed_sfm.posed_inputs(missing, tmp_path, refs) == (None, "frames_unreadable")

    broken = tmp_path / "broken.jsonl"
    broken.write_text("{not json\n", encoding="utf-8")
    assert posed_sfm.posed_inputs(broken, tmp_path, refs) == (None, "frames_unreadable")


def test_run_arcore_poses_uses_posed_and_falls_back_cleanly(tmp_path, monkeypatch, capsys):
    import importlib

    run = importlib.import_module("run")
    refs = ["mapping/000001.jpg", "mapping/000002.jpg", "mapping/000003.jpg"]
    dataset = tmp_path / "dataset"
    for ref in refs:
        _write_jpeg(dataset / ref, 640, 480)
    (dataset / "query").mkdir(parents=True)

    k = {"fx": 500.0, "fy": 500.0, "cx": 320.0, "cy": 240.0, "width": 640, "height": 480}
    frames_ok = tmp_path / "frames_ok.jsonl"
    _write_jsonl(
        frames_ok,
        [
            _frame_entry("000001.jpg", (0.0, 0.0, 0.0), k=k),
            _frame_entry("000002.jpg", (1.0, 0.0, 0.0), k=k),
            _frame_entry("000003.jpg", (0.0, 4.0, 0.0), k=k),
        ],
    )
    frames_missing = tmp_path / "frames_missing.jsonl"
    _write_jsonl(frames_missing, [_frame_entry("000001.jpg", (0.0, 0.0, 0.0), k=k)])

    fake_model = SimpleNamespace(
        cameras={1: SimpleNamespace(width=640, height=480)},
        num_reg_images=lambda: 3,
        num_points3D=lambda: 250,
    )
    calls: list[str] = []
    pairs_seen_at_match: list[list[str]] = []

    def fake_make_pairs(_times, _key, out_pairs, *_args):
        out_pairs.write_text(f"{refs[0]} {refs[2]}\n", encoding="utf-8")

    def fake_match(_conf, pairs_file, **_kwargs):
        pairs_seen_at_match.append(pairs_file.read_text(encoding="utf-8").split("\n"))

    def fake_posed_recon(*_args, **_kwargs):
        calls.append("posed")
        return fake_model, {
            "points3D": 250,
            "mean_reprojection_error_px": 0.4,
            "verified_pairs": 1,
            "ba_termination": "CONVERGENCE",
            "focal_init": 500.0,
            "focal_final": 499.5,
            "pose_shift_m": {"median": 0.01, "max": 0.02},
        }

    def fake_inc_recon(*_args, **_kwargs):
        calls.append("incremental")
        return fake_model

    monkeypatch.setattr(run, "GLOBAL", run.GLOBAL)
    monkeypatch.setattr(run.extract_features, "main", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(run, "make_pairs", fake_make_pairs)
    monkeypatch.setattr(run.match_features, "main", fake_match)
    monkeypatch.setattr(run.reconstruction, "main", fake_inc_recon)
    monkeypatch.setattr(run.posed_sfm, "reconstruct_posed", fake_posed_recon)
    monkeypatch.setattr(run, "env", dict)

    # 1. Jalur berpose: pasangan beda tinggi dibuang dan spasial ditambah sebelum match_features.
    out_posed = tmp_path / "out_posed"
    monkeypatch.setattr(
        "sys.argv",
        ["run.py", str(dataset), "--out", str(out_posed), "--arcore-poses", str(frames_ok)],
    )
    run.main()
    summary_posed = json.loads(
        (out_posed / "kp1024-r1024" / "summary.json").read_text(encoding="utf-8")
    )
    assert calls == ["posed"]
    assert pairs_seen_at_match[-1] == [f"{refs[0]} {refs[1]}"]
    assert summary_posed["mapper"] == "arcore_posed"
    assert summary_posed["posed_fallback"] is None
    assert summary_posed["posed"]["dropped_height"] == 1
    assert summary_posed["posed"]["added_spatial"] == 1
    assert summary_posed["posed"]["points3D"] == 250
    assert summary_posed["posed"]["arcore_jumps"]["jump_count"] == 0
    assert summary_posed["posed"]["arcore_jumps"]["skipped"] == "no_timing"

    # 2. Jalur fallback: satu pose hilang -> kembali ke SfM inkremental, cetak alasan ke stdout.
    out_fb = tmp_path / "out_fb"
    capsys.readouterr()
    monkeypatch.setattr(
        "sys.argv",
        ["run.py", str(dataset), "--out", str(out_fb), "--arcore-poses", str(frames_missing)],
    )
    run.main()
    stdout_fb = capsys.readouterr().out
    summary_fb = json.loads((out_fb / "kp1024-r1024" / "summary.json").read_text(encoding="utf-8"))
    assert calls == ["posed", "incremental"]
    assert "missing_pose" in stdout_fb
    assert summary_fb["mapper"] == "incremental"
    assert summary_fb["posed_fallback"] == "missing_pose"
    assert "posed" not in summary_fb


def test_propagate_weak_follows_nearest_strong_and_respects_segments():
    refs = [f"mapping/{i:06d}.jpg" for i in range(9)]
    r_id = np.eye(3, dtype=np.float64)
    # Pose ARCore: kamera bergeser 1 m per frame sepanjang sumbu X.
    arcore = {
        name: (r_id.copy(), np.array([-float(i), 0.0, 0.0], dtype=np.float64))
        for i, name in enumerate(refs)
    }
    # Koreksi kaku blok awal (geser +0,5 m) dan blok akhir (putar 5 deg + geser).
    r_b = _rodrigues(np.array([0.0, 0.0, 1.0]), math.radians(5.0))
    shift_a = np.array([0.5, 0.0, 0.0], dtype=np.float64)
    shift_b = np.array([0.0, 0.3, 0.0], dtype=np.float64)

    # Kuat di indeks 2 (pakai koreksi A) dan indeks 6 (pakai koreksi B).
    # Lemah di awal (0, 1), tengah 3 berurutan (3, 4, 5), dan akhir (7, 8).
    # Indeks 4 berjarak sama (2) dari 2 dan 6 -> harus memilih yang lebih dulu (indeks 2).
    refined = {}
    for i, name in enumerate(refs):
        r_arc, t_arc = arcore[name]
        if i == 2:
            refined[name] = (r_arc, t_arc + shift_a)
        elif i == 6:
            refined[name] = (r_arc @ r_b, t_arc + shift_b)
        else:
            # Pose tahap 1 yang melenceng liar pada foto lemah: harus diganti.
            refined[name] = (
                _rodrigues(np.array([1.0, 0.0, 0.0]), math.radians(40.0)),
                np.array([99.0, 99.0, 99.0]),
            )
    points = {name: (120 if i in (2, 6) else 10) for i, name in enumerate(refs)}

    out = posed_sfm.propagate_weak(refined, arcore, points, refs)

    # Foto kuat tidak berubah.
    for idx in (2, 6):
        np.testing.assert_allclose(out[refs[idx]][0], refined[refs[idx]][0], atol=1e-12)
        np.testing.assert_allclose(out[refs[idx]][1], refined[refs[idx]][1], atol=1e-12)

    # Foto 0, 1, 3, 4 mengikuti kuat indeks 2 (jarak 4 ke 2 sama dengan ke 6 -> pilih lebih dulu).
    for idx in (0, 1, 3, 4):
        expected_r = arcore[refs[idx]][0]
        expected_t = arcore[refs[idx]][1] + shift_a
        np.testing.assert_allclose(out[refs[idx]][0], expected_r, atol=1e-12)
        np.testing.assert_allclose(out[refs[idx]][1], expected_t, atol=1e-12)

    # Foto 5, 7, 8 mengikuti kuat indeks 6.
    r6, t6 = arcore[refs[6]]
    s6, st6 = refined[refs[6]]
    for idx in (5, 7, 8):
        rn, tn = arcore[refs[idx]]
        rr = rn @ r6.T
        tr = tn - rr @ t6
        np.testing.assert_allclose(out[refs[idx]][0], rr @ s6, atol=1e-12)
        np.testing.assert_allclose(out[refs[idx]][1], rr @ st6 + tr, atol=1e-12)

    # Semua lemah -> kembali ke pose ARCore tanpa galat.
    all_weak_points = {name: 5 for name in refs}
    out_all_weak = posed_sfm.propagate_weak(refined, arcore, all_weak_points, refs)
    for name in refs:
        np.testing.assert_allclose(out_all_weak[name][0], arcore[name][0], atol=1e-12)
        np.testing.assert_allclose(out_all_weak[name][1], arcore[name][1], atol=1e-12)

    # Bila segmen diberikan, pemilihan tetangga tidak melintasi pergantian segmen.
    # Segmen 0: 0..3 (kuat di 2). Segmen 1: 4..6 (kuat di 6). Segmen 2: 7..8 (tanpa kuat).
    segments = {
        **{refs[i]: 0 for i in range(4)},
        **{refs[i]: 1 for i in range(4, 7)},
        **{refs[i]: 2 for i in range(7, 9)},
    }
    out_seg = posed_sfm.propagate_weak(refined, arcore, points, refs, segments=segments)
    # Indeks 4 kini satu segmen dengan 6 (bukan 2), jadi harus mengikuti 6.
    r4, t4 = arcore[refs[4]]
    rr4 = r4 @ r6.T
    tr4 = t4 - rr4 @ t6
    np.testing.assert_allclose(out_seg[refs[4]][0], rr4 @ s6, atol=1e-12)
    np.testing.assert_allclose(out_seg[refs[4]][1], rr4 @ st6 + tr4, atol=1e-12)
    # Indeks 7, 8 di segmen 2 tanpa foto kuat -> kembali ke pose ARCore asli.
    for idx in (7, 8):
        np.testing.assert_allclose(out_seg[refs[idx]][0], arcore[refs[idx]][0], atol=1e-12)
        np.testing.assert_allclose(out_seg[refs[idx]][1], arcore[refs[idx]][1], atol=1e-12)


def test_two_stage_repairs_arcore_mid_scan_correction(tmp_path):
    scene = _build_synthetic_corridor(tmp_path)
    # Sejak foto ke-6 (indeks 6..11), seluruh pose ARCore diputar 2,2 derajat terhadap sumbu tegak
    # dan digeser 7 cm (koreksi ARCore di tengah pemindaian).
    r_corr = _rodrigues(np.array([0.0, 0.0, 1.0]), math.radians(2.2))
    shift_m = np.array([0.0, 0.07, 0.0], dtype=np.float64)
    pivot = scene["true_centers"][scene["refs"][6]]
    poses = dict(scene["perturbed_poses"])
    for name in scene["refs"][6:]:
        r_cw, t_cw = poses[name]
        c_old = -r_cw.T @ t_cw
        c_new = pivot + r_corr @ (c_old - pivot) + shift_m
        r_new = r_cw @ r_corr.T
        poses[name] = (r_new, -r_new @ c_new)

    sfm_dir = tmp_path / "sfm"
    _, stats = posed_sfm.reconstruct_posed(
        sfm_dir,
        scene["image_dir"],
        scene["pairs_path"],
        scene["features_path"],
        scene["matches_path"],
        scene["refs"],
        poses,
        scene["init_cam"],
    )

    assert len(stats["covisibility"]["components"]) == 1
    assert stats["covisibility"]["components"][0]["frames"] == len(scene["refs"])
    assert stats["covisibility"]["boundaries"] == []
    assert stats["weak_frames_count"] == 0
    assert stats["stages"]["fallback"] is None
    assert stats["stages"]["coarse_seconds"] >= 0.0


def test_two_stage_corridor_1deg_noise_has_no_weak_frames(tmp_path):
    scene = _build_synthetic_corridor(tmp_path, rot_noise_deg=1.0)
    sfm_dir = tmp_path / "sfm"

    _, stats = posed_sfm.reconstruct_posed(
        sfm_dir,
        scene["image_dir"],
        scene["pairs_path"],
        scene["features_path"],
        scene["matches_path"],
        scene["refs"],
        scene["perturbed_poses"],
        scene["init_cam"],
    )

    assert stats["weak_frames_count"] == 0
    assert len(stats["covisibility"]["components"]) == 1
    assert stats["covisibility"]["boundaries"] == []


def test_two_stage_stage1_failure_falls_back_to_single_stage(tmp_path, monkeypatch):
    scene = _build_synthetic_corridor(tmp_path, rot_noise_deg=0.2)
    sfm_dir = tmp_path / "sfm"
    orig_once = posed_sfm._reconstruct_once
    seen_errors: list[float] = []

    def flaky_once(*args, max_error=posed_sfm.VERIFY_MAX_ERROR_PX, **kwargs):
        seen_errors.append(max_error)
        if max_error == posed_sfm.COARSE_VERIFY_MAX_ERROR_PX:
            raise RuntimeError("tahap1-gagal-buatan")
        return orig_once(*args, max_error=max_error, **kwargs)

    monkeypatch.setattr(posed_sfm, "_reconstruct_once", flaky_once)

    recon, stats = posed_sfm.reconstruct_posed(
        sfm_dir,
        scene["image_dir"],
        scene["pairs_path"],
        scene["features_path"],
        scene["matches_path"],
        scene["refs"],
        scene["perturbed_poses"],
        scene["init_cam"],
    )

    assert seen_errors == [posed_sfm.COARSE_VERIFY_MAX_ERROR_PX, posed_sfm.VERIFY_MAX_ERROR_PX]
    assert recon.num_points3D() > 200
    assert stats["stages"]["fallback"] is not None
    assert "tahap1-gagal-buatan" in stats["stages"]["fallback"]
    assert stats["weak_frames_count"] == 0


def test_covisibility_split_detached_boundary_frame_still_inconsistent(tmp_path):
    # Komponen besar A (0..10) dan B (12..22), dipisahkan oleh satu foto terlepas (11).
    # Pasangan (10, 12) hanya punya 9 cocokan mentah, tetapi (11, 12) punya 322 cocokan mentah
    # sehingga batas tetap harus diklasifikasikan sebagai inconsistent.
    shared = [(i, i + 1, 30) for i in range(10)] + [(i, i + 1, 30) for i in range(12, 22)]
    model, matches_path, refs = _build_covis_case(
        tmp_path,
        23,
        shared,
        {(10, 11): 287, (10, 12): 9, (11, 12): 322},
    )

    res = posed_sfm.covisibility_split(model, matches_path, refs)

    assert len(res["components"]) == 2
    assert res["boundaries"] == [
        {
            "frame_a": "000010.jpg",
            "frame_b": "000012.jpg",
            "raw_matches": 322,
            "kind": "inconsistent",
        }
    ]
