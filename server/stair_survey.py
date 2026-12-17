"""Pekerjaan latar menghitung pose lantai dan bentuk tangga dari pemindaian."""

import logging
import math
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath

import h5py
import numpy as np
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from server import active_map, alignment, area_api, mapset, mapset_registration, navgraph, photo
from server.db import (
    Area,
    MapJob,
    MapSet,
    MapSetEntry,
    MapSetFloor,
    MapSetPose,
    MapVersion,
    NavBake,
    StairSurvey,
    active_version,
)
from server.gpu_lock import gpu_lock
from server.map_frames import MapFrame, frame_params_from_env
from server.mapset_math import FramePair, Pose4, Registration, heading_deg, register_pairs
from server.quick_align import read_frames
from server.stair_shape import LEVEL_BAND_M, Estimate, combine, levels, offset, stair_shape

ACTIVE = ("queued", "running")
MAX_GAP_M = 2.0
MAX_OFFSET_HORIZ_M = 1.0
MAX_OFFSET_VERT_M = 0.5
MAX_OFFSET_YAW_DEG = 15.0
DEFAULT_PHONE_HEIGHT_M = 1.5
MAX_TRACE_POINTS = 200

_SWAP_YZ = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0]], dtype=np.float64)
_FLIP_CAM_Y = np.diag([1.0, -1.0, 1.0]).astype(np.float64)

log = logging.getLogger("eutopos")


@dataclass(frozen=True)
class Capture:
    frames: list[MapFrame]  # kerangka jejak, z ke atas, urut waktu
    gaps: list[tuple[int, float]]  # (indeks foto pertama setelah putus, perpindahan dalam meter)


@dataclass(frozen=True)
class _FloorMap:
    entry_id: int
    area_id: str
    path: Path
    version_id: int
    align_hash: str
    pose_id: int | None
    pose: Pose4 | None
    floor_z: float | None


@dataclass
class _PreparedScan:
    job_id: int
    pos_c: np.ndarray
    upper_z: float
    lower_z: float
    rise_m: float
    shape_c: np.ndarray
    has_tracking_gap: bool
    upper_frames: list[MapFrame]
    lower_frames: list[MapFrame]
    upper_results: dict[int, tuple[list[FramePair], Registration]]
    lower_results: dict[int, tuple[list[FramePair], Registration]]


@dataclass
class _UsableScan:
    scan: _PreparedScan
    record: dict
    estimate: Estimate
    ref_reg: Registration
    other_reg: Registration


def _finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _quat_xyzw_to_matrix(rotation_xyzw: Sequence[float]) -> np.ndarray | None:
    if not isinstance(rotation_xyzw, (list, tuple)) or len(rotation_xyzw) != 4:
        return None
    if not all(_finite(v) for v in rotation_xyzw):
        return None
    q = np.asarray(rotation_xyzw, dtype=np.float64)
    norm = float(np.linalg.norm(q))
    if norm <= 1e-12:
        return None
    x, y, z, w = (q / norm).tolist()
    return np.array(
        [
            [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
            [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
            [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
        ],
        dtype=np.float64,
    )


def _camera_from_k(k: object, image_size: np.ndarray):
    if not isinstance(k, dict):
        return None
    fx, fy, cx, cy = k.get("fx"), k.get("fy"), k.get("cx"), k.get("cy")
    if not all(_finite(v) for v in (fx, fy, cx, cy)) or fx <= 0 or fy <= 0:
        return None
    width = k.get("width")
    height = k.get("height")
    if width is None or height is None:
        if len(image_size) < 2:
            return None
        width, height = int(image_size[0]), int(image_size[1])
    elif (
        isinstance(width, bool)
        or isinstance(height, bool)
        or not isinstance(width, int)
        or not isinstance(height, int)
    ):
        return None
    if width <= 0 or height <= 0:
        return None
    return photo.pinhole(float(fx), float(fy), float(cx), float(cy), width, height)


def scan_dir(job: MapJob) -> Path:
    return navgraph.maps_root() / job.area_id / f"job-{job.id}"


def read_capture(map_dir: Path, *, max_kp: int, resize: int, global_resize: int) -> Capture:
    frames_path = map_dir / "capture" / "frames.jsonl"
    features_path = map_dir / f"kp{max_kp}-r{resize}" / "features.h5"
    global_path = map_dir / f"global-r{global_resize}.h5"
    for required in (frames_path, features_path, global_path):
        if not required.is_file():
            raise FileNotFoundError(required)

    raw_frames = read_frames(frames_path)
    indexed = list(enumerate(raw_frames))
    indexed.sort(
        key=lambda item: (
            not _finite(item[1].get("t_ns")),
            item[1]["t_ns"] if _finite(item[1].get("t_ns")) else 0,
            item[0],
        )
    )

    frames: list[MapFrame] = []
    gaps: list[tuple[int, float]] = []
    prev_seg = None
    has_prev = False

    with (
        h5py.File(features_path, "r") as features,
        h5py.File(global_path, "r") as globals_,
    ):
        for _, raw in indexed:
            basename = PurePosixPath(raw["file"].replace("\\", "/")).name
            key = f"mapping/{basename}"
            if key not in features or key not in globals_:
                continue
            r_unity = _quat_xyzw_to_matrix(raw.get("rotation_xyzw"))
            if r_unity is None:
                continue
            group = features[key]
            image_size = group["image_size"][()]
            camera = _camera_from_k(raw.get("K"), image_size)
            if camera is None:
                continue
            x, y, z = raw["position"]
            center = np.array([float(x), float(z), float(y)], dtype=np.float64)
            # Tukar Y dan Z untuk dunia serta balik Y kamera Unity (+Y atas) ke COLMAP (+Y bawah).
            rotation = _SWAP_YZ @ r_unity @ _FLIP_CAM_Y
            seg = raw.get("segment")
            if has_prev and seg != prev_seg:
                dist = float(np.linalg.norm(center - frames[-1].center_g))
                gaps.append((len(frames), dist))
            frames.append(
                MapFrame(
                    key,
                    center,
                    rotation,
                    heading_deg(rotation),
                    globals_[key]["global_descriptor"][()],
                    group["keypoints"][()],
                    group["descriptors"][()],
                    image_size,
                    camera,
                )
            )
            prev_seg = seg
            has_prev = True

    return Capture(frames=frames, gaps=gaps)


def queue_survey(
    s: Session,
    map_set_id: int,
    upper_floor_id: str,
    lower_floor_id: str,
    job_ids: list[int],
    user: str,
) -> StairSurvey:
    if (
        s.exec(
            select(StairSurvey.id).where(
                StairSurvey.map_set_id == map_set_id, StairSurvey.status.in_(ACTIVE)
            )
        ).first()
        is not None
    ):
        raise ValueError("active")
    row = StairSurvey(
        map_set_id=map_set_id,
        upper_floor_id=upper_floor_id,
        lower_floor_id=lower_floor_id,
        job_ids=list(job_ids),
        created_by=user,
    )
    s.add(row)
    try:
        s.flush()
    except IntegrityError as exc:
        raise ValueError("active") from exc
    return row


def recover_interrupted(engine) -> None:
    with Session(engine) as s:
        s.execute(
            update(StairSurvey)
            .where(StairSurvey.status == "running")
            .values(status="failed", error="interrupted", finished_at=datetime.now(UTC))
        )
        s.commit()


def _record_progress(engine, survey_id: int, progress: float) -> None:
    with Session(engine) as s:
        s.execute(
            update(StairSurvey)
            .where(StairSurvey.id == survey_id, StairSurvey.status == "running")
            .values(progress=progress)
        )
        s.commit()


def _member_floor_z(
    s: Session, area_id: str, version: MapVersion, pose: Pose4 | None
) -> float | None:
    if pose is None:
        return None
    bake = s.get(NavBake, area_id)
    if bake is None:
        return None
    sha = None
    try:
        mesh_path = area_api.version_mesh(version)
        if mesh_path:
            sha = area_api.mesh_sha(mesh_path)
    except OSError:
        pass
    if (not bake.mesh_sha256 or bake.mesh_sha256 == sha) and math.isfinite(bake.floor_z + pose.tz):
        return float(bake.floor_z + pose.tz)
    return None


def _floor_maps(
    s: Session,
    entries: Sequence[MapSetEntry],
    ready_by_entry: dict[int, mapset_registration.Target],
    *,
    allow_unposed: bool,
) -> list[_FloorMap]:
    out: list[_FloorMap] = []
    for entry in entries:
        target = ready_by_entry.get(entry.id)
        if target is not None:
            version = s.get(MapVersion, target.version_id)
            pose_row = mapset.applied_pose(s, entry.id)
            if version is None or pose_row is None:
                continue
            out.append(
                _FloorMap(
                    entry_id=entry.id,
                    area_id=entry.area_id,
                    path=target.path,
                    version_id=target.version_id,
                    align_hash=pose_row.align_hash,
                    pose_id=target.pose_id,
                    pose=target.pose,
                    floor_z=_member_floor_z(s, entry.area_id, version, target.pose),
                )
            )
            continue
        if not allow_unposed:
            continue
        version = active_version(s, entry.area_id)
        if version is None:
            continue
        digest = mapset.version_hash(s, version)
        if digest is None and not Path(version.path).is_dir():
            raise FileNotFoundError(version.path)
        if digest is None:
            continue
        pose_row = mapset.applied_pose(s, entry.id)
        valid_pose = (
            Pose4(pose_row.tx, pose_row.ty, pose_row.tz, pose_row.yaw_deg)
            if pose_row is not None
            and pose_row.map_version_id == version.id
            and pose_row.align_hash == digest
            else None
        )
        out.append(
            _FloorMap(
                entry_id=entry.id,
                area_id=entry.area_id,
                path=Path(version.path),
                version_id=version.id,
                align_hash=digest,
                pose_id=pose_row.id if valid_pose is not None else None,
                pose=valid_pose,
                floor_z=_member_floor_z(s, entry.area_id, version, valid_pose),
            )
        )
    return out


def _gap_between_levels(z_prev: float, z_curr: float, upper: float, lower: float) -> bool:
    both_upper = z_prev >= upper - LEVEL_BAND_M and z_curr >= upper - LEVEL_BAND_M
    both_lower = z_prev <= lower + LEVEL_BAND_M and z_curr <= lower + LEVEL_BAND_M
    return not both_upper and not both_lower


def _match_frames_with_loc(
    engine,
    survey_id: int,
    loc,
    frames: list[MapFrame],
    count: int,
    completed_ref: list[int],
    total: int,
) -> tuple[list[FramePair], Registration]:
    if not frames or count <= 0:
        return [], register_pairs([])
    scores = loc.global_scores(np.stack([frame.global_desc for frame in frames]))
    order = np.argsort(-scores, kind="stable")[:count]
    pairs: list[FramePair] = []
    for i in order:
        if pair := mapset_registration._localize_pair(loc, frames[i]):
            pairs.append(pair)
        completed_ref[0] += 1
        _record_progress(engine, survey_id, completed_ref[0] / total)
    return pairs, register_pairs(pairs)


def _match_floor_maps(
    engine,
    survey_id: int,
    floor_maps: list[_FloorMap],
    scans: list[_PreparedScan],
    *,
    side: str,
    k: int,
    completed_ref: list[int],
    total: int,
    loader,
) -> None:
    # Muat lokalizer sekali per peta lalu lepas sebelum peta berikutnya agar hemat GPU/RAM.
    for fmap in floor_maps:
        work = [
            (item, item.upper_frames if side == "upper" else item.lower_frames) for item in scans
        ]
        if not any(min(k, len(frames)) > 0 for _, frames in work):
            continue
        loc = loader(fmap.path, align_source=alignment.DbAlign(engine, fmap.version_id).get)
        try:
            for item, frames in work:
                count = min(k, len(frames))
                target_dict = item.upper_results if side == "upper" else item.lower_results
                target_dict[fmap.entry_id] = _match_frames_with_loc(
                    engine, survey_id, loc, frames, count, completed_ref, total
                )
        finally:
            del loc


def _pick_best_map(
    candidates: list[_FloorMap],
    scans: list[_PreparedScan],
    *,
    side: str,
) -> _FloorMap:
    empty = register_pairs([])

    def score(fmap: _FloorMap) -> tuple[int, int, int]:
        results = [
            (s.upper_results if side == "upper" else s.lower_results).get(
                fmap.entry_id, ([], empty)
            )[1]
            for s in scans
        ]
        passed_inliers = sum(len(r.inlier_names) for r in results if r.passed)
        total_inliers = sum(len(r.inlier_names) for r in results)
        return (passed_inliers, total_inliers, -fmap.entry_id)

    return max(candidates, key=score)


def _downsample_trace(pts: np.ndarray) -> list[list[float]]:
    if len(pts) > MAX_TRACE_POINTS:
        idx = np.linspace(0, len(pts) - 1, MAX_TRACE_POINTS, dtype=int)
        pts = pts[idx]
    return [[round(float(x), 3), round(float(y), 3), round(float(z), 3)] for x, y, z in pts]


def _finish(
    engine,
    survey_id: int,
    *,
    error: str | None = None,
    summary: dict | None = None,
    proposed_for: _FloorMap | None = None,
    proposed_pose: Pose4 | None = None,
    proposed_stats: dict | None = None,
) -> None:
    with Session(engine) as s:
        row = s.get(StairSurvey, survey_id)
        if row is None or row.status != "running":
            return
        row.finished_at = datetime.now(UTC)
        if proposed_for is not None and proposed_pose is not None:
            if s.get(MapSetEntry, proposed_for.entry_id) is None:
                row.status = "failed"
                row.error = "map_unavailable"
                row.summary = summary or {}
                s.add(row)
                s.commit()
                return
            pose_row = MapSetPose(
                entry_id=proposed_for.entry_id,
                tx=proposed_pose.tx,
                ty=proposed_pose.ty,
                tz=proposed_pose.tz,
                yaw_deg=proposed_pose.yaw_deg,
                map_version_id=proposed_for.version_id,
                align_hash=proposed_for.align_hash,
                status="proposed",
                source="stairs",
                stats=proposed_stats or {},
                created_by=row.created_by,
            )
            s.add(pose_row)
            s.flush()
            row.result_pose_id = pose_row.id
        row.status = "failed" if error is not None else "done"
        row.error = error
        row.summary = summary or {}
        if error is None:
            row.progress = 1.0
        s.add(row)
        s.commit()


def run_survey(engine, survey_id: int, *, loader=active_map.load_localizer, k: int = 60) -> None:
    with Session(engine) as s:
        claimed = s.execute(
            update(StairSurvey)
            .where(StairSurvey.id == survey_id, StairSurvey.status == "queued")
            .values(status="running", started_at=datetime.now(UTC))
        )
        s.commit()
        if claimed.rowcount != 1:
            return
        row = s.get(StairSurvey, survey_id)
        if row is None:
            return
        group = s.get(MapSet, row.map_set_id)
        upper_floor = s.get(MapSetFloor, row.upper_floor_id)
        lower_floor = s.get(MapSetFloor, row.lower_floor_id)
        if (
            group is None
            or upper_floor is None
            or lower_floor is None
            or upper_floor.map_set_id != group.id
            or lower_floor.map_set_id != group.id
            or upper_floor.id == lower_floor.id
            or not row.job_ids
        ):
            _finish(engine, survey_id, error="map_unavailable")
            return

        upper_entries = list(
            s.exec(
                select(MapSetEntry)
                .where(
                    MapSetEntry.map_set_id == group.id,
                    MapSetEntry.floor_id == upper_floor.id,
                )
                .order_by(MapSetEntry.id)
            ).all()
        )
        lower_entries = list(
            s.exec(
                select(MapSetEntry)
                .where(
                    MapSetEntry.map_set_id == group.id,
                    MapSetEntry.floor_id == lower_floor.id,
                )
                .order_by(MapSetEntry.id)
            ).all()
        )
        jobs: list[tuple[int, Path]] = []
        missing_job = False
        for jid in row.job_ids:
            job = s.get(MapJob, jid)
            if job is None:
                missing_job = True
                break
            area = s.get(Area, job.area_id)
            if area is None or area.building_id != group.building_id:
                missing_job = True
                break
            jobs.append((job.id, scan_dir(job)))

        if missing_job or not upper_entries or not lower_entries:
            _finish(engine, survey_id, error="map_unavailable")
            return

        try:
            upper_ready = mapset_registration._targets(s, upper_entries)
            lower_ready = mapset_registration._targets(s, lower_entries)
        except FileNotFoundError:
            _finish(engine, survey_id, error="map_unavailable")
            return

        if not upper_ready and not lower_ready:
            _finish(engine, survey_id, error="no_reference_floor")
            return

        upper_has_origin = any(e.area_id == group.origin_area_id for e in upper_entries)
        lower_has_origin = any(e.area_id == group.origin_area_id for e in lower_entries)
        if upper_ready and lower_ready:
            ref_side = "lower" if lower_has_origin and not upper_has_origin else "upper"
        elif upper_ready:
            ref_side = "upper"
        else:
            ref_side = "lower"

        upper_ready_map = {t.entry_id: t for t in upper_ready}
        lower_ready_map = {t.entry_id: t for t in lower_ready}
        try:
            upper_maps = _floor_maps(
                s, upper_entries, upper_ready_map, allow_unposed=(ref_side != "upper")
            )
            lower_maps = _floor_maps(
                s, lower_entries, lower_ready_map, allow_unposed=(ref_side != "lower")
            )
        except FileNotFoundError:
            _finish(engine, survey_id, error="map_unavailable")
            return

        upper_floor_id = upper_floor.id
        lower_floor_id = lower_floor.id
        ref_floor_id = upper_floor_id if ref_side == "upper" else lower_floor_id

    if not upper_maps or not lower_maps:
        _finish(engine, survey_id, error="map_unavailable")
        return

    params = frame_params_from_env()
    scan_records: list[dict] = []
    prepared: list[_PreparedScan] = []
    prepared_by_job: dict[int, _PreparedScan] = {}

    try:
        for job_id, folder in jobs:
            capture = read_capture(folder, **params)
            if not capture.frames:
                scan_records.append(
                    {
                        "job_id": job_id,
                        "status": "no_level_change",
                        "rise_m": None,
                        "upper": None,
                        "lower": None,
                        "offset": None,
                    }
                )
                continue
            pos = np.array([f.center_g for f in capture.frames], dtype=np.float64)
            lv = levels(pos[:, 2])
            if lv is None:
                scan_records.append(
                    {
                        "job_id": job_id,
                        "status": "no_level_change",
                        "rise_m": None,
                        "upper": None,
                        "lower": None,
                        "offset": None,
                    }
                )
                continue
            upper_z, lower_z = lv
            rise_m = upper_z - lower_z

            mid_gaps = [
                dist
                for idx, dist in capture.gaps
                if idx > 0
                and _gap_between_levels(
                    float(pos[idx - 1, 2]), float(pos[idx, 2]), upper_z, lower_z
                )
            ]
            if any(dist > MAX_GAP_M for dist in mid_gaps):
                scan_records.append(
                    {
                        "job_id": job_id,
                        "status": "tracking_lost",
                        "rise_m": round(rise_m, 3),
                        "upper": None,
                        "lower": None,
                        "offset": None,
                    }
                )
                continue

            shape_c = stair_shape(pos, upper_z, lower_z)
            if shape_c is None:
                scan_records.append(
                    {
                        "job_id": job_id,
                        "status": "no_crossing",
                        "rise_m": round(rise_m, 3),
                        "upper": None,
                        "lower": None,
                        "offset": None,
                    }
                )
                continue

            upper_frames = [
                f
                for f in capture.frames
                if f.heading_deg is not None and abs(f.center_g[2] - upper_z) <= LEVEL_BAND_M
            ]
            lower_frames = [
                f
                for f in capture.frames
                if f.heading_deg is not None and abs(f.center_g[2] - lower_z) <= LEVEL_BAND_M
            ]
            rec = {
                "job_id": job_id,
                "status": "ok",
                "rise_m": round(rise_m, 3),
                "upper": None,
                "lower": None,
                "offset": None,
            }
            scan_records.append(rec)
            item = _PreparedScan(
                job_id=job_id,
                pos_c=pos,
                upper_z=upper_z,
                lower_z=lower_z,
                rise_m=rise_m,
                shape_c=shape_c,
                has_tracking_gap=bool(mid_gaps),
                upper_frames=upper_frames,
                lower_frames=lower_frames,
                upper_results={},
                lower_results={},
            )
            prepared.append(item)
            prepared_by_job[job_id] = item
    except FileNotFoundError:
        _finish(engine, survey_id, error="map_unavailable")
        return

    total_steps = sum(
        min(k, len(item.upper_frames)) * len(upper_maps)
        + min(k, len(item.lower_frames)) * len(lower_maps)
        for item in prepared
    )
    completed = [0]
    try:
        if total_steps > 0:
            with gpu_lock(engine):
                _match_floor_maps(
                    engine,
                    survey_id,
                    upper_maps,
                    prepared,
                    side="upper",
                    k=k,
                    completed_ref=completed,
                    total=total_steps,
                    loader=loader,
                )
                _match_floor_maps(
                    engine,
                    survey_id,
                    lower_maps,
                    prepared,
                    side="lower",
                    k=k,
                    completed_ref=completed,
                    total=total_steps,
                    loader=loader,
                )
    except FileNotFoundError:
        _finish(engine, survey_id, error="map_unavailable")
        return

    if not prepared:
        summary = {
            "reference_floor_id": ref_floor_id,
            "rise_m": None,
            "scans": scan_records,
            "entry_id": None,
            "pose": None,
            "current_offset": None,
            "connector": None,
            "trace": [],
            "warnings": [],
        }
        _finish(engine, survey_id, error="no_usable_scan", summary=summary)
        return

    chosen_upper = _pick_best_map(upper_maps, prepared, side="upper")
    chosen_lower = _pick_best_map(lower_maps, prepared, side="lower")
    chosen_ref = chosen_upper if ref_side == "upper" else chosen_lower
    chosen_other = chosen_lower if ref_side == "upper" else chosen_upper

    usable: list[_UsableScan] = []
    for rec in scan_records:
        item = prepared_by_job.get(rec["job_id"])
        if item is None:
            continue
        u_pairs, u_reg = item.upper_results.get(chosen_upper.entry_id, ([], register_pairs([])))
        l_pairs, l_reg = item.lower_results.get(chosen_lower.entry_id, ([], register_pairs([])))
        rec["upper"] = {
            "entry_id": chosen_upper.entry_id,
            "matched": len(u_pairs),
            "agreed": len(u_reg.inlier_names),
        }
        rec["lower"] = {
            "entry_id": chosen_lower.entry_id,
            "matched": len(l_pairs),
            "agreed": len(l_reg.inlier_names),
        }
        if not u_reg.passed:
            rec["status"] = "floor_not_recognized"
            rec["floor_id"] = upper_floor_id
            continue
        if not l_reg.passed:
            rec["status"] = "floor_not_recognized"
            rec["floor_id"] = lower_floor_id
            continue

        ref_reg = u_reg if ref_side == "upper" else l_reg
        other_reg = l_reg if ref_side == "upper" else u_reg
        other_pairs = l_pairs if ref_side == "upper" else u_pairs
        assert chosen_ref.pose is not None
        assert ref_reg.pose is not None and other_reg.pose is not None
        other_in_m = chosen_ref.pose.compose(ref_reg.pose).compose(other_reg.pose.inverse())
        weight = min(len(u_reg.inlier_names), len(l_reg.inlier_names))
        hits = set(other_reg.inlier_names)
        foot_pts = np.array([p.center_a for p in other_pairs if p.name in hits], dtype=np.float64)
        usable.append(
            _UsableScan(
                scan=item,
                record=rec,
                estimate=Estimate(other_in_m, weight, foot_pts),
                ref_reg=ref_reg,
                other_reg=other_reg,
            )
        )

    if not usable:
        summary = {
            "reference_floor_id": ref_floor_id,
            "rise_m": None,
            "scans": scan_records,
            "entry_id": chosen_other.entry_id,
            "pose": None,
            "current_offset": None,
            "connector": None,
            "trace": [],
            "warnings": [],
        }
        _finish(engine, survey_id, error="no_usable_scan", summary=summary)
        return

    combined_pose, foot = combine([u.estimate for u in usable])
    total_w = sum(u.estimate.weight for u in usable)
    rise_weighted = sum(u.scan.rise_m * u.estimate.weight for u in usable) / total_w

    if len(usable) > 1:
        for u in usable:
            dh, dv, dyaw = offset(combined_pose, u.estimate.pose, foot)
            u.record["offset"] = [round(dh, 3), round(dv, 3), round(dyaw, 2)]

    disagree = False
    for i in range(len(usable)):
        for j in range(i + 1, len(usable)):
            dh, dv, dyaw = offset(usable[i].estimate.pose, usable[j].estimate.pose, foot)
            if dh > MAX_OFFSET_HORIZ_M or dv > MAX_OFFSET_VERT_M or dyaw > MAX_OFFSET_YAW_DEG:
                disagree = True
                break
        if disagree:
            break

    if disagree:
        summary = {
            "reference_floor_id": ref_floor_id,
            "rise_m": round(rise_weighted, 2),
            "scans": scan_records,
            "entry_id": chosen_other.entry_id,
            "pose": None,
            "current_offset": None,
            "connector": None,
            "trace": [],
            "warnings": [],
        }
        _finish(engine, survey_id, error="scans_disagree", summary=summary)
        return

    best = max(usable, key=lambda u: u.estimate.weight)
    assert chosen_ref.pose is not None
    assert best.ref_reg.pose is not None and best.other_reg.pose is not None
    ref_from_cap = chosen_ref.pose.compose(best.ref_reg.pose)
    ref_level_c = best.scan.upper_z if ref_side == "upper" else best.scan.lower_z
    ref_level_m = ref_from_cap.tz + ref_level_c
    phone_height_m = (
        ref_level_m - chosen_ref.floor_z
        if chosen_ref.floor_z is not None
        else DEFAULT_PHONE_HEIGHT_M
    )

    pts_m = ref_from_cap.apply(best.scan.shape_c)
    pts_m[:, 2] -= phone_height_m

    effective_other_pose = chosen_other.pose if chosen_other.pose is not None else combined_pose
    mouth_idx = 0 if ref_side == "lower" else -1
    mouth_other = effective_other_pose.apply(
        best.other_reg.pose.apply(best.scan.shape_c[mouth_idx])
    )
    pts_m[mouth_idx, 0] = mouth_other[0]
    pts_m[mouth_idx, 1] = mouth_other[1]

    connector = []
    for idx, pt in enumerate(pts_m):
        if idx == 0:
            connector.append(
                {
                    "floor_id": upper_floor_id,
                    "x": round(float(pt[0]), 3),
                    "y": round(float(pt[1]), 3),
                    "z": None,
                }
            )
        elif idx == len(pts_m) - 1:
            connector.append(
                {
                    "floor_id": lower_floor_id,
                    "x": round(float(pt[0]), 3),
                    "y": round(float(pt[1]), 3),
                    "z": None,
                }
            )
        else:
            connector.append(
                {
                    "floor_id": None,
                    "x": round(float(pt[0]), 3),
                    "y": round(float(pt[1]), 3),
                    "z": round(float(pt[2]), 3),
                }
            )

    trace_m = ref_from_cap.apply(best.scan.pos_c)
    trace_m[:, 2] -= phone_height_m
    trace = _downsample_trace(trace_m)

    warnings: list[str] = []
    if len(usable) == 1:
        warnings.append("single_scan")
    if len(pts_m) == 2:
        warnings.append("no_landing")
    if any(u.scan.has_tracking_gap for u in usable):
        warnings.append("tracking_gap")

    current_offset = None
    proposed_for = None
    proposed_pose = None
    proposed_stats = None
    if chosen_other.pose is not None:
        dh, dv, dyaw = offset(combined_pose, chosen_other.pose, foot)
        current_offset = [round(dh, 3), round(dv, 3), round(dyaw, 2)]
    else:
        proposed_for = chosen_other
        proposed_pose = combined_pose
        proposed_stats = {
            "reference_entry_id": chosen_ref.entry_id,
            "reference_pose_id": chosen_ref.pose_id,
            "survey_id": survey_id,
        }

    summary = {
        "reference_floor_id": ref_floor_id,
        "rise_m": round(rise_weighted, 2),
        "scans": scan_records,
        "entry_id": chosen_other.entry_id,
        "pose": {
            "tx": round(combined_pose.tx, 4),
            "ty": round(combined_pose.ty, 4),
            "tz": round(combined_pose.tz, 4),
            "yaw_deg": round(combined_pose.yaw_deg, 3),
        },
        "current_offset": current_offset,
        "connector": connector,
        "trace": trace,
        "warnings": warnings,
    }
    _finish(
        engine,
        survey_id,
        summary=summary,
        proposed_for=proposed_for,
        proposed_pose=proposed_pose,
        proposed_stats=proposed_stats,
    )


def survey_loop(engine, stop: threading.Event, interval: float = 5.0, *, run=run_survey) -> None:
    while not stop.is_set():
        try:
            with Session(engine) as s:
                sid = s.exec(
                    select(StairSurvey.id)
                    .where(StairSurvey.status == "queued")
                    .order_by(StairSurvey.created_at, StairSurvey.id)
                    .limit(1)
                ).first()
            if sid is None:
                stop.wait(interval)
                continue
            try:
                run(engine, sid)
            except Exception as exc:
                log.exception("perhitungan tangga MapSet gagal")
                with Session(engine) as s:
                    s.execute(
                        update(StairSurvey)
                        .where(StairSurvey.id == sid, StairSurvey.status.in_(ACTIVE))
                        .values(
                            status="failed",
                            error="error",
                            summary={"message": str(exc)},
                            finished_at=datetime.now(UTC),
                        )
                    )
                    s.commit()
        except Exception:
            log.exception("antrean perhitungan tangga MapSet tidak dapat dibaca atau diperbarui")
            stop.wait(interval)
