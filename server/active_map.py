"""Peta aktif yang dimuat /localize, dan penukarannya setelah Terbitkan (spesifikasi bagian 7).

Peta baru dimuat di thread latar. Selama memuat, /localize tetap memakai peta lama. Versi baru
diterbitkan di database SETELAH terbukti bisa dimuat: kalau gagal (berkas rusak, GPU penuh, proses
mati di tengah), database tidak berubah, peta lama tetap dipakai, galatnya ditampilkan dashboard.
"""

import logging
import os
import threading
from collections.abc import Callable
from itertools import groupby
from pathlib import Path

from sqlmodel import Session, select

from server import alignment, jobs, mapset, navgraph
from server.alignment import DbAlign
from server.db import MapJob, MapVersion, lock_area, publish, set_status
from server.localizer import MIN_INLIERS, Localizer, ModelPool

log = logging.getLogger("eutopos")


def _env_int(name: str, default: int) -> int:
    return int(os.environ.get(name, default))


def serving_area() -> str:
    return os.environ.get("EUTOPOS_AREA", "demo")


def load_localizer(map_dir: Path, align_source=None, models: ModelPool | None = None) -> Localizer:
    return Localizer(
        map_dir,
        max_kp=_env_int("EUTOPOS_MAX_KP", 1024),
        resize=_env_int("EUTOPOS_RESIZE", 1024),
        global_resize=_env_int("EUTOPOS_GLOBAL_RESIZE", 512),
        k=_env_int("EUTOPOS_K", 5),
        device=os.environ.get("EUTOPOS_DEVICE", "cpu"),
        min_inliers=_env_int("EUTOPOS_MIN_INLIERS", MIN_INLIERS),
        align_source=align_source,
        models=models,
    )


def reload_in_background(
    state,
    engine,
    version_id: int,
    by: str | None,
    on_error: Callable[[Exception], None] | None = None,
    install: Callable[[Session, MapVersion], None] | None = None,
) -> threading.Thread:
    """Muat versi peta, terbitkan atas nama `by`, lalu tukar peta yang dilayani.

    Mode MapSet memakai model bersama juga saat peta aktif diganti."""
    state.reloading, state.reload_error = True, None

    def run():
        label = f"version id {version_id}"
        try:
            with Session(engine) as s:
                v = s.get(MapVersion, version_id)
                area_id, label, path = v.area_id, f"version {v.version}", Path(v.path)
            # tanpa sesi database terbuka selama memuat
            models = getattr(state, "models", None)
            localizer = load_localizer(
                path,
                align_source=DbAlign(engine, version_id).get,
                **({"models": models} if models is not None else {}),
            )
            with Session(engine) as s:
                lock_area(s, area_id)
                if install is None:
                    if mapset.member_entry(s, area_id) is not None:
                        return
                    v = publish(s, version_id, by=by)
                else:
                    v = publish(s, version_id, by=by, commit=False)
                    install(s, v)
                    s.commit()
                published_area, published_version = v.area_id, v.version
            with state.lock:
                state.localizer, state.area_id, state.map_version = (
                    localizer,
                    published_area,
                    published_version,
                )
        except Exception as e:
            log.exception("gagal menerbitkan %s", label)
            state.reload_error = f"{label} failed to publish ({e}); still serving the previous map"
            if on_error is not None:
                try:
                    on_error(e)
                except Exception:
                    log.exception("gagal mencatat penolakan %s", label)
        finally:
            state.reloading = False

    t = threading.Thread(target=run, daemon=True)
    t.start()
    return t


PUBLISH_POLL_S = 10


def auto_publish_enabled() -> bool:
    return os.environ.get("EUTOPOS_AUTO_PUBLISH", "").strip().lower() in {"1", "true", "yes", "on"}


def _reject_failed_publish(engine, version_id: int, error: Exception) -> None:
    with Session(engine) as session:
        version = session.get(MapVersion, version_id)
        if version is None:
            return
        lock_area(session, version.area_id)
        session.refresh(version)
        if version.status != "ready" or mapset.member_entry(session, version.area_id):
            return
        job = session.exec(select(MapJob).where(MapJob.map_version_id == version_id)).first()
        if job is None:
            set_status(session, version_id, "rejected")
        else:
            jobs.reject(session, job, version, f"Map could not be loaded: {error}", "publish")


def publish_ready(state, engine) -> list[threading.Thread]:
    threads = []
    with Session(engine) as session:
        ready = session.exec(
            select(MapVersion.area_id, MapVersion.id)
            .where(MapVersion.status == "ready")
            .order_by(MapVersion.area_id, MapVersion.version.desc())
        ).all()
        for area, rows in groupby(ready, key=lambda row: row[0]):
            serving = area == serving_area()
            if serving and state.reloading:
                continue
            lock_area(session, area)
            if mapset.member_entry(session, area) is not None:
                session.rollback()
                continue
            newest_id, *older_ids = (version_id for _, version_id in rows)
            for older_id in older_ids:
                set_status(session, older_id, "retired", commit=False)
            if serving:
                version = session.get(MapVersion, newest_id)
                aligned = (
                    version is not None
                    and alignment.version_alignment(session, version, navgraph.maps_root())
                    is not None
                )
                session.commit()
                if not aligned:
                    continue
                threads.append(
                    reload_in_background(
                        state,
                        engine,
                        newest_id,
                        by="system",
                        on_error=lambda error, version_id=newest_id: _reject_failed_publish(
                            engine, version_id, error
                        ),
                    )
                )
            else:
                publish(session, newest_id, by="system")
    return threads


def publish_loop(state, engine, stop: threading.Event, interval: float = PUBLISH_POLL_S) -> None:
    while not stop.wait(interval):
        try:
            publish_ready(state, engine)
        except Exception:
            log.exception("gagal memeriksa versi peta untuk publish otomatis")
