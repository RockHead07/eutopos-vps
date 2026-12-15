"""Pemilihan anggota berdasarkan bukti visual dan jarak di kerangka M."""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

MAX_CANDIDATES = 4
DISAGREE_M = 1.0
MARGIN = 2.0


def shortlist(
    scores: Sequence[tuple[str, float]], hint: str | None, limit: int = MAX_CANDIDATES
) -> list[str]:
    ranked = [area for area, _ in sorted(scores, key=lambda pair: pair[1], reverse=True)]
    selected = ranked[:limit]
    if selected and hint in ranked[limit:]:
        selected[-1] = hint
    return selected


@dataclass(frozen=True)
class Answer:
    area_id: str
    ok: bool
    inliers: int
    position_m: tuple[float, float, float] | None


@dataclass(frozen=True)
class Choice:
    index: int
    reason: Literal["low_inliers", "ambiguous_member"] | None


def choose(answers: Sequence[Answer]) -> Choice:
    if not answers:
        raise ValueError("no answers")
    valid = [i for i, a in enumerate(answers) if a.ok and a.position_m is not None]
    index = max(valid or range(len(answers)), key=lambda i: answers[i].inliers)
    if not valid:
        return Choice(index, "low_inliers")
    best = answers[index]
    for i in valid:
        rival = answers[i]
        if (
            math.dist(best.position_m, rival.position_m) > DISAGREE_M
            and best.inliers < MARGIN * rival.inliers
        ):
            return Choice(index, "ambiguous_member")
    return Choice(index, None)
