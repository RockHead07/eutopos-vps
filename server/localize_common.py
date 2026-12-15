"""Kontrak dan langkah bersama lokalisasi area tunggal serta MapSet."""

import json
import math
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

import numpy as np
from fastapi import HTTPException, UploadFile
from pydantic import BaseModel

from server import align4dof, localize_log
from server.contract import CONTRACT_VERSION
from server.photo import decode_upright, exif_camera, pinhole

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MULTI_MIN_FRAMES = 2
MULTI_MAX_FRAMES = 6


class Pose(BaseModel):
    position: list[float]
    rotation_xyzw: list[float]  # rotasi kamera terhadap dunia (world_from_cam)


def _model_pose(center_model, world_from_cam) -> Pose:
    """Pose di kerangka model, dibulatkan 6 desimal seperti pose_building.

    Digit terakhir kuaternion pycolmap berbeda antarplatform (Windows vs Linux CI), jadi angka
    mentah membuat jawaban dan fixture kontrak tidak stabil.
    """
    return Pose(
        position=[round(float(v), 6) for v in center_model],
        rotation_xyzw=[round(float(v), 6) for v in world_from_cam.rotation.quat],
    )


class LocalizeResponse(BaseModel):
    contract_version: int = CONTRACT_VERSION
    status: Literal["ok", "failed"]
    inliers: int
    correspondences: int
    inlier_ratio: float | None = None
    reprojection_error_px_median: float | None = None
    retrieval_top1: float | None = None
    ambiguous: bool = False
    prior_used: bool = False
    outside_prior: bool = False
    deep_search: bool = False
    intrinsics_source: Literal["client", "map", "exif"]
    pose_model: Pose | None  # kerangka model SfM, tanpa skala meter
    pose_building: Pose | None  # kerangka gedung (meter), kalau peta sudah diselaraskan
    area_id: str | None  # None kalau layanan berjalan tanpa database
    map_version: int | None
    t_s: dict[str, float]


class Alignment4DofResponse(BaseModel):
    yaw_deg: float
    translation: list[float]


class MultiFrameResult(BaseModel):
    status: Literal["ok", "failed"]
    inliers: int
    inlier_ratio: float | None = None
    pose_building: Pose | None = None


class MultiLocalizeResponse(BaseModel):
    contract_version: int = CONTRACT_VERSION
    status: Literal["ok", "not_found"]
    reason: str | None = None
    alignment: Alignment4DofResponse | None = None
    frames_agreeing: int
    frames_total: int
    view_spread_deg: float | None = None
    view_diverse: bool = False
    frames: list[MultiFrameResult]
    # Bidang single-frame terbaik agar klien lama tetap dapat membaca bentuk yang dikenal
    inliers: int
    correspondences: int
    inlier_ratio: float | None = None
    reprojection_error_px_median: float | None = None
    retrieval_top1: float | None = None
    ambiguous: bool = False
    intrinsics_source: Literal["client", "map", "exif"]
    pose_model: Pose | None = None
    pose_building: Pose | None = None
    area_id: str | None = None
    map_version: int | None = None
    t_s: dict[str, float]


def _parse_prior(
    prior_x: float | None, prior_y: float | None, prior_radius_m: float | None
) -> tuple[tuple[float, float] | None, float | None]:
    if (prior_x is None) != (prior_y is None):
        raise HTTPException(422, "send both prior_x and prior_y or neither")
    if prior_x is not None and not (math.isfinite(prior_x) and math.isfinite(prior_y)):
        raise HTTPException(422, "prior_x and prior_y must be finite numbers")
    if prior_radius_m is not None and not math.isfinite(prior_radius_m):
        raise HTTPException(422, "prior_radius_m must be a finite number")
    prior_xy = (prior_x, prior_y) if prior_x is not None else None
    return prior_xy, prior_radius_m


def _logged_localize(
    entry: dict, localize_photo: Callable[[], LocalizeResponse]
) -> LocalizeResponse:
    t0 = time.perf_counter()
    try:
        resp = localize_photo()
    except HTTPException as e:
        entry.update(result="rejected", http_status=e.status_code, reason=str(e.detail))
        raise
    except Exception:
        entry.update(result="error", http_status=500)
        raise
    else:
        log_json = {
            **resp.t_s,
            **entry.pop("map_set_log", {}),
            "inlier_ratio": resp.inlier_ratio,
            "ambiguous": resp.ambiguous,
        }
        entry.update(
            result=resp.status,
            http_status=200,
            inliers=resp.inliers,
            correspondences=resp.correspondences,
            intrinsics_source=resp.intrinsics_source,
            t_s=log_json,
        )
        return resp
    finally:
        entry["wall_s"] = round(time.perf_counter() - t0, 3)
        localize_log.record(entry)


def _logged_localize_multi(
    entry: dict, run_multi: Callable[[], tuple[MultiLocalizeResponse, int, int]]
) -> MultiLocalizeResponse:
    t0 = time.perf_counter()
    try:
        resp, total_inliers, total_correspondences = run_multi()
    except HTTPException as e:
        entry.update(result="rejected", http_status=e.status_code, reason=str(e.detail))
        raise
    except Exception:
        entry.update(result="error", http_status=500)
        raise
    else:
        log_json = {
            **resp.t_s,
            **entry.pop("map_set_log", {}),
            "inlier_ratio": resp.inlier_ratio,
            "ambiguous": resp.ambiguous,
            "frames_agreeing": resp.frames_agreeing,
            "frames_total": resp.frames_total,
            "view_spread_deg": resp.view_spread_deg,
            "view_diverse": resp.view_diverse,
            "multi": True,
        }
        entry.update(
            result=resp.status,
            http_status=200,
            reason=resp.reason,
            inliers=total_inliers,
            correspondences=total_correspondences,
            intrinsics_source=resp.intrinsics_source,
            t_s=log_json,
        )
        return resp
    finally:
        entry["wall_s"] = round(time.perf_counter() - t0, 3)
        localize_log.record(entry)


def _parse_multi_frames(raw_frames: str, expected_count: int, *, v2=False) -> list[dict]:
    try:
        parsed = json.loads(raw_frames)
    except ValueError as e:
        raise HTTPException(
            422, "frames must be valid JSON" if v2 else f"frames harus JSON valid: {e}"
        ) from e
    if not isinstance(parsed, list) or len(parsed) != expected_count:
        raise HTTPException(
            422,
            f"frames must contain {expected_count} objects matching the images"
            if v2
            else f"frames harus daftar JSON berisi {expected_count} objek sesuai jumlah gambar",
        )
    validated = []
    for idx, item in enumerate(parsed):
        if not isinstance(item, dict):
            raise HTTPException(
                422,
                f"frames[{idx}] must be a JSON object" if v2 else f"frames[{idx}] harus objek JSON",
            )
        pos = item.get("ar_position")
        rot = item.get("ar_rotation")
        if not (
            isinstance(pos, list)
            and len(pos) == 3
            and all(
                isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v)
                for v in pos
            )
        ):
            raise HTTPException(
                422,
                f"frames[{idx}].ar_position must contain 3 finite numbers"
                if v2
                else f"frames[{idx}].ar_position harus 3 angka berhingga",
            )
        if not (
            isinstance(rot, list)
            and len(rot) == 4
            and all(
                isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v)
                for v in rot
            )
            and math.hypot(*rot) > 1e-6
        ):
            raise HTTPException(
                422,
                f"frames[{idx}].ar_rotation must be a finite nonzero quaternion"
                if v2
                else f"frames[{idx}].ar_rotation harus 4 angka tak nol",
            )
        intr = [item.get(k) for k in ("fx", "fy", "cx", "cy")]
        given = [v is not None for v in intr]
        if any(given) and not all(given):
            raise HTTPException(422, f"frames[{idx}]: send all of fx, fy, cx, cy or none of them")
        if all(given):
            if not all(
                isinstance(v, int | float)
                and not isinstance(v, bool)
                and math.isfinite(v)
                and v > 0
                for v in intr
            ):
                raise HTTPException(
                    422,
                    f"frames[{idx}]: fx, fy, cx, cy must be positive finite numbers"
                    if v2
                    else f"frames[{idx}]: fx, fy, cx, cy harus positif berhingga",
                )
        validated.append(
            {
                "fx": float(intr[0]) if all(given) else None,
                "fy": float(intr[1]) if all(given) else None,
                "cx": float(intr[2]) if all(given) else None,
                "cy": float(intr[3]) if all(given) else None,
                "given": given,
                "ar_position": [float(v) for v in pos],
                "ar_rotation": [float(v) for v in rot],
            }
        )
    return validated


def _read_photo(
    image: UploadFile,
    fx: float | None,
    fy: float | None,
    cx: float | None,
    cy: float | None,
    entry: dict,
) -> tuple[np.ndarray, bytes, list[bool]]:
    data = image.file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"photo larger than {MAX_UPLOAD_BYTES // 2**20} MB")
    given = [v is not None for v in (fx, fy, cx, cy)]
    if any(given) and not all(given):
        raise HTTPException(422, "send all of fx, fy, cx, cy or none of them")
    try:
        rgb = decode_upright(data)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    entry["image_h"], entry["image_w"] = rgb.shape[:2]
    return rgb, data, given


def camera_for(loc, rgb, data, fx, fy, cx, cy, given):
    h, w = rgb.shape[:2]
    if all(given):
        camera, source = pinhole(fx, fy, cx, cy, w, h), "client"
    elif loc.same_size_as_map(w, h):
        camera, source = loc.map_camera, "map"
    else:
        camera, source = exif_camera(data, w, h), "exif"

    return camera, source


def single_response(r, source, to_pose, area_id, map_version) -> LocalizeResponse:
    pose_model = pose_building = None
    if r.ok:
        world_from_cam = r.cam_from_world.inverse()
        pose_model = _model_pose(r.center_model, world_from_cam)
        if building := to_pose(r.cam_from_world):
            pose_building = Pose(position=building[0], rotation_xyzw=building[1])
    return LocalizeResponse(
        status="ok" if r.ok else "failed",
        inliers=r.inliers,
        correspondences=r.correspondences,
        inlier_ratio=round(r.inlier_ratio, 4) if r.inlier_ratio is not None else None,
        reprojection_error_px_median=(
            round(r.reprojection_error_px_median, 3)
            if r.reprojection_error_px_median is not None
            else None
        ),
        retrieval_top1=round(r.retrieval_top1, 4) if r.retrieval_top1 is not None else None,
        ambiguous=bool(r.ambiguous),
        prior_used=bool(r.prior_used),
        outside_prior=bool(r.outside_prior),
        deep_search=bool(r.deep_search),
        intrinsics_source=source,
        pose_model=pose_model,
        pose_building=pose_building,
        area_id=area_id,
        map_version=map_version,
        t_s={k: round(v, 3) for k, v in r.t.items()},
    )


def read_multi(uploads_list, raw_frames, entry, *, v2=False):
    # Gambar harus berurutan mulai image_0 tanpa celah, 2 sampai 6 gambar
    images: list[UploadFile] = []
    seen_none = False
    for idx, up in enumerate(uploads_list):
        if up is None:
            seen_none = True
        else:
            if seen_none:
                raise HTTPException(
                    422,
                    f"images must be consecutive up to image_{idx}"
                    if v2
                    else f"image_{idx} tidak boleh melompati nomor gambar sebelumnya",
                )
            images.append(up)
    if not (MULTI_MIN_FRAMES <= len(images) <= MULTI_MAX_FRAMES):
        raise HTTPException(
            422,
            f"send {MULTI_MIN_FRAMES} to {MULTI_MAX_FRAMES} images (image_0..image_5)"
            if v2
            else f"kirim {MULTI_MIN_FRAMES} sampai {MULTI_MAX_FRAMES} gambar (image_0..image_5)",
        )

    meta = _parse_multi_frames(raw_frames, len(images), v2=v2)

    rgbs: list[np.ndarray] = []
    raw_bytes: list[bytes] = []
    for idx, up in enumerate(images):
        m = meta[idx]
        rgb, data, _ = _read_photo(up, m["fx"], m["fy"], m["cx"], m["cy"], entry)
        rgbs.append(rgb)
        raw_bytes.append(data)

    return rgbs, raw_bytes, meta


def multi_cameras(loc, rgbs, raw_bytes, meta):
    cameras = []
    sources: list[Literal["client", "map", "exif"]] = []
    for idx, rgb in enumerate(rgbs):
        m = meta[idx]
        cam, src = camera_for(
            loc, rgb, raw_bytes[idx], m["fx"], m["fy"], m["cx"], m["cy"], m["given"]
        )
        cameras.append(cam)
        sources.append(src)

    return cameras, sources


@dataclass(frozen=True)
class MultiOutcome:
    response: MultiLocalizeResponse
    agreeing_inliers: int
    position_m: tuple[float, float, float] | None


def multi_outcome(results, meta, sources, to_pose, area_id, map_version, total_s) -> MultiOutcome:
    """Hitung konsensus satu peta dalam kerangka tujuan sebelum membandingkan anggota."""
    per_frame: list[MultiFrameResult] = []
    poses_model: list[Pose | None] = []
    poses_building: list[Pose | None] = []
    candidates: list[align4dof.FrameAlignment] = []
    for idx, r in enumerate(results):
        p_model = p_building = None
        if r.ok and r.cam_from_world is not None:
            wfc = r.cam_from_world.inverse()
            p_model = _model_pose(r.center_model, wfc)
            if building := to_pose(r.cam_from_world):
                p_building = Pose(position=building[0], rotation_xyzw=building[1])
                solved = align4dof.solve_from_poses(
                    meta[idx]["ar_position"],
                    meta[idx]["ar_rotation"],
                    building[0],
                    building[1],
                )
                if solved is not None:
                    candidates.append(align4dof.FrameAlignment(idx, solved, r.inliers))
        poses_model.append(p_model)
        poses_building.append(p_building)
        per_frame.append(
            MultiFrameResult(
                status="ok" if r.ok else "failed",
                inliers=r.inliers,
                inlier_ratio=round(r.inlier_ratio, 4) if r.inlier_ratio is not None else None,
                pose_building=p_building,
            )
        )

    cons = align4dof.consensus(candidates)

    if cons is not None:
        best_idx = max(cons.agreeing_indices, key=lambda i: results[i].inliers)
        best = results[best_idx]
        headings = [align4dof.ar_heading_deg(meta[i]["ar_rotation"]) for i in cons.agreeing_indices]
        spread = align4dof.view_spread_deg(headings)
        resp = MultiLocalizeResponse(
            status="ok",
            reason=None,
            alignment=Alignment4DofResponse(
                yaw_deg=round(cons.alignment.yaw_deg, 4),
                translation=[round(float(v), 4) for v in cons.alignment.translation],
            ),
            frames_agreeing=len(cons.agreeing_indices),
            frames_total=len(results),
            view_spread_deg=round(spread, 2) if spread is not None else None,
            view_diverse=align4dof.is_view_diverse(spread),
            frames=per_frame,
            inliers=best.inliers,
            correspondences=best.correspondences,
            inlier_ratio=round(best.inlier_ratio, 4) if best.inlier_ratio is not None else None,
            reprojection_error_px_median=(
                round(best.reprojection_error_px_median, 3)
                if best.reprojection_error_px_median is not None
                else None
            ),
            retrieval_top1=(
                round(best.retrieval_top1, 4) if best.retrieval_top1 is not None else None
            ),
            ambiguous=bool(best.ambiguous),
            intrinsics_source=sources[best_idx],
            pose_model=poses_model[best_idx],
            pose_building=poses_building[best_idx],
            area_id=area_id,
            map_version=map_version,
            t_s={"total": round(total_s, 3)},
        )
    else:
        best_idx = max(range(len(results)), key=lambda i: results[i].inliers)
        best = results[best_idx]
        resp = MultiLocalizeResponse(
            status="not_found",
            reason="no_consensus",
            alignment=None,
            frames_agreeing=0,
            frames_total=len(results),
            view_spread_deg=None,
            view_diverse=False,
            frames=per_frame,
            inliers=best.inliers,
            correspondences=best.correspondences,
            inlier_ratio=round(best.inlier_ratio, 4) if best.inlier_ratio is not None else None,
            reprojection_error_px_median=(
                round(best.reprojection_error_px_median, 3)
                if best.reprojection_error_px_median is not None
                else None
            ),
            retrieval_top1=(
                round(best.retrieval_top1, 4) if best.retrieval_top1 is not None else None
            ),
            ambiguous=bool(best.ambiguous),
            intrinsics_source=sources[best_idx],
            pose_model=None,
            pose_building=None,
            area_id=area_id,
            map_version=map_version,
            t_s={"total": round(total_s, 3)},
        )

    if cons is None:
        return MultiOutcome(resp, 0, None)
    # Pusat yang sama untuk semua kandidat, termasuk frame di luar konsensus.
    positions = [align4dof.b_to_g(cons.alignment.u_to_b(f["ar_position"])) for f in meta]
    return MultiOutcome(resp, cons.total_inliers, tuple(np.mean(positions, axis=0).tolist()))
