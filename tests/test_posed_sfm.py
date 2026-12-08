import math
import sys
from collections import Counter
from pathlib import Path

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
