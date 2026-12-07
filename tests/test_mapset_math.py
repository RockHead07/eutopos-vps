import numpy as np
import pytest

from server.mapset_math import FramePair, Pose4, heading_deg, register_pairs


def pairs_for(pose, count=40, *, seed=24, width=8.0, noisy=False, outliers=0, tilt=0.0):
    rng = np.random.default_rng(seed)
    points = rng.uniform(-0.5, 0.5, (count, 3)) * [width, width, 0.5]
    headings = rng.uniform(-180, 180, count)
    mapped = pose.apply(points)
    target_headings = headings + pose.yaw_deg
    if noisy:
        mapped += rng.normal(0, 0.03, mapped.shape)
        target_headings += rng.normal(0, 0.5, count)
    if outliers:
        mapped[:outliers] = rng.uniform(-15, 15, (outliers, 3))
        target_headings[:outliers] = rng.uniform(-180, 180, outliers)
    return [
        FramePair(str(i), b, heading_b, a, heading_a, tilt)
        for i, (b, heading_b, a, heading_a) in enumerate(
            zip(points, headings, mapped, target_headings, strict=True)
        )
    ]


def test_compose_and_inverse_round_trip():
    pose = Pose4(1.0, -2.0, 0.5, 120.0)
    x = np.array([[1.0, -2.0, 3.0], [-2.0, 3.0, 4.0]])
    np.testing.assert_allclose(pose.compose(pose.inverse()).apply(x), x, atol=1e-9)


def test_yaw_is_wrapped():
    assert Pose4(0, 0, 0, 190.0).yaw_deg == -170.0
    assert Pose4(0, 0, 0, -180.0).yaw_deg == 180.0


def test_register_recovers_known_pose_with_noise_and_outliers():
    pose = Pose4(3.2, -1.5, 4.1, 37.0)
    result = register_pairs(pairs_for(pose, noisy=True, outliers=12))
    assert result.passed
    assert len(result.inlier_names) == 28
    assert np.linalg.norm(result.pose.apply(np.zeros(3)) - pose.apply(np.zeros(3))) <= 0.02
    assert result.pose.yaw_deg == pytest.approx(pose.yaw_deg, abs=0.2)


def test_register_near_180_degrees():
    pose = Pose4(3.2, -1.5, 4.1, 179.5)
    result = register_pairs(pairs_for(pose, noisy=True))
    assert result.passed
    assert result.pose.yaw_deg == pytest.approx(pose.yaw_deg, abs=0.2)


def test_register_reports_too_few_inliers():
    result = register_pairs(pairs_for(Pose4(0, 0, 0, 10), 8))
    assert not result.passed
    assert "too_few_inliers" in result.reasons
    assert result.pose is not None


def test_register_reports_small_spread():
    result = register_pairs(pairs_for(Pose4(0, 0, 0, 10), 20, width=1))
    assert not result.passed
    assert "spread_too_small" in result.reasons


def test_register_warns_tilt():
    result = register_pairs(pairs_for(Pose4(0, 0, 0, 10), 20, tilt=4.0))
    assert result.passed
    assert result.warnings == ["tilt"]


@pytest.mark.parametrize("count", [0, 1])
def test_register_no_overlap(count):
    result = register_pairs(pairs_for(Pose4(0, 0, 0, 10), count))
    assert result.pose is None
    assert result.reasons == ["no_overlap"]


def test_heading_none_when_looking_straight_down():
    assert heading_deg(np.diag([1.0, -1.0, -1.0])) is None
