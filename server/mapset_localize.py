"""Lokalisasi pada satu cuplikan MapSet per permintaan."""

import time
from dataclasses import asdict
from typing import Annotated, Literal

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel

from server.contract import MAPSET_CONTRACT_VERSION
from server.localize_common import (
    LocalizeResponse,
    _logged_localize,
    _parse_prior,
    _read_photo,
    camera_for,
    single_response,
)
from server.localizer import QueryFeatures
from server.mapset_select import Answer, choose, shortlist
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
    served: ServedSet, images: list[np.ndarray], hint: str | None, *, timings: dict | None = None
) -> list[tuple[Member, list[QueryFeatures]]]:
    """Ekstrak sekali per konfigurasi, termasuk untuk peta dengan ambang ALIKED lama."""
    features = {}
    scores = []
    by_area = {}
    for member in served.members:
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
    return [by_area[area] for area in shortlist(scores, hint)]


def _v2_fields(served, answers, hint, reason, entry, timings, start):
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
    timings["total"] = time.perf_counter() - start
    return dict(
        contract_version=MAPSET_CONTRACT_VERSION,
        map_set=served.plan.slug,
        map_set_revision=served.revision,
        reason=reason,
        candidates=candidates,
        t_s={k: round(v, 3) for k, v in timings.items()},
    )


def _single(state, served, image, intrinsics, prior, hint, entry):
    prior_xy, radius = _parse_prior(*prior)
    rgb, data, given = _read_photo(image, *intrinsics, entry)
    answers, responses = [], []
    timings = {"match": 0.0}
    with state.lock:
        start = time.perf_counter()
        for member, queries in set_candidates(served, [rgb], hint, timings=timings):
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
    choice = choose(answers)
    best = responses[choice.index].model_dump()
    if choice.reason:
        best.update(
            status="failed", pose_model=None, pose_building=None, area_id=None, map_version=None
        )
    entry.update(area_id=best["area_id"], map_version=best["map_version"])
    best.update(_v2_fields(served, answers, hint, choice.reason, entry, timings, start))
    return LocalizeV2Response(**best)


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
) -> LocalizeV2Response:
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
        ),
    )
