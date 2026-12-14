import json
import sys
from pathlib import Path

import cv2
import h5py
import numpy as np
import pytest
from hloc.utils.parsers import names_to_pair

from server import gate, scan_report

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "spike"))
import inspect_map
import loop_check
import posed_sfm

K = {"fx": 800, "fy": 820, "cx": 400, "cy": 320}


def project(xyz, k):
    return xyz[:, :2] / xyz[:, 2:] * [k["fx"], k["fy"]] + [k["cx"], k["cy"]]


def scene(rotation, second_k):
    rng = np.random.default_rng(12345)
    xyz = rng.uniform([-1, -1, 4], [1, 1, 9], (150, 3))
    return project(xyz, K), project(xyz @ rotation.T + [0.6, 0, 0], second_k)


def test_visual_rotation_uses_both_intrinsics_and_ransac():
    other = dict(K, fx=930, cy=365)
    expected = cv2.Rodrigues(np.array([0.04, -0.12, 0.03]))[0]
    a, b = scene(expected, other)
    b[:20] = b[:20][::-1]
    rotation, count = loop_check.visual_rotation(a, b, K, other)
    assert 125 <= count < len(a)
    assert np.degrees(np.linalg.norm(cv2.Rodrigues(rotation.T @ expected)[0])) < 0.5


def test_relative_rotation_uses_colmap_axes_and_gravity_in_first_camera():
    q1, q2 = [0.2, 0.1, 0.3, 0.8], [0.3, 0.4, -0.2, 0.7]
    r1 = posed_sfm.arcore_cam_from_world([3, 2, 1], q1)[0]
    r2 = posed_sfm.arcore_cam_from_world([1, 8, 3], q2)[0]
    relative = r2 @ r1.T
    assert loop_check.rotation_errors(relative, q1, q2) == pytest.approx((0, 0), abs=1e-5)
    for axis, yaw in [(2, 9), (0, 0)]:
        error = cv2.Rodrigues(r1[:, axis] * np.radians(9))[0]
        got = loop_check.rotation_errors(relative @ error.T, q1, q2)
        assert got == pytest.approx((9, yaw), abs=1e-5)


def test_candidates_use_global_scores_strict_time_gap_and_no_position():
    frames = {n: {"t_ns": s * 10**9} for n, s in zip("abcd", [0, 30, 31, 32], strict=True)}
    desc = {"a": [1, 0], "b": [1, 0], "c": [0.9, 0.1], "d": [0, 1]}
    # b terlalu dekat dengan c dan d. c dan d masing-masing mengusulkan a.
    assert loop_check.candidate_pairs(frames, desc, k=1) == [("a", "c"), ("a", "d")]
    frames["b"]["t_ns"] = 0
    expected = [("a", "c"), ("a", "d"), ("b", "c")]
    assert loop_check.candidate_pairs(frames, desc, k=1) == expected
    for i, f in enumerate(frames.values()):
        f.update(position=np.random.default_rng(i).random(3), segment=i)
    assert loop_check.candidate_pairs(frames, desc, k=1) == expected


def evaluate(check, queries=5, accepted=5):
    return gate.evaluate(
        {
            "run": {"mapper": "arcore_posed", "posed": {"loop_check": check}},
            "inspect": {"queries": queries, "accepted": accepted},
        }
    )


@pytest.mark.parametrize("yaw", [0, 9])
def test_return_trip_loop_from_hdf5(tmp_path, yaw):
    n = 32
    frames = {}
    paths = [tmp_path / p for p in ("global.h5", "features.h5", "matches.h5")]
    # Urutan matches dibalik dan rotasi visual tidak nol.
    permutation = np.random.default_rng(23).permutation(150)
    angle = np.radians(6)
    a, b = scene(cv2.Rodrigues(np.array([0, -angle, 0]))[0], K)
    with (
        h5py.File(paths[0], "w") as glob,
        h5py.File(paths[1], "w") as feats,
        h5py.File(paths[2], "w") as matches,
    ):
        for i in range(n):
            names = [f"mapping/{j:06}.jpg" for j in (i, 2 * n - i)]
            for side, name in enumerate(names):
                half = side * np.radians(6 + yaw) / 2
                frames[name] = {
                    "t_ns": (1 + side * 100 + (n - i if side else i) / 2) * 10**9,
                    "segment": side,
                    "K": K,
                    "rotation_xyzw": [0, np.sin(half), 0, np.cos(half)],
                }
                glob[name + "/global_descriptor"] = np.eye(n)[i]
                feats[name + "/keypoints"] = (b[permutation] if side else a) - 0.5
            matches[names_to_pair(*reversed(names)) + "/matches0"] = permutation
    check = loop_check.check(frames, *paths)
    json.dumps(check, allow_nan=False)
    assert check["valid"] == n
    assert check["missing_matches"] == check["candidates"] - n
    assert check["time_span_s"] == 116
    assert len(check["worst_pairs"]) == 20
    assert check["median_yaw_deg"] == pytest.approx(yaw, abs=0.5)
    assert check["p90_error_deg"] == pytest.approx(yaw, abs=0.5)
    verdict = evaluate(check)
    assert verdict.decision == "publish"
    assert verdict.reasons == ()
    expected = ["loop_drift", "loop_inconsistent"] if yaw else []
    assert [w.code for w in verdict.warnings] == expected


def test_loop_inconsistent_rejects_when_promoted(monkeypatch):
    monkeypatch.setattr(gate, "LOOP_CHECK_REJECTS", True)
    verdict = evaluate({"valid": 32, "median_yaw_deg": 9.0, "p90_yaw_deg": 9.0})
    assert verdict.decision == "reject"
    assert [r.code for r in verdict.reasons] == ["loop_inconsistent"]
    assert [w.code for w in verdict.warnings] == ["loop_drift"]


@pytest.mark.parametrize(
    "queries, accepted, decision, reason",
    [(4, 4, "hold", "too_few_test_photos"), (10, 6, "reject", "low_acceptance")],
)
def test_loop_warning_preserves_other_decisions(queries, accepted, decision, reason):
    check = {"valid": 32, "median_yaw_deg": 9.0, "p90_yaw_deg": 9.0}
    verdict = evaluate(check, queries, accepted)
    assert verdict.decision == decision
    assert [r.code for r in verdict.reasons] == [reason]
    assert [w.code for w in verdict.warnings] == ["loop_drift", "loop_inconsistent"]


def test_one_way_without_matches_warns_and_does_not_reject(tmp_path):
    frames = {"a": {"t_ns": 0}, "b": {"t_ns": 10**9}}
    check = loop_check.check(frames, *([tmp_path / "missing.h5"] * 3))
    assert check["valid"] == 0
    assert check["median_yaw_deg"] is None
    verdict = evaluate(check)
    assert verdict.decision == "publish"
    assert [w.code for w in verdict.warnings] == ["no_loop_evidence"]


def test_clustered_test_photos_on_diagonal_route():
    centers = [[i, i, 0] for i in range(11)]
    fraction = inspect_map.span_fraction(centers, centers[:2])
    assert fraction == pytest.approx(0.1)
    assert inspect_map.span_fraction(centers, []) is None
    assert inspect_map.span_fraction([[0, 0, 0]] * 3, centers) is None
    summary = {"inspect": {"test_span_fraction": fraction, "queries": 5, "accepted": 5}}
    v = gate.evaluate(summary)
    assert v.decision == "publish"
    assert [w.code for w in v.warnings] == ["test_photos_clustered"]
    summary["gate"] = gate.as_dict(v)
    assert (
        scan_report.quality(summary, None)["gate"]["warnings"][0]["message"]
        == v.warnings[0].message
    )


def test_boundary_and_insufficient_evidence():
    check = {
        "valid": gate.MIN_LOOP_PAIRS,
        "median_yaw_deg": gate.MAX_LOOP_YAW_DEG,
        "p90_yaw_deg": gate.WARN_LOOP_YAW_DEG,
    }
    v = evaluate(check)
    assert v.decision == "publish" and not v.warnings
    check["p90_yaw_deg"] += 1
    assert [w.code for w in evaluate(check).warnings] == ["loop_drift"]
    check["valid"] -= 1
    check["median_yaw_deg"] += 1
    v = evaluate(check)
    assert v.decision == "publish"
    assert {w.code for w in v.warnings} == {"no_loop_evidence", "loop_drift"}


@pytest.mark.parametrize("two_videos", [False, True])
def test_inspect_uses_accepted_poses_in_the_main_model(tmp_path, monkeypatch, two_videos):
    import pycolmap

    camera = pycolmap.Camera(
        model="PINHOLE", width=800, height=640, params=[800, 820, 400, 320], camera_id=1
    )
    poses = {f"mapping/{i:06}.jpg": (np.eye(3), np.array([-i, 0.0, 0.0])) for i in range(11)}
    if two_videos:
        # Video kedua mengulang nomor frame nol di ujung lintasan lainnya.
        poses["mapping/video2_000000.jpg"] = poses.pop("mapping/000010.jpg")
    model = posed_sfm._build_reference_model(list(poses), poses, camera)
    sfm = tmp_path / "sfm"
    (sfm / "models").mkdir(parents=True)
    model.write(sfm)
    (tmp_path / "results.csv").write_text(
        "query,ok,inliers,correspondences,center_xyz_model\n"
        'query/1.jpg,True,60,100,"[0,0,0]"\n'
        'query/2.jpg,True,50,100,"[1,0,0]"\n'
        'query/3.jpg,True,49,100,"[10,0,0]"\n'
        "query/4.jpg,False,0,0,\n",
        encoding="utf-8",
    )
    path = tmp_path / "inspect.json"
    monkeypatch.setattr(sys, "argv", ["inspect_map.py", str(tmp_path), "--json", str(path)])
    inspect_map.main()
    result = json.loads(path.read_text(encoding="utf-8"))
    assert result["accepted"] == 2
    assert result["test_span_fraction"] == pytest.approx(0.1)


def test_missing_timing_and_degenerate_pair_provide_no_evidence(tmp_path):
    paths = [tmp_path / p for p in ("global.h5", "features.h5", "matches.h5")]
    frames = {"a": {"t_ns": 0, "K": K}, "b": {"t_ns": 50_000_000_000, "K": K}, "c": {}}
    with (
        h5py.File(paths[0], "w") as glob,
        h5py.File(paths[1], "w") as feats,
        h5py.File(paths[2], "w") as matches,
    ):
        for name in frames:
            glob[name + "/global_descriptor"] = [1.0, 0]
            feats[name + "/keypoints"] = np.zeros((300, 2))
        matches[names_to_pair("a", "b") + "/matches0"] = np.arange(300)
    check = loop_check.check(frames, *paths)
    assert check["candidates"] == check["insufficient_geometry"] == 1
    assert check["missing_timing"] == 1
    assert check["valid"] == 0
    assert check["worst_pairs"] == []


def test_too_few_inliers_do_not_count_even_for_exact_matches():
    a, b = scene(np.eye(3), K)
    assert loop_check.visual_rotation(a[:100], b[:100], K, K) is None


def test_calibration_warning_does_not_reject_moderate_tail():
    v = evaluate({"valid": 25, "median_yaw_deg": 2.5, "p90_yaw_deg": 6.8})
    assert v.decision == "publish"
    assert v.warnings == ()
