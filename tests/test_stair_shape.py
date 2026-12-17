"""Uji fungsi murni tingkat lantai, bentuk tangga, gabungan pose, dan selisih."""

import itertools
import math

import numpy as np
import pytest

from server.mapset_math import Pose4
from server.stair_shape import LEVEL_BAND_M, Estimate, combine, levels, offset, stair_shape

STRAIGHT = [(0.0, 0.0, 4.0), (0.0, 7.0, 0.0)]
ONE_LANDING = [(0.0, 0.0, 4.0), (0.0, 4.0, 2.0), (2.0, 4.0, 2.0), (2.0, 0.0, 0.0)]
TWO_LANDINGS = [
    (0.0, 0.0, 4.0),
    (0.0, 3.0, 2.6),
    (2.0, 3.0, 2.6),
    (2.0, 0.5, 1.4),
    (4.0, 0.5, 1.4),
    (4.0, 3.3, 0.0),
]
STAIRS = [STRAIGHT, ONE_LANDING, TWO_LANDINGS]


def _unit_xy(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    delta = np.array([b[0] - a[0], b[1] - a[1], 0.0])
    norm = float(np.linalg.norm(delta))
    return delta / norm if norm > 1e-9 else np.array([1.0, 0.0, 0.0])


def _sample_polyline(
    vertices: list[tuple[float, float, float]],
    *,
    step_m: float = 0.25,
    noise_m: float = 0.04,
    seed: int = 7,
) -> np.ndarray:
    pts = [np.array(v, dtype=float) for v in vertices]
    samples = [pts[0]]
    for a, b in itertools.pairwise(pts):
        dist = float(np.linalg.norm(b - a))
        n = max(1, round(dist / step_m))
        for i in range(1, n + 1):
            samples.append(a + (b - a) * (i / n))
    arr = np.asarray(samples, dtype=float)
    if noise_m > 0:
        rng = np.random.default_rng(seed)
        arr = arr + rng.normal(0.0, noise_m, size=arr.shape)
    return arr


def _walk_stairs(
    stairs: list[tuple[float, float, float]],
    *,
    seed: int = 7,
    walk_m: float = 5.0,
) -> np.ndarray:
    pts = [np.array(v, dtype=float) for v in stairs]
    before = pts[0] - walk_m * _unit_xy(pts[0], pts[1])
    after = pts[-1] + walk_m * _unit_xy(pts[-2], pts[-1])
    full = [tuple(before), *stairs, tuple(after)]
    return _sample_polyline(full, seed=seed)


def test_levels():
    assert LEVEL_BAND_M == 0.25
    path = _walk_stairs(ONE_LANDING, seed=11)
    lv = levels(path[:, 2])
    assert lv is not None
    upper, lower = lv
    assert upper == pytest.approx(4.0, abs=0.1)
    assert lower == pytest.approx(0.0, abs=0.1)

    flat = _sample_polyline([(0.0, 0.0, 1.5), (12.0, 0.0, 1.5)], seed=12)
    assert levels(flat[:, 2]) is None

    too_short = _walk_stairs([(0.0, 0.0, 1.5), (0.0, 3.0, 0.0)], seed=13)
    assert levels(too_short[:, 2]) is None

    too_tall = _walk_stairs([(0.0, 0.0, 8.0), (0.0, 14.0, 0.0)], seed=14)
    assert levels(too_tall[:, 2]) is None


@pytest.mark.parametrize("stairs", STAIRS)
def test_shape_matches_the_stairs(stairs):
    path = _walk_stairs(stairs, seed=21)
    lv = levels(path[:, 2])
    assert lv is not None
    got = stair_shape(path, *lv)
    assert got is not None
    expected = np.asarray(stairs, dtype=float)
    assert got.shape == expected.shape
    assert float(np.max(np.abs(got - expected))) <= 0.3


@pytest.mark.parametrize("stairs", STAIRS)
def test_shape_ignores_direction(stairs):
    down = _walk_stairs(stairs, seed=31)
    lv = levels(down[:, 2])
    assert lv is not None
    ref = stair_shape(down, *lv)
    assert ref is not None

    up = down[::-1].copy()
    got_up = stair_shape(up, *lv)
    assert got_up is not None
    assert got_up.shape == ref.shape
    assert got_up[0, 2] > got_up[-1, 2]
    assert float(np.max(np.abs(got_up - ref))) <= 0.3

    round_trip = np.vstack([up, down[1:]])
    got_round = stair_shape(round_trip, *lv)
    assert got_round is not None
    assert got_round.shape == ref.shape
    assert got_round[0, 2] > got_round[-1, 2]
    assert float(np.max(np.abs(got_round - ref))) <= 0.3


@pytest.mark.parametrize("stairs", [ONE_LANDING, TWO_LANDINGS])
def test_landing_stays_flat(stairs):
    path = _walk_stairs(stairs, seed=41)
    lv = levels(path[:, 2])
    assert lv is not None
    got = stair_shape(path, *lv)
    assert got is not None
    assert len(got) == len(stairs)
    for i in range(1, len(got) - 1, 2):
        assert got[i, 2] == got[i + 1, 2]


def test_incomplete_crossing():
    partial = _sample_polyline(
        [(-5.0, 0.0, 4.0), (0.0, 0.0, 4.0), (0.0, 4.0, 2.0), (2.0, 4.0, 2.0)],
        seed=51,
    )
    assert stair_shape(partial, 4.0, 0.0) is None


def test_combine_wraps_the_heading():
    foot = np.array([[0.0, 0.0, 0.0]])
    a = Estimate(Pose4(0.0, 0.0, 0.0, 170.0), 10, foot)
    b = Estimate(Pose4(0.0, 0.0, 0.0, -170.0), 10, foot)
    pose, _ = combine([a, b])
    assert abs(abs(pose.yaw_deg) - 180.0) < 1e-6


def test_combine_averages_at_the_foot():
    foot = np.array([20.0, 0.0, 0.0])
    target = np.array([5.0, 3.0, -4.0])

    def pose_fixing_foot(yaw: float) -> Pose4:
        rotated = Pose4(0.0, 0.0, 0.0, yaw).apply(foot)
        t = target - rotated
        return Pose4(*map(float, t), yaw)

    p1 = pose_fixing_foot(10.0)
    p2 = pose_fixing_foot(20.0)
    combined, median_foot = combine(
        [
            Estimate(p1, 15, foot[None, :]),
            Estimate(p2, 15, foot[None, :]),
        ]
    )
    assert median_foot == pytest.approx(foot)
    assert combined.apply(foot) == pytest.approx(target, abs=1e-6)
    assert combined.yaw_deg == pytest.approx(15.0, abs=1e-6)


def test_offset_is_measured_at_the_foot():
    foot = np.array([20.0, 0.0, 0.0])
    a = Pose4(0.0, 0.0, 0.0, 0.0)
    b = Pose4(0.0, 0.0, 0.0, 1.0)
    horiz, vert, yaw = offset(a, b, foot)
    expected = 2.0 * 20.0 * math.sin(math.radians(0.5))
    assert horiz == pytest.approx(expected, abs=0.01)
    assert vert == pytest.approx(0.0, abs=1e-9)
    assert yaw == pytest.approx(1.0, abs=1e-9)
