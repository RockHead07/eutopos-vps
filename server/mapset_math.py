"""Pose metrik 4-DoF dan registrasi deterministik pasangan frame."""

from dataclasses import dataclass
from math import atan2, cos, degrees, hypot, radians, sin

import numpy as np

from server.align4dof import MIN_HORIZONTAL_FRACTION
from server.alignment import MIN_ARCORE_FRAMES
from server.quick_align import MAX_ARCORE_MEDIAN_RESIDUAL_M

INLIER_TRANSLATION_M = 0.3
INLIER_YAW_DEG = 3.0
MIN_INLIER_FRAMES = MIN_ARCORE_FRAMES
MIN_SPREAD_M = 3.0
MAX_MEDIAN_RESIDUAL_M = MAX_ARCORE_MEDIAN_RESIDUAL_M
TILT_WARN_DEG = 3.0


def _rotation(yaw_deg: float) -> np.ndarray:
    angle = radians(yaw_deg)
    c, s = cos(angle), sin(angle)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


@dataclass(frozen=True)
class Pose4:
    tx: float
    ty: float
    tz: float
    yaw_deg: float

    def __post_init__(self) -> None:
        yaw = (self.yaw_deg + 180) % 360 - 180
        object.__setattr__(self, "yaw_deg", 180.0 if yaw == -180 else yaw)

    def apply(self, p: np.ndarray) -> np.ndarray:
        return p @ _rotation(self.yaw_deg).T + (self.tx, self.ty, self.tz)

    def compose(self, other: "Pose4") -> "Pose4":
        t = self.apply(np.array([other.tx, other.ty, other.tz]))
        return Pose4(*map(float, t), self.yaw_deg + other.yaw_deg)

    def inverse(self) -> "Pose4":
        t = _rotation(-self.yaw_deg) @ -np.array([self.tx, self.ty, self.tz])
        return Pose4(*map(float, t), -self.yaw_deg)


IDENTITY = Pose4(0.0, 0.0, 0.0, 0.0)


def heading_deg(rotation_world_from_cam: np.ndarray) -> float | None:
    forward = rotation_world_from_cam[:, 2]
    length = np.linalg.norm(forward)
    if length < 1e-6 or hypot(forward[0], forward[1]) < MIN_HORIZONTAL_FRACTION * length:
        return None
    return degrees(atan2(forward[1], forward[0]))


@dataclass(frozen=True)
class FramePair:
    name: str
    center_b: np.ndarray
    heading_b: float
    center_a: np.ndarray
    heading_a: float
    tilt_deg: float


@dataclass(frozen=True)
class Registration:
    pose: Pose4 | None
    inlier_names: list[str]
    residuals_m: dict[str, float]
    median_residual_m: float | None
    spread_m: float
    tilt_deg_median: float | None
    passed: bool
    reasons: list[str]
    warnings: list[str]


def _spread(centers: np.ndarray) -> float:
    return float(np.linalg.norm(centers[:, None] - centers, axis=2).max())


def _residuals(pose: Pose4, a: np.ndarray, b: np.ndarray, headings: np.ndarray):
    distances = np.linalg.norm(a - pose.apply(b), axis=1)
    yaw_errors = np.abs((headings - pose.yaw_deg + 180) % 360 - 180)
    inliers = (distances <= INLIER_TRANSLATION_M) & (yaw_errors <= INLIER_YAW_DEG)
    return distances, inliers


def _refine(a: np.ndarray, b: np.ndarray, headings: np.ndarray) -> Pose4:
    a_xy = a[:, :2] - np.mean(a[:, :2], axis=0)
    b_xy = b[:, :2] - np.mean(b[:, :2], axis=0)
    # Solusi Kabsch 2D untuk rotasi murni: atan2 dari suku silang dan dot kovarians.
    cross = float(np.sum(b_xy[:, 0] * a_xy[:, 1] - b_xy[:, 1] * a_xy[:, 0]))
    dot = float(np.sum(b_xy * a_xy))
    if _spread(a) < 1.0 or hypot(cross, dot) < 1e-12:
        angles = np.radians(headings)
        yaw = degrees(atan2(np.sin(angles).mean(), np.cos(angles).mean()))
    else:
        yaw = degrees(atan2(cross, dot))
    t = np.mean(a - b @ _rotation(yaw).T, axis=0)
    return Pose4(*map(float, t), yaw)


def register_pairs(pairs: list[FramePair]) -> Registration:
    no_overlap = Registration(None, [], {}, None, 0.0, None, False, ["no_overlap"], [])
    if len(pairs) < 2:
        return no_overlap

    a = np.array([pair.center_a for pair in pairs])
    b = np.array([pair.center_b for pair in pairs])
    headings = np.array([pair.heading_a - pair.heading_b for pair in pairs])
    best = None
    best_score = (1, -np.inf)
    for center_a, center_b, yaw in zip(a, b, headings, strict=True):
        t = center_a - _rotation(yaw) @ center_b
        hypothesis = Pose4(*map(float, t), float(yaw))
        distances, inliers = _residuals(hypothesis, a, b, headings)
        count = int(inliers.sum())
        if count < 2:
            continue
        score = (count, -float(np.median(distances[inliers])))
        if score > best_score:
            best, best_score = inliers, score
    if best is None:
        return no_overlap

    pose = _refine(a[best], b[best], headings[best])
    distances, inliers = _residuals(pose, a, b, headings)
    hits = [p for p, hit in zip(pairs, inliers, strict=True) if hit]
    if len(hits) < 2:
        return no_overlap
    spread = _spread(a[inliers])
    median = float(np.median(distances[inliers]))
    tilt = float(np.median([p.tilt_deg for p in hits]))
    reasons = []
    if len(hits) < MIN_INLIER_FRAMES:
        reasons.append("too_few_inliers")
    if spread < MIN_SPREAD_M:
        reasons.append("spread_too_small")
    if median > MAX_MEDIAN_RESIDUAL_M:
        reasons.append("residual_too_large")
    return Registration(
        pose,
        [p.name for p in hits],
        {p.name: float(d) for p, d in zip(pairs, distances, strict=True)},
        median,
        spread,
        tilt,
        not reasons,
        reasons,
        ["tilt"] if tilt > TILT_WARN_DEG else [],
    )
