"""API dashboard: versi peta, laporan 3D, Terbitkan, status layanan (spesifikasi bagian 7 dan 9)."""

from datetime import datetime
from pathlib import Path

import plotly
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlmodel import select

from server import (
    active_map,
    alignment,
    auth,
    jobs,
    mapset,
    mesh_jobs,
    navgraph,
    splat_frame,
    splat_jobs,
    splat_pipeline,
    splat_views,
    system,
    uploads,
)
from server.db import (
    Area,
    Building,
    MapJob,
    MapSet,
    MapVersion,
    MeshJob,
    SplatJob,
    lock_area,
    publish,
)

MAPS_ROOT = Path("/maps")  # jalur peta di dalam container (deploy/compose.yaml)
PLOTLY_JS = Path(plotly.__file__).parent / "package_data" / "plotly.min.js"

router = APIRouter()


class SplatSummaryOut(BaseModel):
    gaussians: int | None
    psnr: float | None
    ssim: float | None
    lpips: float | None
    train_seconds: float | None
    built_at: str | None


class VersionOut(BaseModel):
    id: int
    area_id: str
    version: int
    status: str
    created_at: datetime
    published_by: str | None
    job_id: int | None
    has_report: bool
    has_splat: bool
    splat_status: str | None = None
    splat_stage: str | None = None
    splat_error: str | None = None
    splat_summary: SplatSummaryOut | None = None
    mesh_status: str | None = None
    mesh_stage: str | None = None
    mesh_error: str | None = None
    mesh_finished_at: str | None = None
    mesh_stale: bool = False
    mesh_waiting_alignment: bool = False
    mesh_reason: str | None = None
    building_id: int
    building_name: str
    navigation_ready: bool


def _report(v: MapVersion) -> Path | None:
    p = (Path(v.path) / "report.html").resolve()
    if p.is_relative_to(MAPS_ROOT.resolve()) and p.is_file():
        return p
    return None


def _splat(v: MapVersion) -> Path | None:
    p = (Path(v.path) / "splat" / "scene.sog").resolve()
    if p.is_relative_to(MAPS_ROOT.resolve()) and p.is_file():
        return p
    return None


def _align(s, v: MapVersion) -> dict | None:
    return alignment.version_alignment(s, v, MAPS_ROOT)


def preview_path(job: MapJob) -> Path | None:
    """Pratinjau job (preview.jpg di folder petanya), hanya kalau tepat di bawah /maps."""
    p = (MAPS_ROOT / job.area_id / f"job-{job.id}" / "preview.jpg").resolve()
    return p if p.is_relative_to(MAPS_ROOT.resolve()) and p.is_file() else None


def _out(s, v: MapVersion, area_buildings: dict[str, tuple[int, str]] | None = None) -> VersionOut:
    job = s.exec(select(MapJob.id).where(MapJob.map_version_id == v.id)).first()
    splat_job = s.exec(select(SplatJob).where(SplatJob.map_version_id == v.id)).first()
    splat_summary = None
    if splat_job and splat_job.status == "done" and splat_job.summary is not None:
        summary = splat_job.summary
        metrics = summary.get("metrics") or {}
        stages = summary.get("stage_seconds") or {}
        splat_summary = SplatSummaryOut(
            gaussians=summary.get("gaussians_after"),
            psnr=metrics.get("psnr"),
            ssim=metrics.get("ssim"),
            lpips=metrics.get("lpips"),
            train_seconds=stages.get("train"),
            built_at=summary.get("built_at"),
        )

    if area_buildings is not None and v.area_id in area_buildings:
        building_id, building_name = area_buildings[v.area_id]
    else:
        # area.building_id NOT NULL + FK: area dan gedung pasti ada, tanpa nilai cadangan palsu.
        area = s.get(Area, v.area_id)
        bld = s.get(Building, area.building_id)
        building_id, building_name = bld.id, bld.name

    navigation_ready = (
        v.status == "published"
        and _align(s, v) is not None
        and navgraph.graph_exists(s, v.area_id, root=MAPS_ROOT)
    )

    mesh = mesh_jobs.status_for(s, v)

    return VersionOut(
        **v.model_dump(
            include={"id", "area_id", "version", "status", "created_at", "published_by"}
        ),
        job_id=job,
        has_report=_report(v) is not None,
        has_splat=_splat(v) is not None,
        splat_status=splat_job.status if splat_job else None,
        splat_stage=splat_job.stage if splat_job else None,
        splat_error=splat_job.error if (splat_job and splat_job.status == "failed") else None,
        splat_summary=splat_summary,
        mesh_status=mesh["status"],
        mesh_stage=mesh["stage"],
        mesh_error=mesh["error"] if mesh["status"] == "failed" else None,
        mesh_finished_at=mesh["finished_at"],
        mesh_stale=mesh["stale"],
        mesh_waiting_alignment=mesh["waiting_alignment"],
        mesh_reason=mesh["reason"],
        building_id=building_id,
        building_name=building_name,
        navigation_ready=navigation_ready,
    )


@router.get("/api/versions")
def list_versions(user: uploads.User, s: uploads.DB) -> list[VersionOut]:
    stmt_areas = select(Area.id, Building.id, Building.name).join(
        Building, Area.building_id == Building.id
    )
    area_buildings = {aid: (bid, bname) for aid, bid, bname in s.exec(stmt_areas)}
    stmt = select(MapVersion).order_by(MapVersion.area_id, MapVersion.version.desc())
    return [_out(s, v, area_buildings=area_buildings) for v in s.exec(stmt)]


@router.get("/api/jobs/{job_id}/preview")
def job_preview(job_id: int, user: uploads.User, s: uploads.DB) -> FileResponse:
    job = s.get(MapJob, job_id)
    if job is None or (path := preview_path(job)) is None:
        raise HTTPException(404, "preview not found")
    return FileResponse(
        path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"}
    )


@router.get("/api/versions/{version_id}/report")
def report(version_id: int, user: uploads.User, s: uploads.DB) -> FileResponse:
    v = s.get(MapVersion, version_id)
    if v is None or (path := _report(v)) is None:
        raise HTTPException(404, "report not found")
    return FileResponse(path, media_type="text/html")


@router.get("/api/versions/{version_id}/splat")
def splat_file(version_id: int, user: uploads.User, s: uploads.DB) -> FileResponse:
    v = s.get(MapVersion, version_id)
    if v is None or (path := _splat(v)) is None:
        raise HTTPException(404, "splat not found")
    return FileResponse(path, media_type="application/octet-stream")


@router.get("/api/versions/{version_id}/splat/placement")
def splat_placement(version_id: int, user: uploads.User, s: uploads.DB) -> dict:
    v = s.get(MapVersion, version_id)
    if v is None:
        raise HTTPException(404, "version not found")
    align = _align(s, v)
    if align is None:
        raise HTTPException(
            404, detail={"code": "not_aligned", "message": "map version has no alignment"}
        )
    return splat_frame.placement(align["meter_from_model"])


@router.get("/api/versions/{version_id}/splat/views")
def splat_views_endpoint(version_id: int, user: uploads.User, s: uploads.DB) -> dict:
    v = s.get(MapVersion, version_id)
    if v is None:
        raise HTTPException(404, "version not found")
    sfm = splat_pipeline.sfm_dir(Path(v.path)).resolve()
    no_sfm = {"code": "no_sfm", "message": "map version has no SfM model"}
    if not sfm.is_relative_to(MAPS_ROOT.resolve()):
        raise HTTPException(404, detail=no_sfm)
    try:
        return splat_views.load_views(sfm)
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(404, detail=no_sfm) from e


@router.post("/api/versions/{version_id}/splat/rebuild", status_code=202)
def rebuild_splat(version_id: int, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "send with Content-Type: application/json")
    if not auth.is_admin(user):
        raise HTTPException(403, "only admins can rebuild the 3D view")
    v = s.get(MapVersion, version_id)
    if v is None:
        raise HTTPException(404, "version not found")
    if s.exec(
        select(MapJob.id).where(MapJob.map_version_id == v.id, MapJob.status == "deleting")
    ).first():
        raise HTTPException(409, "its job is being deleted")
    if not s.exec(select(MapJob.id).where(MapJob.map_version_id == v.id)).first():
        raise HTTPException(
            409,
            detail={
                "code": "splat_no_frames",
                "message": "this map version has no build job, so there are no frames to train on",
            },
        )
    try:
        splat_jobs.enqueue(s, v.id)
    except ValueError as e:
        msg = str(e)
        if msg == "already queued or running":
            raise HTTPException(
                409,
                detail={
                    "code": "splat_busy",
                    "message": "a 3D build is already queued or running for this version",
                },
            ) from e
        if msg == "map version not found":
            raise HTTPException(404, "version not found") from e
        raise
    return {"status": "queued"}


@router.post("/api/versions/{version_id}/mesh/rebuild", status_code=202)
def rebuild_mesh(version_id: int, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "send with Content-Type: application/json")
    if not auth.is_admin(user):
        raise HTTPException(403, "only admins can rebuild the mesh")
    v = s.get(MapVersion, version_id)
    if v is None:
        raise HTTPException(404, "version not found")
    if s.exec(
        select(MapJob.id).where(MapJob.map_version_id == v.id, MapJob.status == "deleting")
    ).first():
        raise HTTPException(409, "its job is being deleted")
    if v.status in {"rejected", "retired"}:
        raise HTTPException(
            409,
            detail={
                "code": "mesh_version_inactive",
                "message": "this map version is rejected or retired",
            },
        )
    if not s.exec(select(MapJob.id).where(MapJob.map_version_id == v.id)).first():
        raise HTTPException(
            409,
            detail={
                "code": "mesh_no_frames",
                "message": "this map version has no build job, so there are no frames for a mesh",
            },
        )
    if _align(s, v) is None:
        raise HTTPException(
            409,
            detail={
                "code": "mesh_not_aligned",
                "message": "this map version has no alignment",
            },
        )
    existing = s.exec(select(MeshJob).where(MeshJob.map_version_id == v.id)).first()
    if existing is not None and existing.status in {"queued", "running"}:
        raise HTTPException(
            409,
            detail={
                "code": "mesh_busy",
                "message": "a mesh build is already queued or running for this version",
            },
        )
    if mesh_jobs.queue_mesh(s, v.id, force=True) is None:
        raise HTTPException(500, "mesh job could not be queued")
    return {"status": "queued"}


@router.post("/api/versions/{version_id}/publish")
def publish_version(version_id: int, request: Request, user: uploads.User, s: uploads.DB) -> dict:
    # Tanpa isi, rute ini bisa dipicu formulir situs lain yang menumpang cookie Access (CSRF).
    # application/json butuh preflight CORS, dan layanan ini tidak mengizinkan CORS.
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "send with Content-Type: application/json")
    v = s.get(MapVersion, version_id)
    if v is None:
        raise HTTPException(404, "version not found")
    if s.exec(
        select(MapJob.id).where(MapJob.map_version_id == v.id, MapJob.status == "deleting")
    ).first():
        raise HTTPException(409, "its job is being deleted")
    lock_area(s, v.area_id)
    s.refresh(v)
    if entry := mapset.member_entry(s, v.area_id):
        slug = s.get(MapSet, entry.map_set_id).slug
        raise HTTPException(
            409, f"this area belongs to map set {slug}; switch versions from the map set editor"
        )
    st = request.app.state
    serving = v.area_id == active_map.serving_area()
    # ponytail: pemeriksaan tanpa kunci, dua klik dalam milidetik yang sama masih bisa lolos.
    # Cukup untuk satu operator; kunci terbitkan kalau pengguna dashboard bertambah.
    if serving and st.reloading:
        raise HTTPException(409, "a map is still loading; try again shortly")
    if not serving:
        v = publish(s, version_id, by=user)
        return {"version": _out(s, v), "reload": "other_area"}
    # Diterbitkan oleh thread setelah peta terbukti bisa dimuat (server/active_map.py).
    active_map.reload_in_background(st, s.get_bind(), v.id, user)
    return {"version": _out(s, v), "reload": "started"}


@router.delete("/api/versions/{version_id}", status_code=202)
def delete_version(version_id: int, response: Response, user: uploads.User, s: uploads.DB) -> dict:
    """Hapus sebuah versi peta (khusus admin).

    Versi hasil job ikut menghapus job-nya, lewat jalur yang sama dengan DELETE /api/jobs/{id}:
    api hanya menandai, pekerja yang menghapus folder petanya (api memasang /maps hanya-baca).
    Versi tanpa job (didaftarkan lewat CLI) hanya dihapus barisnya. Berkasnya milik pemilik dan
    tidak pernah disentuh, sama seperti berkas CLI di pekerja.
    """
    if not auth.is_admin(user):
        raise HTTPException(403, "only admins can delete map versions")
    v = s.get(MapVersion, version_id)
    if v is None:
        raise HTTPException(404, "version not found")
    lock_area(s, v.area_id)
    s.refresh(v)
    if v.status == "published":
        raise HTTPException(409, "this version is published; publish another version first")
    job = s.exec(select(MapJob).where(MapJob.map_version_id == v.id)).first()
    if job is None:
        s.delete(v)
        s.commit()
        response.status_code = 200
        return {"status": "deleted"}
    if reason := jobs.delete_block_reason(s, job):
        raise HTTPException(409, reason)
    if job.status != "deleting":
        jobs.request_delete(s, job)
    return {"status": "deleting", "job_id": job.id}


@router.get("/api/me")
def me(user: uploads.User) -> dict:
    """Identitas untuk menu akun. is_admin hanya menentukan tombol hapus, server tetap memeriksa."""
    return {"email": user, "is_admin": auth.is_admin(user)}


@router.get("/api/service")
def service(request: Request, user: uploads.User) -> dict:
    st = request.app.state
    return {
        "area_id": st.area_id,
        "map_version": st.map_version,
        "reloading": st.reloading,
        "reload_error": st.reload_error,
    }


@router.get("/api/system")
def system_diagnostics(request: Request, user: uploads.User) -> system.SystemDiagnostics:
    """Telemetri sistem nyata: kapasitas penyimpanan (/maps dan /data),
    komputasi GPU, suhu, dan uptime.
    """
    st = request.app.state
    return system.get_system_diagnostics(
        area_id=getattr(st, "area_id", None),
        map_version=getattr(st, "map_version", None),
        reloading=getattr(st, "reloading", False),
        reload_error=getattr(st, "reload_error", None),
    )


@router.get("/assets/plotly.min.js")
def plotly_js() -> FileResponse:
    # Pustaka publik (MIT): laporan 3D merujuk berkas ini, bukan menyematkan 4,8 MB per laporan.
    return FileResponse(PLOTLY_JS, media_type="text/javascript")
