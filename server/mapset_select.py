"""Pemilihan anggota berdasarkan bukti visual dan jarak di kerangka M."""

import math
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Literal

MAX_CANDIDATES = 4
DISAGREE_M = 1.0
MARGIN = 2.0
OTHER_FLOOR_RATIO = 2.0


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


@dataclass(frozen=True)
class FloorChoice:
    index: int
    reason: Literal["low_inliers", "ambiguous_member", "other_floor"] | None
    other_index: int | None


def floor_shortlist(
    scores: Sequence[tuple[str, float]],
    allowed: Collection[str],
    hint: str | None,
    *,
    compare: bool,
    limit: int = MAX_CANDIDATES,
) -> list[str]:
    selected = shortlist([pair for pair in scores if pair[0] in allowed], hint, limit)
    if compare and len(selected) < limit:
        others = [pair for pair in scores if pair[0] not in allowed]
        selected.extend(shortlist(others, None, limit - len(selected)))
    return selected


def choose_on_floor(answers: Sequence[Answer], allowed: Collection[str]) -> FloorChoice:
    indices = [i for i, a in enumerate(answers) if a.area_id in allowed]
    choice = choose([answers[i] for i in indices])
    index = indices[choice.index]
    rivals = (
        i
        for i, a in enumerate(answers)
        if a.area_id not in allowed and a.ok and a.position_m is not None
    )
    other = max(rivals, key=lambda i: answers[i].inliers, default=None)
    if other is not None and answers[other].inliers >= OTHER_FLOOR_RATIO * answers[index].inliers:
        return FloorChoice(index, "other_floor", other)
    return FloorChoice(index, choice.reason, None)
