import math
from dataclasses import asdict, dataclass
from typing import Literal

MIN_TEST_PHOTOS = 5
MIN_ACCEPT_PERCENT = 70
MIN_PART_FRAMES = 10
MAX_MISALIGNED_PERCENT = 5
MAX_WEAK_FRAMES_PERCENT = 10
MAX_REPROJECTION_PX = 2.0
LOOP_CHECK_REJECTS = False
MIN_LOOP_PAIRS = 10
MAX_LOOP_YAW_DEG = 3.0
WARN_LOOP_YAW_DEG = 7.0
MIN_TEST_SPAN_FRACTION = 0.5


def _finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _format_boundaries(items: list[dict]) -> str:
    parts = []
    for item in items:
        frame_a = item.get("frame_a")
        frame_b = item.get("frame_b")
        raw = item.get("raw_matches")
        label = f"{frame_a}-{frame_b}" if frame_a and frame_b else "unknown"
        if isinstance(raw, int) and not isinstance(raw, bool):
            parts.append(f"{label} ({raw} raw matches)")
        else:
            parts.append(label)
    return ", ".join(parts)


@dataclass(frozen=True)
class Reason:
    code: str
    message: str


@dataclass(frozen=True)
class Verdict:
    decision: Literal["publish", "hold", "reject"]
    reasons: tuple[Reason, ...]
    queries: int
    accepted: int
    warnings: tuple[Reason, ...] = ()


def _format_visual_pairs(items: list[dict], value_key: str, unit: str) -> str:
    parts = []
    for item in items:
        frame_a = item.get("frame_a")
        frame_b = item.get("frame_b")
        val = item.get(value_key)
        label = f"{frame_a}-{frame_b}" if frame_a and frame_b else "unknown"
        if _finite_number(val):
            parts.append(f"{label} ({val} {unit})")
        else:
            parts.append(label)
    return ", ".join(parts)


def _visual_jump_reasons(check: dict, reasons: list[Reason], warnings: list[Reason]) -> bool:
    error = check.get("error")
    if isinstance(error, str) and error.strip():
        warnings.append(
            Reason(
                "visual_jump_unchecked",
                f"Visual jump check could not run: {error}",
            )
        )
        return False

    rejected = False
    raw_jumps = check.get("jumps")
    jumps = [j for j in raw_jumps if isinstance(j, dict)] if isinstance(raw_jumps, list) else []
    if jumps:
        rejected = True
        reasons.append(
            Reason(
                "visual_jump",
                f"Visual pose jump detected at {_format_visual_pairs(jumps, 'position_m', 'm')}",
            )
        )

    raw_rot = check.get("rotation_outliers")
    rot_outliers = [r for r in raw_rot if isinstance(r, dict)] if isinstance(raw_rot, list) else []
    if rot_outliers:
        warnings.append(
            Reason(
                "photo_rotation_outlier",
                "Large visual rotation mismatch detected at "
                f"{_format_visual_pairs(rot_outliers, 'rotation_deg', 'deg')}",
            )
        )
    return rejected


def _loop_reasons(check: dict, reasons: list[Reason], warnings: list[Reason]) -> bool:
    valid = check.get("valid")
    median = check.get("median_yaw_deg")
    p90 = check.get("p90_yaw_deg")
    if not isinstance(valid, int) or isinstance(valid, bool) or valid < 0:
        return False
    if valid < MIN_LOOP_PAIRS:
        warnings.append(
            Reason(
                "no_loop_evidence",
                f"Only {valid} visual loop pairs were verified. At least {MIN_LOOP_PAIRS} are "
                "needed to check drift. Return to previously scanned areas.",
            )
        )
    if valid and _finite_number(p90) and p90 > WARN_LOOP_YAW_DEG:
        warnings.append(
            Reason(
                "loop_drift",
                f"Visual loop yaw error reaches {p90:.2f} degrees at the 90th percentile. "
                "Check the return path for drift.",
            )
        )
    if valid >= MIN_LOOP_PAIRS and _finite_number(median) and median > MAX_LOOP_YAW_DEG:
        target = reasons if LOOP_CHECK_REJECTS else warnings
        target.append(
            Reason(
                "loop_inconsistent",
                f"ARCore rotation disagrees with the photos. Median yaw error is {median:.2f} "
                f"degrees over {valid} pairs (limit {MAX_LOOP_YAW_DEG} degrees). "
                "The map may be bent. Check for doubled walls in the 3D view.",
            )
        )
        return LOOP_CHECK_REJECTS
    return False


def evaluate(summary: dict) -> Verdict:
    inspect = summary.get("inspect") or {}
    queries = inspect.get("queries", 0)
    accepted = inspect.get("accepted", 0)
    raw_parts = inspect.get("parts") or []
    real_parts = 0
    tiny_count = 0
    tiny_frames = 0
    for index, part in enumerate(raw_parts):
        frames = part.get("frames") if isinstance(part, dict) else None
        # Potongan pertama (peta utama) dan catatan lama tanpa jumlah frame selalu dianggap nyata.
        if (
            index == 0
            or not isinstance(frames, int)
            or isinstance(frames, bool)
            or frames >= MIN_PART_FRAMES
        ):
            real_parts += 1
        else:
            tiny_count += 1
            tiny_frames += frames

    reasons = []
    warnings = []
    if real_parts > 1:
        reasons.append(Reason("map_fragmented", f"The map has {real_parts} disconnected parts"))
    if tiny_count:
        warnings.append(
            Reason(
                "small_fragments",
                f"{tiny_count} tiny disconnected parts ({tiny_frames} frames) were ignored",
            )
        )

    align = summary.get("align")
    over_1m_percent = align.get("residual_over_1m_percent") if isinstance(align, dict) else None
    arcore_misaligned = _finite_number(over_1m_percent) and over_1m_percent > MAX_MISALIGNED_PERCENT
    if arcore_misaligned:
        reasons.append(
            Reason(
                "arcore_misaligned",
                f"{over_1m_percent}% of photos are more than 1 m from their ARCore position; "
                f"at most {MAX_MISALIGNED_PERCENT}% is allowed",
            )
        )

    arcore_jump = False
    posed_inconsistent = False
    visual_jump = False
    loop_inconsistent = False
    run = summary.get("run")
    posed = (
        run.get("posed") if isinstance(run, dict) and run.get("mapper") == "arcore_posed" else None
    )
    if isinstance(posed, dict):
        jumps_info = posed.get("arcore_jumps")
        if isinstance(jumps_info, dict):
            jump_count = jumps_info.get("jump_count")
            if isinstance(jump_count, int) and not isinstance(jump_count, bool) and jump_count > 0:
                arcore_jump = True
                details = []
                max_speed = jumps_info.get("max_speed_mps")
                if _finite_number(max_speed):
                    details.append(f"max {max_speed} m/s")
                raw_jumps = jumps_info.get("jumps")
                if isinstance(raw_jumps, list):
                    jump_pairs = [
                        f"{j.get('frame_a')}-{j.get('frame_b')}"
                        for j in raw_jumps
                        if isinstance(j, dict) and j.get("frame_a") and j.get("frame_b")
                    ]
                    if jump_pairs:
                        details.append("at " + ", ".join(jump_pairs))
                suffix = f" ({'; '.join(details)})" if details else ""
                reasons.append(
                    Reason("arcore_jump", f"{jump_count} ARCore pose jump(s) detected{suffix}")
                )

        covis = posed.get("covisibility")
        raw_boundaries = covis.get("boundaries") if isinstance(covis, dict) else None
        boundaries = (
            [b for b in raw_boundaries if isinstance(b, dict)]
            if isinstance(raw_boundaries, list)
            else []
        )
        inconsistent = [b for b in boundaries if b.get("kind") == "inconsistent"]
        visual_gaps = [b for b in boundaries if b.get("kind") == "visual_gap"]
        if inconsistent:
            posed_inconsistent = True
            reasons.append(
                Reason(
                    "posed_inconsistent_block",
                    f"Map has {len(inconsistent)} visually inconsistent block boundary(ies): "
                    f"{_format_boundaries(inconsistent)}",
                )
            )
        elif visual_gaps:
            warnings.append(
                Reason(
                    "visual_gap_bridged_by_arcore",
                    f"Visual gap between frames {_format_boundaries(visual_gaps)}; "
                    "this connection relies only on ARCore poses",
                )
            )

        weak_percent = posed.get("weak_frames_percent")
        if _finite_number(weak_percent) and weak_percent > MAX_WEAK_FRAMES_PERCENT:
            warnings.append(
                Reason(
                    "posed_weak_frames",
                    f"{weak_percent}% of photos have fewer than 50 3D points; "
                    f"warning threshold is {MAX_WEAK_FRAMES_PERCENT}%",
                )
            )

        reproj_px = posed.get("mean_reprojection_error_px")
        if _finite_number(reproj_px) and reproj_px > MAX_REPROJECTION_PX:
            warnings.append(
                Reason(
                    "posed_high_reprojection",
                    f"Mean reprojection error is {reproj_px} px; "
                    f"warning threshold is {MAX_REPROJECTION_PX} px",
                )
            )

        vj = posed.get("visual_jump")
        if isinstance(vj, dict):
            visual_jump = _visual_jump_reasons(vj, reasons, warnings)

        loop = posed.get("loop_check")
        if isinstance(loop, dict):
            loop_inconsistent = _loop_reasons(loop, reasons, warnings)

    span = inspect.get("test_span_fraction")
    if _finite_number(span) and 0 <= span < MIN_TEST_SPAN_FRACTION:
        warnings.append(
            Reason(
                "test_photos_clustered",
                f"Accepted test photos span {span:.1%} of the route's main axis. "
                "Take test photos along the route, including its far end.",
            )
        )

    low_acceptance = queries >= MIN_TEST_PHOTOS and accepted * 100 < queries * MIN_ACCEPT_PERCENT
    if queries == 0:
        reasons.append(Reason("no_test_photos", "No test photos were provided"))
    elif queries < MIN_TEST_PHOTOS:
        reasons.append(
            Reason(
                "too_few_test_photos",
                f"Only {queries} test photos; at least {MIN_TEST_PHOTOS} are required",
            )
        )
    elif low_acceptance:
        reasons.append(
            Reason(
                "low_acceptance",
                f"{accepted} of {queries} test photos were accepted; "
                f"at least {MIN_ACCEPT_PERCENT}% are required",
            )
        )
    decision = (
        "reject"
        if real_parts > 1
        or arcore_misaligned
        or arcore_jump
        or posed_inconsistent
        or visual_jump
        or loop_inconsistent
        or low_acceptance
        else "hold"
        if reasons
        else "publish"
    )
    return Verdict(decision, tuple(reasons), queries, accepted, tuple(warnings))


def as_dict(v: Verdict) -> dict:
    return {
        "decision": v.decision,
        "reasons": [asdict(reason) for reason in v.reasons],
        "warnings": [asdict(warning) for warning in v.warnings],
        "queries": v.queries,
        "accepted": v.accepted,
    }


def reject_text(v: Verdict) -> str:
    return "Rejected by the test-photo gate: " + "; ".join(reason.message for reason in v.reasons)
