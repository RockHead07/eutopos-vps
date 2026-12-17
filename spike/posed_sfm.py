"""Konversi pose ARCore, penyaringan pasangan, dan rekonstruksi pose tetap (V4)."""

import itertools
import json
import math
import os
import shutil
import sqlite3
import time
from collections import Counter, defaultdict
from collections.abc import Sequence
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory

import numpy as np

# Ambang konfigurasi V4 (hasil uji riset V1-V4, jangan disetel ulang diam-diam).
MAX_DZ_M = 1.8
SPATIAL_RADIUS_M = 3.0
SPATIAL_MAX_K = 10
PRIOR_SIGMA_M = 0.1
COARSE_VERIFY_MAX_ERROR_PX = 16.0
VERIFY_MAX_ERROR_PX = 4.0
BA_MAX_ITERATIONS = 300
WEAK_FRAME_POINTS = 50
POSE_SHIFT_LIMIT_M = 1.0
MAX_ARCORE_SPEED_MPS = 2.0
MIN_SHARED_POINTS = 15
MIN_COMPONENT_FRAMES = 10
MIN_BOUNDARY_RAW_MATCHES = 200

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


def _patch_two_view_geometry_configs(db_path: Path) -> int:
    """Tambalan pycolmap 4.2.1: setel config CALIBRATED/DEGENERATE untuk CorrespondenceGraph.

    hloc.triangulation.geometric_verification menulis TwoViewGeometry dengan config=0 (UNDEFINED),
    yang diabaikan oleh CorrespondenceGraph COLMAP 4.2 sehingga triangulasi menghasilkan 0 titik.
    Mengembalikan jumlah pasangan terverifikasi dengan rows > 0.
    """
    import pycolmap

    calibrated = int(pycolmap.TwoViewGeometryConfiguration.CALIBRATED)
    degenerate = int(pycolmap.TwoViewGeometryConfiguration.DEGENERATE)
    con = sqlite3.connect(str(db_path))
    try:
        con.execute("UPDATE two_view_geometries SET config = ? WHERE rows > 0", (calibrated,))
        con.execute("UPDATE two_view_geometries SET config = ? WHERE rows = 0", (degenerate,))
        con.commit()
        verified = con.execute(
            "SELECT COUNT(*) FROM two_view_geometries WHERE rows > 0"
        ).fetchone()[0]
    finally:
        con.close()
    return int(verified)


def _build_reference_model(
    refs: list[str],
    poses: dict[str, tuple[np.ndarray, np.ndarray]],
    camera,
):
    import pycolmap

    ref = pycolmap.Reconstruction()
    cam = pycolmap.Camera(
        model=camera.model,
        width=camera.width,
        height=camera.height,
        params=list(camera.params),
        camera_id=camera.camera_id if camera.camera_id > 0 else 1,
    )
    ref.add_camera(cam)

    rig = pycolmap.Rig()
    rig.rig_id = 1
    sensor = pycolmap.sensor_t(pycolmap.SensorType.CAMERA, cam.camera_id)
    rig.add_ref_sensor(sensor)
    ref.add_rig(rig)

    for idx, name in enumerate(refs, 1):
        r_cw, t_cw = poses[name]
        frame = pycolmap.Frame()
        frame.frame_id = idx
        frame.rig_id = 1
        frame.rig_from_world = pycolmap.Rigid3d(pycolmap.Rotation3d(r_cw), t_cw)
        frame.add_data_id(pycolmap.data_t(sensor, idx))
        ref.add_frame(frame)

        image = pycolmap.Image(name=name, camera_id=cam.camera_id, image_id=idx)
        image.frame_id = idx
        ref.add_image(image)
        ref.register_frame(idx)

    return ref


def _write_pose_priors(db_path: Path, poses: dict[str, tuple[np.ndarray, np.ndarray]]) -> None:
    import pycolmap

    cov = np.diag([PRIOR_SIGMA_M**2, PRIOR_SIGMA_M**2, PRIOR_SIGMA_M**2]).astype(np.float64)
    with pycolmap.Database.open(db_path) as db:
        db.clear_pose_priors()
        for image in db.read_all_images():
            r_cw, t_cw = poses[image.name]
            center = -r_cw.T @ t_cw
            prior = pycolmap.PosePrior(
                position=center,
                position_covariance=cov,
                coordinate_system=pycolmap.PosePriorCoordinateSystem.CARTESIAN,
                corr_data_id=image.data_id,
            )
            db.write_pose_prior(prior)


def _raw_match_count(hfile, name_a: str, name_b: str) -> int:
    from hloc.utils.io import find_pair

    try:
        pair, _ = find_pair(hfile, name_a, name_b)
    except ValueError:
        return 0
    matches0 = hfile[pair]["matches0"][:]
    return int(np.count_nonzero(matches0 >= 0))


def covisibility_split(
    model,
    matches_path: Path,
    refs: list[str],
    min_shared: int = MIN_SHARED_POINTS,
    min_component: int = MIN_COMPONENT_FRAMES,
    min_raw: int = MIN_BOUNDARY_RAW_MATCHES,
) -> dict:
    """Deteksi komponen besar yang terputus secara kovisibilitas dan klasifikasikan batasnya."""
    import h5py

    n = len(refs)
    if n == 0:
        return {"components": [], "boundaries": []}

    ref_to_idx = {ref: i for i, ref in enumerate(refs)}
    id_to_idx = {
        img.image_id: ref_to_idx[img.name]
        for img in model.images.values()
        if img.name in ref_to_idx
    }

    # Hitung jumlah titik 3D bersama per pasangan gambar dari track model akhir.
    shared: Counter[tuple[int, int]] = Counter()
    for pt in model.points3D.values():
        idxs = sorted(
            {id_to_idx[el.image_id] for el in pt.track.elements if el.image_id in id_to_idx}
        )
        for a, b in itertools.combinations(idxs, 2):
            shared[(a, b)] += 1

    # Union-find untuk membentuk komponen terhubung pada graf berbagi >= min_shared titik.
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for (a, b), count in shared.items():
        if count >= min_shared:
            ra, rb = find(a), find(b)
            if ra != rb:
                if ra < rb:
                    parent[rb] = ra
                else:
                    parent[ra] = rb

    groups: dict[int, list[int]] = defaultdict(list)
    for i in range(n):
        groups[find(i)].append(i)

    large_groups = [members for members in groups.values() if len(members) >= min_component]
    large_groups.sort(key=lambda members: members[0])
    components = [
        {
            "frames": len(members),
            "first": _basename(refs[members[0]]),
            "last": _basename(refs[members[-1]]),
        }
        for members in large_groups
    ]

    large_roots = {find(members[0]) for members in large_groups}
    # Lewati foto di komponen kecil; bandingkan foto komponen besar berurutan sepanjang refs.
    large_seq = [(i, find(i)) for i in range(n) if find(i) in large_roots]
    transitions = [
        (idx_a, idx_b)
        for (idx_a, root_a), (idx_b, root_b) in itertools.pairwise(large_seq)
        if root_a != root_b
    ]

    boundaries: list[dict] = []
    if transitions:
        if matches_path.exists():
            with h5py.File(str(matches_path), "r", libver="latest") as hfile:
                for idx_a, idx_b in transitions:
                    # Ambil cocokan mentah terbesar lintas batas dalam 3 foto di kedua sisi,
                    # termasuk foto terlepas yang jatuh di luar komponen besar.
                    left_idxs = range(max(0, idx_a - 2), min(idx_b, idx_a + 4))
                    right_idxs = range(max(idx_a + 1, idx_b - 3), min(n, idx_b + 3))
                    raw = 0
                    for i in left_idxs:
                        root_i = find(i)
                        for j in right_idxs:
                            if i < j and root_i != find(j):
                                count = _raw_match_count(hfile, refs[i], refs[j])
                                if count > raw:
                                    raw = count
                    kind = "inconsistent" if raw >= min_raw else "visual_gap"
                    boundaries.append(
                        {
                            "frame_a": _basename(refs[idx_a]),
                            "frame_b": _basename(refs[idx_b]),
                            "raw_matches": raw,
                            "kind": kind,
                        }
                    )
        else:
            for idx_a, idx_b in transitions:
                boundaries.append(
                    {
                        "frame_a": _basename(refs[idx_a]),
                        "frame_b": _basename(refs[idx_b]),
                        "raw_matches": 0,
                        "kind": "visual_gap",
                    }
                )

    return {"components": components, "boundaries": boundaries}


def propagate_weak(
    refined: dict[str, tuple[np.ndarray, np.ndarray]],
    arcore: dict[str, tuple[np.ndarray, np.ndarray]],
    points: dict[str, int],
    refs: list[str],
    min_points: int = WEAK_FRAME_POINTS,
    segments: dict[str, object] | None = None,
) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """Ikuti pose relatif ARCore terhadap foto kuat terdekat bagi foto bertitik sedikit.

    Untuk foto lemah i dan foto kuat terdekat k dalam urutan refs:
    T_i = T_arcore_i * T_arcore_k^-1 * T_refined_k.
    Jarak sama memilih foto sebelumnya. Bila segments diberikan, tetangga tidak melintasi segmen.
    """
    strong_indices = [
        idx
        for idx, name in enumerate(refs)
        if name in refined and points.get(name, 0) >= min_points
    ]
    result: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for idx, name in enumerate(refs):
        if name in refined and points.get(name, 0) >= min_points:
            r_ref, t_ref = refined[name]
            result[name] = (
                np.array(r_ref, dtype=np.float64, copy=True),
                np.array(t_ref, dtype=np.float64, copy=True),
            )
            continue

        if segments is not None and name in segments:
            seg_i = segments[name]
            candidates = [k for k in strong_indices if segments.get(refs[k]) == seg_i]
        else:
            candidates = strong_indices

        if not candidates:
            r_arc, t_arc = arcore[name]
            result[name] = (
                np.array(r_arc, dtype=np.float64, copy=True),
                np.array(t_arc, dtype=np.float64, copy=True),
            )
            continue

        nearest_k = min(candidates, key=lambda k: (abs(k - idx), k))
        k_name = refs[nearest_k]
        r_i, t_i = arcore[name]
        r_k, t_k = arcore[k_name]
        s_k, st_k = refined[k_name]
        r_rel = r_i @ r_k.T
        t_rel = t_i - r_rel @ t_k
        result[name] = (r_rel @ s_k, r_rel @ st_k + t_rel)
    return result


def _reconstruct_once(
    sfm_dir: Path,
    image_dir: Path,
    pairs_path: Path,
    features: Path,
    matches: Path,
    refs: list[str],
    initial_poses: dict[str, tuple[np.ndarray, np.ndarray]],
    prior_poses: dict[str, tuple[np.ndarray, np.ndarray]],
    camera,
    max_error: float = VERIFY_MAX_ERROR_PX,
    write_output: bool = True,
) -> tuple[object, dict]:
    """Satu tahap triangulasi -> BA berprior ARCore -> verifikasi dan triangulasi ulang."""
    import pycolmap
    from hloc import triangulation

    sfm_dir.mkdir(parents=True, exist_ok=True)
    # Kosongkan sfm/models lama (bekas SfM inkremental) agar inspect_map.py hanya melihat 1 peta.
    models_dir = sfm_dir / "models"
    if models_dir.is_symlink() or models_dir.is_file():
        models_dir.unlink()
    elif models_dir.is_dir():
        shutil.rmtree(models_dir)
    models_dir.mkdir(parents=True, exist_ok=True)
    db_path = sfm_dir / "database.db"
    if db_path.exists():
        db_path.unlink()

    ref_model = _build_reference_model(refs, initial_poses, camera)
    image_ids = triangulation.create_db_from_model(ref_model, db_path)
    with pycolmap.Database.open(db_path) as db:
        triangulation.import_features(image_ids, db, features)
        triangulation.import_matches(image_ids, db, pairs_path, matches, None, False)
        triangulation.geometric_verification(
            image_ids,
            ref_model,
            db,
            features,
            pairs_path,
            matches,
            max_error=max_error,
        )
    _patch_two_view_geometry_configs(db_path)
    # Prior posisi selalu memakai pose ARCore asli agar peta tidak bergeser bertahap.
    _write_pose_priors(db_path, prior_poses)

    num_threads = min(os.cpu_count() or 8, 16)
    tri_opts = pycolmap.IncrementalPipelineOptions()
    tri_opts.num_threads = num_threads

    with TemporaryDirectory() as tmp_dir:
        tri_model = pycolmap.triangulate_points(
            ref_model,
            db_path,
            image_dir,
            Path(tmp_dir),
            clear_points=True,
            options=tri_opts,
            refine_intrinsics=False,
        )

    with pycolmap.Database.open(db_path) as db:
        pose_priors = db.read_all_pose_priors()

    ba_opts = pycolmap.BundleAdjustmentOptions()
    ba_opts.refine_focal_length = True
    ba_opts.refine_principal_point = False
    ba_opts.refine_extra_params = True
    ba_opts.refine_rig_from_world = True
    ba_opts.refine_points3D = True
    ba_opts.backend = pycolmap.BundleAdjustmentBackend.CERES
    ba_opts.ceres.solver_options.num_threads = num_threads
    ba_opts.ceres.solver_options.max_num_iterations = BA_MAX_ITERATIONS

    prior_opts = pycolmap.PosePriorBundleAdjustmentOptions()
    prior_opts.ceres.prior_position_loss_function_type = pycolmap.LossFunctionType.TRIVIAL

    ba_config = pycolmap.BundleAdjustmentConfig()
    for img_id in tri_model.reg_image_ids():
        ba_config.add_image(img_id)

    adjuster = pycolmap.create_pose_prior_bundle_adjuster(
        ba_opts, prior_opts, ba_config, pose_priors, tri_model
    )
    ba_summary = adjuster.solve()
    tri_model.update_point_3d_errors()

    refined_cam = next(iter(tri_model.cameras.values()))
    with pycolmap.Database.open(db_path) as db:
        db.update_camera(refined_cam)
        db.clear_two_view_geometries()
        triangulation.geometric_verification(
            image_ids,
            tri_model,
            db,
            features,
            pairs_path,
            matches,
            max_error=max_error,
        )
    verified_pairs = _patch_two_view_geometry_configs(db_path)

    final_model = pycolmap.triangulate_points(
        tri_model,
        db_path,
        image_dir,
        sfm_dir,
        clear_points=True,
        options=tri_opts,
        refine_intrinsics=False,
    )
    final_model.update_point_3d_errors()
    if write_output:
        final_model.write(sfm_dir)

    shifts = []
    weak_frames_count = 0
    for image in final_model.images.values():
        if not image.has_pose:
            continue
        r_cw, t_cw = prior_poses[image.name]
        init_center = -r_cw.T @ t_cw
        shifts.append(float(np.linalg.norm(np.asarray(image.projection_center()) - init_center)))
        if image.num_points3D < WEAK_FRAME_POINTS:
            weak_frames_count += 1

    total_posed = len(shifts)
    over_1m_count = sum(1 for s in shifts if s > POSE_SHIFT_LIMIT_M)
    over_1m_percent = round(100.0 * over_1m_count / total_posed, 1) if total_posed else 0.0
    weak_frames_percent = round(100.0 * weak_frames_count / total_posed, 1) if total_posed else 0.0

    final_cam = next(iter(final_model.cameras.values()))
    mean_reproj = (
        round(float(final_model.compute_mean_reprojection_error()), 4)
        if final_model.num_points3D() > 0
        else 0.0
    )
    stats = {
        "points3D": final_model.num_points3D(),
        "mean_reprojection_error_px": mean_reproj,
        "verified_pairs": verified_pairs,
        "ba_termination": str(ba_summary.termination_type),
        "focal_init": round(float(camera.params[0]), 4),
        "focal_final": round(float(final_cam.params[0]), 4),
        "pose_shift_m": {
            "median": round(float(np.median(shifts)), 4) if shifts else 0.0,
            "max": round(float(np.max(shifts)), 4) if shifts else 0.0,
        },
        "pose_shift_over_1m_count": over_1m_count,
        "pose_shift_over_1m_percent": over_1m_percent,
        "weak_frames_count": weak_frames_count,
        "weak_frames_percent": weak_frames_percent,
        "covisibility": covisibility_split(final_model, matches, refs),
    }
    return final_model, stats


def reconstruct_posed(
    sfm_dir: Path,
    image_dir: Path,
    pairs_path: Path,
    features: Path,
    matches: Path,
    refs: list[str],
    poses: dict[str, tuple[np.ndarray, np.ndarray]],
    camera,
    *,
    segments: dict[str, object] | None = None,
) -> tuple[object, dict]:
    """Bangun peta berpose dua tahap: verifikasi longgar untuk perbaikan pose lalu ketat."""
    coarse_weak_frames = 0
    fallback: str | None = None
    stage2_initial = poses

    t0 = time.perf_counter()
    try:
        with TemporaryDirectory() as coarse_tmp:
            coarse_model, coarse_stats = _reconstruct_once(
                Path(coarse_tmp) / "sfm",
                image_dir,
                pairs_path,
                features,
                matches,
                refs,
                initial_poses=poses,
                prior_poses=poses,
                camera=camera,
                max_error=COARSE_VERIFY_MAX_ERROR_PX,
                write_output=False,
            )
            ba_term = str(coarse_stats.get("ba_termination", ""))
            if coarse_model.num_points3D() == 0:
                fallback = "stage1_no_points"
            elif ba_term.endswith("FAILURE"):
                fallback = f"stage1_ba_failed: {ba_term}"
            else:
                refined: dict[str, tuple[np.ndarray, np.ndarray]] = {}
                points: dict[str, int] = {}
                for image in coarse_model.images.values():
                    points[image.name] = int(image.num_points3D)
                    if image.has_pose:
                        pose = image.cam_from_world()
                        refined[image.name] = (
                            np.array(pose.rotation.matrix(), dtype=np.float64, copy=True),
                            np.array(pose.translation, dtype=np.float64, copy=True),
                        )
                coarse_weak_frames = sum(
                    1 for ref in refs if points.get(ref, 0) < WEAK_FRAME_POINTS
                )
                stage2_initial = propagate_weak(
                    refined,
                    poses,
                    points,
                    refs,
                    min_points=WEAK_FRAME_POINTS,
                    segments=segments,
                )
    except Exception as exc:
        fallback = f"stage1_error: {exc}"
    coarse_seconds = round(time.perf_counter() - t0, 3)

    final_model, stats = _reconstruct_once(
        sfm_dir,
        image_dir,
        pairs_path,
        features,
        matches,
        refs,
        initial_poses=stage2_initial,
        prior_poses=poses,
        camera=camera,
        max_error=VERIFY_MAX_ERROR_PX,
        write_output=True,
    )
    stats["stages"] = {
        "coarse_weak_frames": coarse_weak_frames,
        "coarse_seconds": coarse_seconds,
        "fallback": fallback,
    }
    return final_model, stats


def _basename(name: str) -> str:
    return PurePosixPath(name.replace("\\", "/")).name


def _finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _positive_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def arcore_jumps(frames: list[dict], max_speed: float = MAX_ARCORE_SPEED_MPS) -> dict:
    """Deteksi lompatan posisi ARCore antar-frame berurutan dalam satu segmen."""
    if not frames:
        return {"max_speed_mps": 0.0, "jump_count": 0, "jumps": [], "skipped": "no_timing"}

    parsed: list[tuple[int | float, object, str, np.ndarray]] = []
    for entry in frames:
        t_ns = entry.get("t_ns")
        segment = entry.get("segment")
        if not _finite_number(t_ns) or segment is None or isinstance(segment, bool):
            return {"max_speed_mps": 0.0, "jump_count": 0, "jumps": [], "skipped": "no_timing"}
        pos = np.asarray(entry["position"], dtype=np.float64)
        parsed.append((t_ns, segment, _basename(str(entry["file"])), pos))

    # Urutkan menurut waktu t_ns (stabil agar urutan asal tetap terjaga bila t_ns sama).
    parsed.sort(key=lambda item: item[0])

    max_seen = 0.0
    jumps: list[dict] = []
    for (t_a, seg_a, name_a, pos_a), (t_b, seg_b, name_b, pos_b) in itertools.pairwise(parsed):
        if seg_a != seg_b:
            continue
        dt_ns = t_b - t_a
        if dt_ns <= 0:
            continue
        speed = float(np.linalg.norm(pos_b - pos_a)) / (float(dt_ns) / 1e9)
        if speed > max_seen:
            max_seen = speed
        if speed > max_speed:
            jumps.append({"frame_a": name_a, "frame_b": name_b, "speed_mps": round(speed, 4)})

    return {
        "max_speed_mps": round(max_seen, 4),
        "jump_count": len(jumps),
        "jumps": jumps,
    }


def posed_inputs(frames_path: Path, root: Path, refs: list[str]) -> tuple[dict | None, str | None]:
    """Muat pose dan intrinsik ARCore untuk semua foto peta; beri alasan fallback bila kurang."""
    import pycolmap

    by_base: dict[str, dict] = {}
    try:
        with frames_path.open("rb") as source:
            for number, raw in enumerate(source, 1):
                if not raw.strip():
                    continue
                entry = json.loads(raw.decode("utf-8-sig" if number == 1 else "utf-8"))
                if not isinstance(entry, dict):
                    return None, "frames_unreadable"
                file_name = entry.get("file")
                if not isinstance(file_name, str) or not _basename(file_name.strip()):
                    return None, "frames_unreadable"
                base = _basename(file_name)
                if base in by_base:
                    return None, "frames_unreadable"
                by_base[base] = entry
    except (OSError, UnicodeDecodeError, ValueError):
        return None, "frames_unreadable"

    if not refs:
        return None, "missing_pose"

    poses: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    centers: dict[str, np.ndarray] = {}
    matched_frames: list[tuple[str, dict]] = []
    for ref in refs:
        frame = by_base.get(_basename(ref))
        if frame is None:
            return None, "missing_pose"
        pos = frame.get("position")
        rot = frame.get("rotation_xyzw")
        if (
            not isinstance(pos, list)
            or len(pos) != 3
            or not all(_finite_number(v) for v in pos)
            or not isinstance(rot, list)
            or len(rot) != 4
            or not all(_finite_number(v) for v in rot)
        ):
            return None, "missing_pose"
        try:
            poses[ref] = arcore_cam_from_world(pos, rot)
            centers[ref] = building_center(pos)
        except ValueError:
            return None, "missing_pose"
        matched_frames.append((ref, frame))

    first_k: dict | None = None
    first_size: tuple[int, int] | None = None
    for ref, frame in matched_frames:
        k = frame.get("K")
        if not isinstance(k, dict):
            return None, "missing_intrinsics"
        fx, fy, cx, cy = k.get("fx"), k.get("fy"), k.get("cx"), k.get("cy")
        width, height = k.get("width"), k.get("height")
        if (
            not _finite_number(fx)
            or fx <= 0
            or not _finite_number(fy)
            or fy <= 0
            or not _finite_number(cx)
            or not _finite_number(cy)
            or not _positive_int(width)
            or not _positive_int(height)
        ):
            return None, "missing_intrinsics"
        inferred = pycolmap.infer_camera_from_image(root / ref)
        if (inferred.width, inferred.height) != (width, height):
            return None, "intrinsics_size_mismatch"
        if first_size is None:
            first_size = (width, height)
            first_k = k
        elif (width, height) != first_size:
            return None, "intrinsics_size_mismatch"

    assert first_k is not None and first_size is not None
    focal = 0.5 * (float(first_k["fx"]) + float(first_k["fy"]))
    camera = pycolmap.Camera(
        model="SIMPLE_RADIAL",
        width=first_size[0],
        height=first_size[1],
        params=[focal, float(first_k["cx"]), float(first_k["cy"]), 0.0],
        camera_id=1,
    )
    jumps = arcore_jumps([frame for _, frame in matched_frames])
    return {
        "poses": poses,
        "centers": centers,
        "camera": camera,
        "arcore_jumps": jumps,
        "frames": dict(matched_frames),
    }, None
