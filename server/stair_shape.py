"""Fungsi murni untuk tingkat lantai, bentuk tangga, gabungan pose, dan selisih."""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from server.mapset_math import Pose4

LEVEL_BAND_M = 0.25
MIN_RISE_M = 2.0
MAX_RISE_M = 6.0
MOUTH_MARGIN_M = 0.2
LANDING_MAX_Z_RANGE_M = 0.3
LANDING_MIN_LENGTH_M = 1.2
LANDING_MIN_MARGIN_M = 0.5
LANDING_MERGE_Z_M = 0.15
FLIGHT_TRIM_M = 0.25
FLIGHT_MIN_POINTS = 4
FLIGHT_MIN_Z_RANGE_M = 0.3


@dataclass(frozen=True)
class Estimate:
    pose: Pose4  # pose peta lantai lain di kerangka acuan
    weight: int  # foto sepakat terkecil di antara kedua lantai
    foot: np.ndarray  # (n, 3), posisi foto sepakat di kerangka peta lantai lain


def levels(z: np.ndarray) -> tuple[float, float] | None:
    """(atas, bawah) dari tinggi HP, atau None bila bedanya di luar 2 sampai 6 m."""
    vals = np.asarray(z, dtype=float)
    vals = vals[np.isfinite(vals)]
    if vals.size < 2:
        return None
    hi_seed = float(np.percentile(vals, 99))
    lo_seed = float(np.percentile(vals, 1))
    upper_band = vals[vals >= hi_seed - 2.0 * LEVEL_BAND_M]
    lower_band = vals[vals <= lo_seed + 2.0 * LEVEL_BAND_M]
    if upper_band.size == 0 or lower_band.size == 0:
        return None
    upper = float(np.median(upper_band))
    lower = float(np.median(lower_band))
    upper_refined = vals[np.abs(vals - upper) <= LEVEL_BAND_M]
    lower_refined = vals[np.abs(vals - lower) <= LEVEL_BAND_M]
    if upper_refined.size > 0:
        upper = float(np.median(upper_refined))
    if lower_refined.size > 0:
        lower = float(np.median(lower_refined))
    rise = upper - lower
    if not (MIN_RISE_M <= rise <= MAX_RISE_M):
        return None
    return upper, lower


def _first_crossing(pts: np.ndarray, upper: float, lower: float) -> np.ndarray | None:
    last_side = 0
    last_idx = -1
    for idx, z in enumerate(pts[:, 2]):
        if z > upper - MOUTH_MARGIN_M:
            side = 1
        elif z < lower + MOUTH_MARGIN_M:
            side = -1
        else:
            continue
        if last_side == 0 or side == last_side:
            last_side = side
            last_idx = idx
        else:
            cross = pts[last_idx : idx + 1]
            return cross[::-1].copy() if last_side == -1 else cross.copy()
    return None


def _find_landings(cross: np.ndarray, upper: float, lower: float) -> list[tuple[int, int, float]]:
    n = len(cross)
    z = cross[:, 2]
    xy = cross[:, :2]
    candidates: list[tuple[float, int, int, float]] = []
    for i in range(n - 1):
        z_min = float(z[i])
        z_max = z_min
        for j in range(i + 1, n):
            zj = float(z[j])
            if zj < z_min:
                z_min = zj
            elif zj > z_max:
                z_max = zj
            if z_max - z_min > LANDING_MAX_Z_RANGE_M:
                break
            length = float(math.hypot(xy[j, 0] - xy[i, 0], xy[j, 1] - xy[i, 1]))
            if length < LANDING_MIN_LENGTH_M:
                continue
            med_z = float(np.median(z[i : j + 1]))
            if med_z < lower + LANDING_MIN_MARGIN_M or med_z > upper - LANDING_MIN_MARGIN_M:
                continue
            candidates.append((length, i, j, med_z))

    candidates.sort(key=lambda item: (item[0], item[2] - item[1], -item[1]), reverse=True)
    selected: list[tuple[int, int, float]] = []
    for _, i, j, med_z in candidates:
        if any(not (j < si or i > sj) for si, sj, _ in selected):
            continue
        selected.append((i, j, med_z))

    selected.sort(key=lambda item: item[0])
    merged: list[tuple[int, int, float]] = []
    for i, j, med_z in selected:
        if merged and abs(med_z - merged[-1][2]) <= LANDING_MERGE_Z_M:
            prev_i = merged[-1][0]
            merged[-1] = (prev_i, j, float(np.median(z[prev_i : j + 1])))
        else:
            merged.append((i, j, med_z))
    return merged


def _fit_flight_endpoints(
    seg: np.ndarray, z_start: float, z_end: float
) -> tuple[tuple[float, float], tuple[float, float]] | None:
    z_hi = max(z_start, z_end)
    z_lo = min(z_start, z_end)
    mid = seg[(seg[:, 2] < z_hi - FLIGHT_TRIM_M) & (seg[:, 2] > z_lo + FLIGHT_TRIM_M)]
    if len(mid) < FLIGHT_MIN_POINTS:
        return None
    mz = mid[:, 2]
    if float(mz.max() - mz.min()) <= FLIGHT_MIN_Z_RANGE_M:
        return None
    z_mean = float(np.mean(mz))
    dz = mz - z_mean
    denom = float(np.dot(dz, dz))
    if denom <= 1e-12:
        return None
    x_mean = float(np.mean(mid[:, 0]))
    y_mean = float(np.mean(mid[:, 1]))
    sx = float(np.dot(dz, mid[:, 0] - x_mean)) / denom
    sy = float(np.dot(dz, mid[:, 1] - y_mean)) / denom
    start_xy = (x_mean + sx * (z_start - z_mean), y_mean + sy * (z_start - z_mean))
    end_xy = (x_mean + sx * (z_end - z_mean), y_mean + sy * (z_end - z_mean))
    return start_xy, end_xy


def stair_shape(path: np.ndarray, upper: float, lower: float) -> np.ndarray | None:
    """Titik tangga (k, 3) dari atas ke bawah pada tinggi HP, atau None bila tidak lengkap."""
    pts = np.asarray(path, dtype=float)
    if pts.ndim != 2 or pts.shape[1] != 3 or len(pts) < 2:
        return None
    cross = _first_crossing(pts, upper, lower)
    if cross is None:
        return None

    landings = _find_landings(cross, upper, lower)
    anchors: list[tuple[int, float]] = [(0, float(upper))]
    for li, lj, lz in landings:
        anchors.append((li, lz))
        anchors.append((lj, lz))
    anchors.append((len(cross) - 1, float(lower)))

    vertices = np.array(
        [[cross[idx, 0], cross[idx, 1], target_z] for idx, target_z in anchors],
        dtype=float,
    )

    for k in range(0, len(anchors), 2):
        idx_a, za = anchors[k]
        idx_b, zb = anchors[k + 1]
        fitted = _fit_flight_endpoints(cross[idx_a : idx_b + 1], za, zb)
        if fitted is not None:
            (xa, ya), (xb, yb) = fitted
            vertices[k, 0], vertices[k, 1] = xa, ya
            vertices[k + 1, 0], vertices[k + 1, 1] = xb, yb

    return vertices


def combine(estimates: Sequence[Estimate]) -> tuple[Pose4, np.ndarray]:
    """Pose gabungan berbobot dan titik kaki tangga (3,) di kerangka peta lantai lain."""
    if not estimates:
        raise ValueError("estimates must not be empty")
    weights = np.array([float(e.weight) for e in estimates], dtype=float)
    total_w = float(np.sum(weights))
    if total_w <= 0:
        raise ValueError("total weight must be positive")
    all_feet = np.vstack([np.atleast_2d(np.asarray(e.foot, dtype=float)) for e in estimates])
    foot = np.median(all_feet, axis=0)
    angles = np.radians([e.pose.yaw_deg for e in estimates])
    yaw_deg = math.degrees(
        math.atan2(float(np.sum(weights * np.sin(angles))), float(np.sum(weights * np.cos(angles))))
    )
    targets = np.array([e.pose.apply(foot) for e in estimates], dtype=float)
    mean_target = np.sum(targets * weights[:, None], axis=0) / total_w
    t = mean_target - Pose4(0.0, 0.0, 0.0, yaw_deg).apply(foot)
    return Pose4(float(t[0]), float(t[1]), float(t[2]), yaw_deg), foot


def offset(a: Pose4, b: Pose4, foot: np.ndarray) -> tuple[float, float, float]:
    """Selisih mendatar (m), tinggi (m), dan arah (derajat) di titik kaki. Ketiganya positif."""
    foot_arr = np.asarray(foot, dtype=float)
    diff = a.apply(foot_arr) - b.apply(foot_arr)
    horiz = float(math.hypot(diff[0], diff[1]))
    vert = float(abs(diff[2]))
    yaw = float(abs((a.yaw_deg - b.yaw_deg + 180.0) % 360.0 - 180.0))
    return horiz, vert, yaw
