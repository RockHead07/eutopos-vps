"""Pekerja mesh berurutan; bangun peta didahulukan dan hanya tahap dense menahan kunci GPU.

Jalankan dengan ``python -m server.mesh_worker``. Alat eksternal (pycolmap CUDA dan OpenMVS)
berjalan lewat worker.run; modul ini bisa diimpor di image uji tanpa trimesh atau pycolmap CUDA.
"""

import json
import shutil
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
from sqlmodel import select

from server import (
    alignment,
    floorplan,
    gpu_jobs,
    mesh_geometry,
    mesh_io,
    mesh_jobs,
    mesh_pipeline,
    navmesh,
    splat_pipeline,
)
from server.db import MapJob, MapVersion, MeshJob, engine_from_env
from server.gpu_lock import gpu_lock
from server.worker import (
    DATA,
    MAPS,
    MIN_FREE_BYTES,
    POLL_S,
    StageError,
    log_tail,
    run,
    worker_session,
)

# PatchMatch terukur 228 MiB di atas baseline pada max_image_size 640 (Task 0b); ambang 1 GiB
# memberi ruang aman bersama lokalisasi produksi.
MIN_FREE_VRAM_MIB = 1024

_RECIPE_PARAMS = {
    "max_image_size": 640,
    "source_views": 8,
    "samples": 8,
    "iterations": 2,
    "floor_band": 0.03,
    "floor_trials": 8192,
    "floor_seed": 11,
    "below_floor_margin": 0.10,
    "membrane_edge": 0.5,
    "membrane_distance": 0.10,
    "fill_cell": 0.10,
    "min_cameras": 3,
    "near": 0.5,
    "far": 6.0,
    "ray_tolerance": 0.05,
    "max_texture": 4096,
}


def free_vram_mib(timeout: float = 30.0) -> int | None:
    """VRAM bebas (MiB) menurut nvidia-smi; None bila tidak terukur."""
    try:
        done = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        if done.returncode != 0:
            return None
        lines = [line.strip() for line in done.stdout.splitlines() if line.strip()]
        value = int(lines[0])
    except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
        return None
    return value if value >= 0 else None


def _membrane_pct(vertices: np.ndarray, faces: np.ndarray, edge: float = 0.5) -> float:
    """Persen luas segitiga yang sisi terpanjangnya melebihi ambang membran."""
    if len(faces) == 0:
        return 0.0
    tris = vertices[faces]
    areas = 0.5 * np.linalg.norm(np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]), axis=1)
    total = float(areas.sum())
    if total <= 0.0:
        return 0.0
    max_edges = np.linalg.norm(tris - np.roll(tris, 1, axis=1), axis=2).max(axis=1)
    return float(100.0 * areas[max_edges > edge].sum() / total)


def _clean_work_dir(work: Path | None, *, keep: set[str]) -> None:
    """Hapus semua isi folder kerja kecuali berkas yang disimpan; tidak pernah melempar."""
    if work is None or not work.is_dir():
        return
    for entry in work.iterdir():
        if entry.name in keep:
            continue
        try:
            if entry.is_symlink() or entry.is_file():
                entry.unlink(missing_ok=True)
            elif entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
        except Exception:
            pass


def _require_nonempty(path: Path, message: str) -> None:
    if not path.is_file() or path.stat().st_size == 0:
        raise StageError(message)


def process(
    session,
    job: MeshJob,
    data: Path,
    maps: Path,
    runner=run,
    lock=None,
    free_bytes=lambda p: shutil.disk_usage(p).free,
    clock=time.monotonic,
    free_vram=free_vram_mib,
) -> None:
    """Jalankan seluruh tahap resep 12b untuk satu pekerjaan mesh; tidak pernah melempar."""
    work: Path | None = None
    log: Path | None = None
    stage_seconds: dict[str, float] = {}
    current_stage: str | None = None
    started: float | None = None

    def stage(name: str) -> None:
        nonlocal current_stage, started
        now = clock()
        if current_stage is not None and started is not None:
            stage_seconds[current_stage] = now - started
        current_stage, started = name, now
        mesh_jobs.set_stage(session, job, name)

    try:
        stage("inputs")
        lock = (lambda: gpu_lock(session.get_bind())) if lock is None else lock
        version = session.get(MapVersion, job.map_version_id)
        if version is None:
            raise StageError("map version no longer exists")
        version_id = version.id
        map_job = session.exec(select(MapJob).where(MapJob.map_version_id == version_id)).first()
        if map_job is None:
            raise StageError(
                "this map version has no build job, so there are no frames to build a mesh"
            )
        map_dir = Path(version.path)
        root, resolved = maps.resolve(), map_dir.resolve()
        if resolved == root or not resolved.is_relative_to(root):
            raise StageError(f"refusing to write outside the maps folder: {map_dir}")
        dataset = splat_pipeline.dataset_dir(data, map_job.id)
        mapping = dataset / "mapping"
        if not mapping.is_dir() or not any(p.is_file() for p in mapping.iterdir()):
            raise StageError(f"frames for this map are gone: {mapping}")
        sfm = splat_pipeline.sfm_dir(map_dir)
        if not sfm.is_dir():
            raise StageError(f"sfm model for this map is missing: {sfm}")
        align = alignment.version_alignment(session, version, maps)
        if align is None:
            raise StageError("map version is not aligned")
        used_align_hash = mesh_jobs.align_hash(align)
        job.align_hash = used_align_hash
        session.add(job)
        session.commit()
        if min(free_bytes(data), free_bytes(maps)) < MIN_FREE_BYTES:
            raise StageError("less than 20 GB of free disk; job not started")

        work = mesh_pipeline.work_dir(data, map_job.id)
        if work.exists():
            shutil.rmtree(work)
        work.mkdir(parents=True)
        log = work / "log.txt"

        stage("undistort")
        dense_dir, full_dir = work / "dense", work / "full"
        runner(mesh_pipeline.undistort_command(sfm, dataset, dense_dir, full_dir, work), log)
        cam_doc = json.loads((work / "cameras.json").read_text(encoding="utf-8"))
        pycolmap_version = str(cam_doc["pycolmap"])
        views = cam_doc["views"]
        centers = np.load(work / "centers.npy")
        sparse = np.load(work / "sparse.npy")

        stage("dense")
        fused_ply = work / "fused.ply"
        with lock():
            # Tidak terukur (None) tidak memblokir: alat sendiri akan gagal dengan galat jelas.
            vram_free = free_vram()
            if vram_free is not None and vram_free < MIN_FREE_VRAM_MIB:
                raise StageError(
                    f"not enough free GPU memory: {vram_free} MiB free, "
                    f"{MIN_FREE_VRAM_MIB} MiB needed; the GPU is busy, rebuild later"
                )
            runner(mesh_pipeline.dense_command(dense_dir, fused_ply), log)

        stage("floor")
        meter_from_model = align["meter_from_model"]
        cams_g = floorplan.to_building(centers, meter_from_model)
        sparse_g = floorplan.to_building(sparse, meter_from_model)
        floor_info = mesh_geometry.fit_floor(sparse_g, cams_g[:, 2])
        z_floor = floor_info["z_floor"]

        stage("filter")
        _, fused_rows = mesh_io.read_fused_ply(fused_ply)
        fused_xyz = np.column_stack((fused_rows["x"], fused_rows["y"], fused_rows["z"]))
        fused_g = floorplan.to_building(fused_xyz, meter_from_model)
        keep = ~mesh_geometry.below_floor_mask(fused_g[:, 2], z_floor)
        filtered_ply = work / "filtered.ply"
        filter_info = mesh_io.filter_fused(fused_ply, filtered_ply, keep, num_images=len(views))
        filtered_dense_g = fused_g[keep]

        stage("mesh")
        mvs_dense = work / "mvs-dense"
        mvs_dense_in = mvs_dense / "input"
        mvs_dense_in.mkdir(parents=True)
        (mvs_dense_in / "images").symlink_to(dense_dir / "images", target_is_directory=True)
        (mvs_dense_in / "sparse").symlink_to(dense_dir / "sparse", target_is_directory=True)
        (mvs_dense_in / "fused.ply").symlink_to(filtered_ply)
        (mvs_dense_in / "fused.ply.vis").symlink_to(Path(f"{filtered_ply}.vis"))
        dense_scene = mvs_dense / "scene.mvs"
        raw_ply = mvs_dense / "raw.ply"
        runner(mesh_pipeline.interface_colmap_command(mvs_dense_in, dense_scene, mvs_dense), log)
        _require_nonempty(dense_scene, "InterfaceCOLMAP produced no scene.mvs")
        runner(mesh_pipeline.reconstruct_command(dense_scene, raw_ply, mvs_dense), log)
        _require_nonempty(raw_ply, "ReconstructMesh produced no raw.ply")

        stage("clean")
        from server import mesh_raycast

        raw_v_model, raw_f = mesh_raycast.load_mesh(raw_ply)
        raw_v_g = floorplan.to_building(raw_v_model, meter_from_model)
        mem_before = _membrane_pct(raw_v_g, raw_f)
        drop = mesh_geometry.long_membrane_mask(raw_v_g, raw_f, filtered_dense_g)
        kept_f = raw_f[~drop]
        if len(kept_f) == 0:
            raise StageError("clean removed every face from the reconstructed mesh")
        used_ids, reindexed = np.unique(kept_f, return_inverse=True)
        clean_v = raw_v_g[used_ids]
        clean_f = reindexed.ravel().reshape(-1, 3).astype(np.int64)
        clean_info = {
            "faces_before": len(raw_f),
            "faces_after": len(clean_f),
            "faces_removed": int(drop.sum()),
            "membrane_pct_before": mem_before,
            "membrane_pct_after": _membrane_pct(clean_v, clean_f),
        }

        stage("fill")
        rot_g = floorplan.rotation_matrix(meter_from_model)
        cameras = [
            {
                "eye": floorplan.to_building(
                    np.asarray(v["eye"], dtype=float).reshape(1, 3), meter_from_model
                )[0],
                "R": np.asarray(v["R"], dtype=float) @ rot_g.T,
                "K": np.asarray(v["K"], dtype=float),
                "width": v["width"],
                "height": v["height"],
            }
            for v in views
        ]
        hit = mesh_raycast.first_hit(clean_v, clean_f)
        bounds_xy = (
            (float(clean_v[:, 0].min()), float(clean_v[:, 1].min())),
            (float(clean_v[:, 0].max()), float(clean_v[:, 1].max())),
        )
        fill_keys, fill_stats = mesh_geometry.floor_fill_cells(
            bounds_xy,
            z_floor,
            has_mvs_floor=lambda k: mesh_geometry.mvs_floor_mask(clean_v, clean_f, k, z_floor),
            visible_count=lambda p: mesh_geometry.visible_counts(cameras, p, hit),
            blocked=lambda xy: mesh_geometry.wall_blocked_mask(clean_v, clean_f, xy, z_floor),
        )
        fill_v, fill_f = mesh_geometry.fill_mesh(fill_keys, z_floor)
        n_clean = len(clean_f)
        if len(fill_f) > 0:
            combined_v_g = np.vstack((clean_v, fill_v))
            combined_f = np.vstack((clean_f, fill_f + len(clean_v)))
        else:
            combined_v_g = clean_v
            combined_f = clean_f
        combined_v_model = floorplan.to_model(combined_v_g, meter_from_model)
        external_ply = work / "external-mesh.ply"
        mesh_raycast.save_ply(external_ply, combined_v_model, combined_f)
        observed = fill_stats["observed_cells"]
        fill_info = {
            **fill_stats,
            "mvs_pct": float(100.0 * fill_stats["mvs_cells"] / observed) if observed > 0 else 0.0,
            "fill_pct": float(100.0 * fill_stats["fill_cells"] / observed) if observed > 0 else 0.0,
        }

        stage("texture")
        mvs_full = work / "mvs-full"
        mvs_full_in = mvs_full / "input"
        mvs_full_in.mkdir(parents=True)
        (mvs_full_in / "images").symlink_to(full_dir / "images", target_is_directory=True)
        (mvs_full_in / "sparse").symlink_to(full_dir / "sparse", target_is_directory=True)
        full_scene = mvs_full / "scene.mvs"
        textured_glb = mvs_full / "textured.glb"
        runner(mesh_pipeline.interface_colmap_command(mvs_full_in, full_scene, mvs_full), log)
        _require_nonempty(full_scene, "InterfaceCOLMAP produced no scene.mvs")
        runner(mesh_pipeline.texture_command(full_scene, external_ply, textured_glb, mvs_full), log)
        _require_nonempty(textured_glb, "TextureMesh produced no textured.glb")

        stage("pack")
        glb_bytes, pack_info = mesh_io.pack_textured(
            textured_glb,
            combined_v_model,
            combined_f,
            n_clean,
            to_output=lambda v: mesh_geometry.to_gltf_yup(
                floorplan.to_building(v, meter_from_model)
            ),
            distance_scale=float(meter_from_model["scale"]),
        )

        stage("place")
        exists = session.exec(select(MapVersion.id).where(MapVersion.id == version_id)).first()
        if exists is None or not map_dir.is_dir():
            raise StageError("map folder is gone; nothing was placed")
        placed = navmesh.place_mesh(glb_bytes, map_dir, cams_g)
        stage_seconds["place"] = clock() - started
        summary = {
            "align_hash": used_align_hash,
            "stage_seconds": stage_seconds,
            "floor": floor_info,
            "filter": filter_info,
            "clean": clean_info,
            "fill": fill_info,
            "pack": pack_info,
            "triangles": len(combined_f),
            "coverage": placed["coverage"],
            "sha256": placed["sha256"],
            "glb_bytes": len(glb_bytes),
            "vram_free_mib": vram_free,
            "versions": {
                "pycolmap": pycolmap_version,
                "openmvs": mesh_pipeline.OPENMVS_VERSION,
            },
            "params": dict(_RECIPE_PARAMS),
            "built_at": datetime.now(UTC).isoformat(),
        }
        (work / "metrics.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
        mesh_jobs.finish(session, job, summary)
        _clean_work_dir(work, keep={"log.txt", "metrics.json"})
    except Exception as exc:
        gpu_jobs.fail_with_log(session, mesh_jobs.fail, job, exc, log, "mesh", tail=log_tail)
        _clean_work_dir(work, keep={"log.txt"})


def claim_when_idle(session) -> MeshJob | None:
    return gpu_jobs.claim_when_idle(session, mesh_jobs.claim_next)


def main() -> None:
    engine = engine_from_env()
    with worker_session(engine) as session:
        count = mesh_jobs.recover_stale(session)
        print(f"{count} mesh jobs recovered as failed", flush=True)
    print("mesh-worker siap", flush=True)
    while True:
        with worker_session(engine) as session:
            job = claim_when_idle(session)
            if job is None:
                time.sleep(POLL_S)
                continue
            job_id = job.id
            print(f"mesh job {job_id} started", flush=True)
            process(session, job, DATA, MAPS)
            status = session.exec(select(MeshJob.status).where(MeshJob.id == job_id)).first()
            print(f"mesh job {job_id}: {status if status is not None else 'deleted'}", flush=True)


if __name__ == "__main__":
    main()
