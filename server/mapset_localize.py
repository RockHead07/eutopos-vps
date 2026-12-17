"""Lokalisasi pada satu cuplikan MapSet per permintaan."""

import time
from dataclasses import asdict, dataclass
from typing import Annotated, Literal

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel

from server.contract import MAPSET_CONTRACT_VERSION
from server.localize_common import (
    LocalizeResponse,
    MultiLocalizeResponse,
    _logged_localize,
    _logged_localize_multi,
    _parse_prior,
    _read_photo,
    camera_for,
    multi_cameras,
    multi_outcome,
    read_multi,
    single_response,
)
from server.localizer import QueryFeatures
from server.mapset_select import Answer, choose, choose_on_floor, floor_shortlist, shortlist
from server.mapset_serving import Member, ServedSet, serving_map_set, snapshot

router = APIRouter(prefix="/v2")


class MapSetCandidate(BaseModel):
    area_id: str
    status: Literal["ok", "failed"]
    inliers: int


class LocalizeV2Response(LocalizeResponse):
    contract_version: int = MAPSET_CONTRACT_VERSION
    map_set: str
    map_set_revision: str
    reason: Literal["low_inliers", "ambiguous_member"] | None
    candidates: list[MapSetCandidate]


class FilteredLocalizeV2Response(LocalizeV2Response):
    reason: Literal["low_inliers", "ambiguous_member", "other_floor"] | None
    other_area_id: str | None


@dataclass(frozen=True)
class FloorFilter:
    area_ids: list[str]
    compare_floors: bool


def _floor_filter(served, area_ids, compare_floors) -> FloorFilter | None:
    if area_ids is None:
        return None
    if not any(m.plan.area_id in area_ids for m in served.members):
        raise HTTPException(409, "floor is not served")
    return FloorFilter(area_ids, compare_floors)


def health(state) -> dict | None:
    if not (slug := serving_map_set()):
        return None
    served, error = snapshot(state)
    return {
        "slug": slug,
        "revision": served.revision if served else None,
        "error": error,
        "members": [
            {"area_id": m.plan.area_id, "label": m.plan.label, "map_version": m.plan.map_version}
            for m in served.members
        ]
        if served
        else [],
        "skipped": [asdict(item) for item in served.skipped] if served else [],
    }


def _ready(request: Request) -> ServedSet:
    if not serving_map_set():
        raise HTTPException(404, "map set mode is off")
    served, error = snapshot(request.app.state)
    if served is None:
        raise HTTPException(503, error or "map set is loading")
    if not served.members:
        raise HTTPException(503, "no map set member is ready")
    return served


def set_candidates(
    served: ServedSet,
    images: list[np.ndarray],
    hint: str | None,
    *,
    timings: dict | None = None,
    floor: FloorFilter | None = None,
) -> list[tuple[Member, list[QueryFeatures]]]:
    """Ekstrak sekali per konfigurasi, termasuk untuk peta dengan ambang ALIKED lama."""
    features = {}
    scores = []
    by_area = {}
    for member in served.members:
        if floor and not floor.compare_floors and member.plan.area_id not in floor.area_ids:
            continue
        loc = member.localizer
        key = loc.feature_key
        if key not in features:
            features[key] = loc.extract(images)
            if timings is not None:
                for q in features[key]:
                    for stage in ("prep", "global", "local"):
                        timings[stage] = timings.get(stage, 0.0) + q.t.get(stage, 0.0)
        queries = features[key]
        desc = np.stack([q.global_desc for q in queries])
        area = member.plan.area_id
        scores.append((area, float(np.max(loc.global_scores(desc)))))
        by_area[area] = (member, queries)
    selected = (
        floor_shortlist(scores, floor.area_ids, hint, compare=floor.compare_floors)
        if floor
        else shortlist(scores, hint)
    )
    return [by_area[area] for area in selected]


def _v2_fields(served, answers, hint, reason, entry, timings, start, floor, choice):
    candidates = [
        MapSetCandidate(area_id=a.area_id, status="ok" if a.ok else "failed", inliers=a.inliers)
        for a in answers
    ]
    entry.update(
        reason=reason,
        map_set_log={
            "map_set": served.plan.slug,
            "hint": hint,
            "candidates": {a.area_id: a.inliers for a in answers},
        },
    )
    extra = {}
    if floor:
        entry["map_set_log"].update(asdict(floor))
        other = choice.other_index
        extra["other_area_id"] = answers[other].area_id if other is not None else None
    timings["total"] = time.perf_counter() - start
    return dict(
        contract_version=MAPSET_CONTRACT_VERSION,
        map_set=served.plan.slug,
        map_set_revision=served.revision,
        reason=reason,
        candidates=candidates,
        **extra,
        t_s={k: round(v, 3) for k, v in timings.items()},
    )


def _single(state, served, image, intrinsics, prior, hint, entry, floor):
    prior_xy, radius = _parse_prior(*prior)
    rgb, data, given = _read_photo(image, *intrinsics, entry)
    answers, responses = [], []
    timings = {"match": 0.0}
    with state.lock:
        start = time.perf_counter()
        for member, queries in set_candidates(served, [rgb], hint, timings=timings, floor=floor):
            plan, loc = member.plan, member.localizer
            camera, source = camera_for(loc, rgb, data, *intrinsics, given)
            kwargs = {}
            if prior_xy is not None:
                xy = plan.pose.inverse().apply(np.array([*prior_xy, 0.0]))[:2]
                kwargs = dict(prior_xy=tuple(xy), prior_radius_m=radius)
            result = loc.localize_query(queries[0], camera, **kwargs)
            timings["match"] += result.t.get("match", 0.0)
            resp = single_response(result, source, member.to_set, plan.area_id, plan.map_version)
            position = tuple(resp.pose_building.position) if resp.pose_building else None
            answers.append(Answer(plan.area_id, result.ok, result.inliers, position))
            responses.append(resp)
    choice = choose_on_floor(answers, floor.area_ids) if floor else choose(answers)
    best = responses[choice.index].model_dump()
    if choice.reason:
        best.update(
            status="failed", pose_model=None, pose_building=None, area_id=None, map_version=None
        )
    entry.update(area_id=best["area_id"], map_version=best["map_version"])
    best.update(
        _v2_fields(served, answers, hint, choice.reason, entry, timings, start, floor, choice)
    )
    return FilteredLocalizeV2Response(**best) if floor else LocalizeV2Response(**best)


@router.post("/localize")
def localize(
    request: Request,
    served: Annotated[ServedSet, Depends(_ready)],
    image: Annotated[UploadFile, File()],
    fx: Annotated[float | None, Form(gt=0)] = None,
    fy: Annotated[float | None, Form(gt=0)] = None,
    cx: Annotated[float | None, Form(gt=0)] = None,
    cy: Annotated[float | None, Form(gt=0)] = None,
    prior_x: Annotated[float | None, Form()] = None,
    prior_y: Annotated[float | None, Form()] = None,
    prior_radius_m: Annotated[float | None, Form()] = None,
    hint_area_id: Annotated[str | None, Form()] = None,
    area_ids: Annotated[list[str] | None, Form(max_length=8)] = None,
    compare_floors: Annotated[bool, Form()] = False,
) -> FilteredLocalizeV2Response | LocalizeV2Response:
    entry = {}
    return _logged_localize(
        entry,
        lambda: _single(
            request.app.state,
            served,
            image,
            (fx, fy, cx, cy),
            (prior_x, prior_y, prior_radius_m),
            hint_area_id,
            entry,
            _floor_filter(served, area_ids, compare_floors),
        ),
    )


class MultiLocalizeV2Response(MultiLocalizeResponse):
    contract_version: int = MAPSET_CONTRACT_VERSION
    map_set: str
    map_set_revision: str
    reason: Literal["no_consensus", "ambiguous_member"] | None
    candidates: list[MapSetCandidate]


class FilteredMultiLocalizeV2Response(MultiLocalizeV2Response):
    reason: Literal["no_consensus", "ambiguous_member", "other_floor"] | None
    other_area_id: str | None


def _multi(state, served, uploads, frames, hint, entry, floor):
    rgbs, raw_bytes, meta = read_multi(uploads, frames, entry, v2=True)
    timings = {"match": 0.0}
    answers, outcomes, totals = [], [], []
    with state.lock:
        start = time.perf_counter()
        for member, queries in set_candidates(served, rgbs, hint, timings=timings, floor=floor):
            plan, loc = member.plan, member.localizer
            cameras, sources = multi_cameras(loc, rgbs, raw_bytes, meta)
            results = [loc.localize_query(q, cam) for q, cam in zip(queries, cameras, strict=True)]
            timings["match"] += sum(r.t.get("match", 0.0) for r in results)
            outcome = multi_outcome(
                results,
                meta,
                sources,
                member.to_set,
                plan.area_id,
                plan.map_version,
                time.perf_counter() - start,
            )
            outcomes.append(outcome)
            total = sum(r.inliers for r in results)
            totals.append((total, sum(r.correspondences for r in results)))
            ok = outcome.response.status == "ok"
            votes = outcome.agreeing_inliers if ok else total
            answers.append(Answer(plan.area_id, ok, votes, outcome.position_m))

    choice = choose_on_floor(answers, floor.area_ids) if floor else choose(answers)
    reason = "no_consensus" if choice.reason == "low_inliers" else choice.reason
    best = outcomes[choice.index].response.model_dump()
    if reason:
        best.update(
            status="not_found",
            alignment=None,
            pose_model=None,
            pose_building=None,
            area_id=None,
            map_version=None,
        )
        for frame in best["frames"]:
            frame["pose_building"] = None
    entry.update(area_id=best["area_id"], map_version=best["map_version"])
    best.update(_v2_fields(served, answers, hint, reason, entry, timings, start, floor, choice))
    response = FilteredMultiLocalizeV2Response if floor else MultiLocalizeV2Response
    return response(**best), *totals[choice.index]


@router.post("/localize-multi")
def localize_multi(
    request: Request,
    served: Annotated[ServedSet, Depends(_ready)],
    frames: Annotated[str, Form()],
    image_0: Annotated[UploadFile | None, File()] = None,
    image_1: Annotated[UploadFile | None, File()] = None,
    image_2: Annotated[UploadFile | None, File()] = None,
    image_3: Annotated[UploadFile | None, File()] = None,
    image_4: Annotated[UploadFile | None, File()] = None,
    image_5: Annotated[UploadFile | None, File()] = None,
    hint_area_id: Annotated[str | None, Form()] = None,
    area_ids: Annotated[list[str] | None, Form(max_length=8)] = None,
    compare_floors: Annotated[bool, Form()] = False,
) -> FilteredMultiLocalizeV2Response | MultiLocalizeV2Response:
    entry = {}
    uploads = [image_0, image_1, image_2, image_3, image_4, image_5]
    return _logged_localize_multi(
        entry,
        lambda: _multi(
            request.app.state,
            served,
            uploads,
            frames,
            hint_area_id,
            entry,
            _floor_filter(served, area_ids, compare_floors),
        ),
    )
