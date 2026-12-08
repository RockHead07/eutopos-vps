import math
from dataclasses import asdict, dataclass
from typing import Literal

MIN_TEST_PHOTOS = 5
MIN_ACCEPT_PERCENT = 70
MIN_PART_FRAMES = 10
MAX_MISALIGNED_PERCENT = 5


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
    arcore_misaligned = (
        isinstance(over_1m_percent, (int, float))
        and not isinstance(over_1m_percent, bool)
        and math.isfinite(over_1m_percent)
        and over_1m_percent > MAX_MISALIGNED_PERCENT
    )
    if arcore_misaligned:
        reasons.append(
            Reason(
                "arcore_misaligned",
                f"{over_1m_percent}% of photos are more than 1 m from their ARCore position; "
                f"at most {MAX_MISALIGNED_PERCENT}% is allowed",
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
        if real_parts > 1 or arcore_misaligned or low_acceptance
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
