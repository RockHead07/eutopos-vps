"""Layanan lokalisasi eutopos: POST /localize, GET /health, dan GET /navgraph.

Peta yang dimuat:
    - Kalau DATABASE_URL ada: versi peta aktif area EUTOPOS_AREA (bawaan "demo") dari
      PostgreSQL. Belum ada versi aktif = layanan tetap menyala, /localize menjawab 503
      (lihat server/manage.py).
    - Kalau tidak: folder EUTOPOS_MAP_DIR (untuk pengembangan lokal tanpa database).

Konfigurasi lain lewat variabel lingkungan:
    EUTOPOS_MAX_KP           batas keypoint ALIKED, sama dengan peta (bawaan 1024)
    EUTOPOS_RESIZE           resolusi ALIKED, sama dengan peta (bawaan 1024)
    EUTOPOS_GLOBAL_RESIZE    resolusi MegaLoc (bawaan 512)
    EUTOPOS_K                jumlah kandidat foto peta (bawaan 5)
    EUTOPOS_DEVICE           cpu atau cuda (bawaan cpu: angka latensi untuk klaim diukur tanpa GPU)
    EUTOPOS_THREADS          batas thread torch, 0 = bawaan (bawaan 0)
    EUTOPOS_MIN_INLIERS      di bawah ini status "failed" (bawaan 50)
    CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD   autentikasi /api/* (server/auth.py)
    EUTOPOS_MAPS_ROOT        folder akar peta untuk navgraph.json per area (bawaan /maps)

Menjalankan tanpa database:
    set EUTOPOS_MAP_DIR=outputs\\demo
    fastapi dev
Dengan database: deploy/README.md.
"""

import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal

import torch
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlmodel import Session

from server import (
    active_map,
    app_tokens,
    area_api,
    buildings_api,
    calibration_api,
    candidate_map,
    localize_log,
    maps_api,
    mapset_api,
    mapset_content_api,
    mapset_localize,
    mapset_nav,
    mapset_registration,
    mapset_serving,
    nav_api,
    navgraph,
    stair_survey,
    stair_survey_api,
    uploads,
)
from server.alignment import DbAlign
from server.db import DB, active_version, engine_from_env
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
from server.localizer import Localizer, ModelPool


def _sweep_candidates(state, stop: threading.Event) -> None:
    while not stop.wait(candidate_map.SWEEP_S):
        state.candidates.sweep()


@asynccontextmanager
async def lifespan(app: FastAPI):
    if threads := int(os.environ.get("EUTOPOS_THREADS", 0)):
        torch.set_num_threads(threads)
    st = app.state
    st.area_id = st.map_version = st.localizer = st.reload_error = None
    st.candidates = None
    st.models = st.map_set = st.map_set_error = None
    slug = mapset_serving.serving_map_set()
    st.reloading = False
    # ponytail: satu lokalisasi dalam satu waktu. Model torch dipakai bersama dan server kecil
    # (2 vCPU). Kalau antrean permintaan jadi masalah, jalankan beberapa proses pekerja.
    st.lock = threading.Lock()
    stop = None
    if os.environ.get("DATABASE_URL"):
        engine = engine_from_env()
        stop = threading.Event()
        if slug:
            try:
                st.models = ModelPool(
                    os.getenv("EUTOPOS_DEVICE", "cpu"),
                    max_kp=int(os.getenv("EUTOPOS_MAX_KP", "1024")),
                )
            except Exception:
                logging.getLogger("eutopos").exception("Gagal menyiapkan model MapSet")
                st.map_set_error = "map set models unavailable"
        st.candidates = candidate_map.CandidateCache(engine, loader=active_map.load_localizer)
        threading.Thread(target=_sweep_candidates, args=(st, stop), daemon=True).start()
        with Session(engine) as s:
            v = active_version(s, active_map.serving_area())
        if v:
            try:
                st.localizer = active_map.load_localizer(
                    Path(v.path),
                    align_source=DbAlign(engine, v.id).get,
                    **({"models": st.models} if st.models is not None else {}),
                )
                st.area_id, st.map_version = v.area_id, v.version
            except Exception as e:
                # Tetap menyala, /localize 503: dashboard di proses ini dipakai untuk menerbitkan
                # versi lain. Tanpa ini api restart berulang dan dashboard ikut mati.
                logging.getLogger("eutopos").exception("gagal memuat peta aktif")
                st.reload_error = f"version {v.version} failed to load at startup ({e})"
        if slug and st.models is not None:
            try:
                threading.Thread(
                    target=mapset_serving.refresh_loop, args=(st, engine, slug, stop), daemon=True
                ).start()
            except RuntimeError:
                logging.getLogger("eutopos").exception("Gagal memulai penyegaran MapSet")
                st.map_set_error = "map set refresh unavailable"
        if active_map.auto_publish_enabled():
            publisher = threading.Thread(
                target=active_map.publish_loop, args=(st, engine, stop), daemon=True
            )
            publisher.start()
        mapset_registration.recover_interrupted(engine)
        threading.Thread(
            target=mapset_registration.registration_loop, args=(engine, stop), daemon=True
        ).start()
        stair_survey.recover_interrupted(engine)
        threading.Thread(target=stair_survey.survey_loop, args=(engine, stop), daemon=True).start()
    else:
        if slug:
            st.map_set_error = "map set requires a database"
        st.localizer = active_map.load_localizer(Path(os.environ["EUTOPOS_MAP_DIR"]))
    try:
        yield
    finally:
        if stop is not None:
            stop.set()


def _restrict_app_bearer(request: Request) -> None:
    if request.scope.get("endpoint") in (
        uploads.create,
        uploads.get,
        candidate_localize,
        buildings_api.list_buildings,
    ):
        return
    if any(app_tokens.has_app_bearer(value) for value in request.headers.getlist("authorization")):
        raise HTTPException(401, "app token is not allowed on this route")


app = FastAPI(title="eutopos-vps", lifespan=lifespan, dependencies=[Depends(_restrict_app_bearer)])
app.include_router(app_tokens.router)
app.include_router(buildings_api.router)
app.include_router(uploads.router)
app.include_router(maps_api.router)
app.include_router(mapset_api.router)
app.include_router(mapset_content_api.router)
app.include_router(stair_survey_api.router)
app.include_router(mapset_localize.router)
app.include_router(mapset_nav.router)
app.include_router(navgraph.router)
app.include_router(area_api.router)
app.include_router(nav_api.router)
app.include_router(calibration_api.router)
app.include_router(localize_log.router)


class HealthResponse(BaseModel):
    status: Literal["ok", "no_map"]
    area_id: str | None
    map_version: int | None
    map_images: int
    device: str | None
    aligned: bool
    map_set: dict | None = None


@app.get("/health")
def health(request: Request) -> HealthResponse:
    st = request.app.state
    loc: Localizer | None = st.localizer
    return HealthResponse(
        map_set=mapset_localize.health(st),
        status="ok" if loc else "no_map",
        area_id=st.area_id,
        map_version=st.map_version,
        map_images=len(loc.db_names) if loc else 0,
        device=str(loc.dev) if loc else None,
        aligned=bool(loc and loc.align is not None),
    )


@app.post("/localize")
def localize(
    request: Request,
    image: Annotated[UploadFile, File(description="Foto JPEG atau PNG")],
    fx: Annotated[float | None, Form(gt=0)] = None,
    fy: Annotated[float | None, Form(gt=0)] = None,
    cx: Annotated[float | None, Form(gt=0)] = None,
    cy: Annotated[float | None, Form(gt=0)] = None,
    prior_x: Annotated[float | None, Form()] = None,
    prior_y: Annotated[float | None, Form()] = None,
    prior_radius_m: Annotated[float | None, Form()] = None,
) -> LocalizeResponse:
    """Intrinsik (fx, fy, cx, cy) opsional, untuk foto yang SUDAH tegak. Kalau tidak dikirim,
    dipakai intrinsik peta (resolusi sama) atau taksiran dari EXIF."""
    st = request.app.state
    entry = {"area_id": st.area_id, "map_version": st.map_version}
    return _logged_localize(
        entry,
        lambda: _localize(request, image, fx, fy, cx, cy, prior_x, prior_y, prior_radius_m, entry),
    )


@app.post("/localize-multi")
def localize_multi(
    request: Request,
    frames: Annotated[str, Form(description="Daftar JSON metadata 2 sampai 6 frame")],
    image_0: Annotated[UploadFile | None, File()] = None,
    image_1: Annotated[UploadFile | None, File()] = None,
    image_2: Annotated[UploadFile | None, File()] = None,
    image_3: Annotated[UploadFile | None, File()] = None,
    image_4: Annotated[UploadFile | None, File()] = None,
    image_5: Annotated[UploadFile | None, File()] = None,
) -> MultiLocalizeResponse:
    """Lokalisasi multi-frame (2-6 foto) dengan konsensus penyelarasan 4-DoF (R5)."""
    st = request.app.state
    entry = {"area_id": st.area_id, "map_version": st.map_version}
    uploads_list = [image_0, image_1, image_2, image_3, image_4, image_5]
    return _logged_localize_multi(
        entry, lambda: _localize_multi(request, uploads_list, frames, entry)
    )


@app.post("/versions/{version_id}/localize")
def candidate_localize(
    version_id: int,
    request: Request,
    image: Annotated[UploadFile, File(description="Foto JPEG atau PNG")],
    user: app_tokens.CaptureUser,
    s: DB,
    fx: Annotated[float | None, Form(gt=0)] = None,
    fy: Annotated[float | None, Form(gt=0)] = None,
    cx: Annotated[float | None, Form(gt=0)] = None,
    cy: Annotated[float | None, Form(gt=0)] = None,
    prior_x: Annotated[float | None, Form()] = None,
    prior_y: Annotated[float | None, Form()] = None,
    prior_radius_m: Annotated[float | None, Form()] = None,
) -> LocalizeResponse:
    entry = {"candidate": True}
    if app_tokens.is_app_identity(user):
        logging.getLogger("eutopos").info("candidate localization requested by %s", user)
    return _logged_localize(
        entry,
        lambda: _candidate_pose(
            request, s, version_id, image, fx, fy, cx, cy, prior_x, prior_y, prior_radius_m, entry
        ),
    )


def _localize_multi(
    request: Request,
    uploads_list: list[UploadFile | None],
    raw_frames: str,
    entry: dict,
) -> tuple[MultiLocalizeResponse, int, int]:
    rgbs, raw_bytes, meta = read_multi(uploads_list, raw_frames, entry)
    st = request.app.state
    with st.lock:
        loc, area_id, map_version = st.localizer, st.area_id, st.map_version
        if loc is None:
            raise HTTPException(503, "no published map version for this area")
        if loc.align is None:
            raise HTTPException(409, "multi-frame localization requires an aligned map")
        entry.update(area_id=area_id, map_version=map_version)

        cameras, sources = multi_cameras(loc, rgbs, raw_bytes, meta)
        t_batch = time.perf_counter()
        if hasattr(loc, "localize_batch"):
            results = loc.localize_batch(rgbs, cameras)
        else:
            results = [loc.localize(rgb, cam) for rgb, cam in zip(rgbs, cameras, strict=True)]
        batch_s = time.perf_counter() - t_batch

    outcome = multi_outcome(results, meta, sources, loc.to_building, area_id, map_version, batch_s)
    return (
        outcome.response,
        sum(r.inliers for r in results),
        sum(r.correspondences for r in results),
    )


def _localize(
    request: Request,
    image: UploadFile,
    fx: float | None,
    fy: float | None,
    cx: float | None,
    cy: float | None,
    prior_x: float | None,
    prior_y: float | None,
    prior_radius_m: float | None,
    entry: dict,
) -> LocalizeResponse:
    prior_xy, prior_radius_m = _parse_prior(prior_x, prior_y, prior_radius_m)
    rgb, data, given = _read_photo(image, fx, fy, cx, cy, entry)
    st = request.app.state
    with st.lock:
        loc, area_id, map_version = st.localizer, st.area_id, st.map_version
    if loc is None:
        raise HTTPException(503, "no published map version for this area")
    entry.update(area_id=area_id, map_version=map_version)
    return _pose_response(
        loc,
        rgb,
        data,
        fx,
        fy,
        cx,
        cy,
        given,
        area_id,
        map_version,
        st.lock,
        prior_xy=prior_xy,
        prior_radius_m=prior_radius_m,
    )


def _candidate_pose(
    request,
    session,
    version_id,
    image,
    fx,
    fy,
    cx,
    cy,
    prior_x,
    prior_y,
    prior_radius_m,
    entry,
) -> LocalizeResponse:
    prior_xy, prior_radius_m = _parse_prior(prior_x, prior_y, prior_radius_m)
    st = request.app.state
    cache = getattr(st, "candidates", None)
    if cache is None:
        raise HTTPException(503, "candidate localization requires a database")
    rgb, data, given = _read_photo(image, fx, fy, cx, cy, entry)
    try:
        version = candidate_map.testable_version(session, version_id)
        area_id, map_version = version.area_id, version.version
        entry.update(area_id=area_id, map_version=map_version)
        with st.lock:
            served = (
                st.localizer if (area_id, map_version) == (st.area_id, st.map_version) else None
            )
        if served is not None:
            return _pose_response(
                served,
                rgb,
                data,
                fx,
                fy,
                cx,
                cy,
                given,
                area_id,
                map_version,
                st.lock,
                prior_xy=prior_xy,
                prior_radius_m=prior_radius_m,
            )

        # Pemuatan hanya memakai kunci cache. Inferensi mengambil st.lock dari dalam kunci cache.
        with cache.use(version_id) as (loc, area_id, map_version):
            entry.update(area_id=area_id, map_version=map_version)
            try:
                return _pose_response(
                    loc,
                    rgb,
                    data,
                    fx,
                    fy,
                    cx,
                    cy,
                    given,
                    area_id,
                    map_version,
                    st.lock,
                    prior_xy=prior_xy,
                    prior_radius_m=prior_radius_m,
                )
            finally:
                del loc
    except candidate_map.CandidateUnavailable as e:
        raise HTTPException(e.status, str(e)) from e


def _pose_response(
    loc,
    rgb,
    data,
    fx,
    fy,
    cx,
    cy,
    given,
    area_id,
    map_version,
    lock,
    *,
    prior_xy: tuple[float, float] | None = None,
    prior_radius_m: float | None = None,
) -> LocalizeResponse:
    camera, source = camera_for(loc, rgb, data, fx, fy, cx, cy, given)
    with lock:
        if prior_xy is not None:
            r = loc.localize(rgb, camera, prior_xy=prior_xy, prior_radius_m=prior_radius_m)
        else:
            r = loc.localize(rgb, camera)

    return single_response(r, source, loc.to_building, area_id, map_version)


WEB_DIR = Path(__file__).resolve().parents[1] / "web" / "out"


def mount_web(app: FastAPI, directory: Path) -> bool:
    """Dashboard hasil next build (static export). Dipasang terakhir supaya rute API menang."""
    if not directory.is_dir():
        return False
    app.mount("/", StaticFiles(directory=directory, html=True), name="web")
    return True


mount_web(app, WEB_DIR)
