"""Orkestrasi pekerja mesh dengan SQLite, fake runner, dan fake server.mesh_raycast."""

import importlib
import json
import os
import subprocess
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import numpy as np
import pytest
from sqlmodel import SQLModel, create_engine, delete, select

from server import alignment, floorplan, mesh_geometry, mesh_jobs, mesh_pipeline, navmesh, worker
from server import splat_pipeline as sp
from server.db import Alignment, Area, MapJob, MapVersion
from tests.conftest import make_building
from tests.test_mesh_io import (
    _PLY_DTYPE,
    _make_png_bytes,
    _make_textured_glb,
    _write_fused_ply,
    _write_vis,
)

STAGES = [
    "inputs",
    "undistort",
    "dense",
    "floor",
    "filter",
    "mesh",
    "clean",
    "fill",
    "texture",
    "pack",
    "place",
]

SAMPLE_ALIGN = {
    "meter_from_model": {
        "scale": 2.0,
        "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
        "translation": [0.0, 0.0, 0.0],
    },
    "reference_points": 6,
    "residual_median_m": 0.05,
}

OTHER_ALIGN = {
    "meter_from_model": {
        "scale": 2.5,
        "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
        "translation": [0.1, -0.2, 0.0],
    },
    "reference_points": 6,
    "residual_median_m": 0.05,
}


@pytest.fixture
def mw():
    return importlib.import_module("server.mesh_worker")


class FakeGpuLock:
    def __init__(self, on_enter=None, error=None):
        self.held = False
        self.events: list[str] = []
        self.on_enter = on_enter
        self.error = error

    def __enter__(self):
        self.events.append("enter")
        if self.on_enter is not None:
            self.on_enter()
        if self.error is not None:
            raise self.error
        self.held = True

    def __exit__(self, exc_type, exc, traceback):
        assert self.held
        self.held = False
        self.events.append("exit")


def _flag(argv: list[str], flag: str) -> str:
    assert argv.count(flag) == 1, f"missing flag {flag} in {argv}"
    return argv[argv.index(flag) + 1]


def _synthetic_scene_model(align: dict):
    """Bangun kamera, sparse, awan dense, dan mesh mentah konsisten di kerangka model."""
    m = align["meter_from_model"]
    # 4 kamera di G menghadap ke bawah (-z) dari ketinggian z = 1.25 m.
    cams_g = np.array(
        [
            [0.5, 0.5, 1.25],
            [1.5, 0.5, 1.25],
            [0.5, 1.5, 1.25],
            [1.5, 1.5, 1.25],
        ],
        dtype=np.float64,
    )
    rot_down = np.array([[1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0]], dtype=float)
    k_mat = np.array([[200.0, 0.0, 320.0], [0.0, 200.0, 240.0], [0.0, 0.0, 1.0]], dtype=float)
    cams_model = floorplan.to_model(cams_g, m)
    rot_m = rot_down @ floorplan.rotation_matrix(m)
    views = [
        {
            "name": f"mapping/f_{i}.jpg",
            "eye": cams_model[i].tolist(),
            "R": rot_m.tolist(),
            "K": k_mat.tolist(),
            "width": 640,
            "height": 480,
        }
        for i in range(len(cams_g))
    ]

    # Titik sparse di lantai z = 0.0 (area 2 x 2 m di G).
    gx, gy = np.meshgrid(np.linspace(0.1, 1.9, 10), np.linspace(0.1, 1.9, 10))
    sparse_g = np.column_stack((gx.ravel(), gy.ravel(), np.zeros(gx.size)))
    sparse_model = floorplan.to_model(sparse_g, m)

    # Titik dense: lantai + pendukung centroid dinding vertikal (dipertahankan) +
    # 3 titik cermin di bawah lantai (dibuang oleh filter).
    floor_dense_g = np.column_stack((gx.ravel()[:30], gy.ravel()[:30], np.zeros(30)))
    wall_support_g = np.array(
        [
            [0.0, 4.0 / 3.0, 0.5],
            [0.0, 2.0 / 3.0, 1.0],
            [2.0, 4.0 / 3.0, 0.5],
            [2.0, 2.0 / 3.0, 1.0],
        ]
    )
    below_dense_g = np.array([[0.5, 0.5, -0.5], [1.0, 1.0, -0.4], [1.5, 1.5, -0.6]])
    all_dense_model = floorplan.to_model(
        np.vstack((floor_dense_g, wall_support_g, below_dense_g)), m
    )
    fused_rows = np.zeros(len(all_dense_model), dtype=_PLY_DTYPE)
    fused_rows["x"] = all_dense_model[:, 0]
    fused_rows["y"] = all_dense_model[:, 1]
    fused_rows["z"] = all_dense_model[:, 2]
    fused_rows["nz"] = 1.0
    fused_rows["red"] = 128

    # Mesh mentah: sebagian lantai MVS + 2 dinding vertikal setinggi 1.5 m (menutup z kamera) +
    # 1 segitiga membran panjang jauh dari titik dense (dibuang oleh tahap clean).
    floor_cells = np.array([[i, j] for i in range(2, 6) for j in range(2, 6)], dtype=np.int64)
    fl_v, fl_f = mesh_geometry.fill_mesh(floor_cells, z_floor=0.0, cell=0.10)
    wall_v = np.array(
        [
            [0.0, 0.0, 0.0],
            [0.0, 2.0, 0.0],
            [0.0, 2.0, 1.5],
            [0.0, 0.0, 1.5],
            [2.0, 0.0, 0.0],
            [2.0, 2.0, 0.0],
            [2.0, 2.0, 1.5],
            [2.0, 0.0, 1.5],
        ],
        dtype=np.float64,
    )
    wall_f = np.array([[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]], dtype=np.int64) + len(fl_v)
    mem_v = np.array([[0.2, 0.2, 1.4], [1.8, 0.2, 1.4], [1.0, 1.8, 1.4]], dtype=np.float64)
    mem_f = np.array([[0, 1, 2]], dtype=np.int64) + len(fl_v) + len(wall_v)
    raw_v_g = np.vstack((fl_v, wall_v, mem_v))
    raw_f = np.vstack((fl_f, wall_f, mem_f))
    raw_v_model = floorplan.to_model(raw_v_g, m)

    return SimpleNamespace(
        views=views,
        centers_model=cams_model,
        sparse_model=sparse_model,
        fused_rows=fused_rows,
        raw_v_model=raw_v_model,
        raw_f=raw_f,
    )


def _install_fake_raycast(monkeypatch, raw_v_model: np.ndarray, raw_f: np.ndarray):
    saved: dict[Path, tuple[np.ndarray, np.ndarray]] = {}
    fake = ModuleType("server.mesh_raycast")

    def first_hit(vertices, faces):
        def cast(eye, dirs):
            return np.full(len(dirs), np.inf, dtype=np.float64)

        return cast

    def load_mesh(path: Path):
        p = Path(path)
        if p in saved:
            return saved[p]
        return raw_v_model.copy(), raw_f.copy()

    def save_ply(path: Path, vertices: np.ndarray, faces: np.ndarray) -> None:
        p = Path(path)
        saved[p] = (
            np.asarray(vertices, dtype=np.float64).copy(),
            np.asarray(faces, dtype=np.int64).copy(),
        )
        p.write_bytes(b"ply-fake")

    fake.first_hit = first_hit
    fake.load_mesh = load_mesh
    fake.save_ply = save_ply
    monkeypatch.setitem(sys.modules, "server.mesh_raycast", fake)
    return saved


def _make_fake_runner(
    calls: list[list[str]],
    scene,
    saved_meshes: dict[Path, tuple[np.ndarray, np.ndarray]],
    *,
    fail_on: str | None = None,
    after=None,
):
    def _tag(argv: list[str]) -> str:
        if "server.mesh_dense" in argv:
            return argv[argv.index("server.mesh_dense") + 1]
        for tool in ("InterfaceCOLMAP", "ReconstructMesh", "TextureMesh"):
            if tool in argv:
                return tool
        return Path(argv[0]).name

    def run(argv: list[str], log: Path) -> None:
        tag = _tag(argv)
        calls.append(list(argv))
        with log.open("a", encoding="utf-8") as f:
            f.write(f"$ {tag}\n")
        if tag == fail_on:
            with log.open("a", encoding="utf-8") as f:
                f.write(f"LOG TAIL MARKER FOR {tag}\n")
            raise worker.StageError(f"failed fake stage: {tag}")

        if tag == "undistort":
            dense = Path(_flag(argv, "--dense"))
            full = Path(_flag(argv, "--full"))
            export = Path(_flag(argv, "--export"))
            for root in (dense, full):
                (root / "images").mkdir(parents=True, exist_ok=True)
                (root / "sparse").mkdir(parents=True, exist_ok=True)
            (export / "cameras.json").write_text(
                json.dumps({"pycolmap": "4.2.1", "views": scene.views}), encoding="utf-8"
            )
            np.save(export / "centers.npy", scene.centers_model)
            np.save(export / "sparse.npy", scene.sparse_model)
        elif tag == "dense":
            out = Path(_flag(argv, "--out"))
            _write_fused_ply(out, scene.fused_rows)
            records = [[i % len(scene.views)] for i in range(len(scene.fused_rows))]
            _write_vis(Path(f"{out}.vis"), records)
        elif tag == "InterfaceCOLMAP":
            Path(_flag(argv, "-o")).write_bytes(b"scene-mvs")
        elif tag == "ReconstructMesh":
            Path(_flag(argv, "-o")).write_bytes(b"raw-ply")
        elif tag == "TextureMesh":
            mesh_path = Path(_flag(argv, "-m"))
            out_path = Path(_flag(argv, "-o"))
            verts, faces = saved_meshes[mesh_path]
            uv = np.zeros((len(verts), 2), dtype=np.float32)
            _make_textured_glb(
                out_path,
                [{"positions": verts + 0.005, "uv": uv, "faces": faces, "material": 0}],
                [_make_png_bytes(8, 8, (180, 120, 60))],
            )

        if after is not None:
            after(tag, argv, log)

    return run


@pytest.fixture
def case(tmp_path, monkeypatch):
    engine = create_engine("sqlite://")
    SQLModel.metadata.create_all(engine)
    session = worker.worker_session(engine)
    data, maps = tmp_path / "data", tmp_path / "maps"
    map_dir = maps / "floor10" / "job-7"
    mapping = sp.dataset_dir(data, 7) / "mapping"
    mapping.mkdir(parents=True)
    (mapping / "f_0.jpg").write_bytes(b"frame")
    sfm = sp.sfm_dir(map_dir)
    sfm.mkdir(parents=True)
    bld = make_building(session)
    session.add(Area(id="floor10", name="Test floor", building_id=bld.id))
    session.commit()
    version = MapVersion(area_id="floor10", version=1, path=str(map_dir))
    session.add(version)
    session.commit()
    map_job = MapJob(
        id=7, area_id="floor10", created_by="test", status="done", map_version_id=version.id
    )
    session.add(map_job)
    session.commit()
    session.add(
        Alignment(
            map_version_id=version.id,
            params=SAMPLE_ALIGN,
            stats={},
            status="applied",
            source="fit",
            created_by="test",
        )
    )
    session.commit()
    monkeypatch.setenv("EUTOPOS_MESH_AUTO", "1")
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(maps))
    job = mesh_jobs.queue_mesh(session, version.id)
    assert job is not None
    assert mesh_jobs.claim_next(session) is job

    scene = _synthetic_scene_model(SAMPLE_ALIGN)
    saved = _install_fake_raycast(monkeypatch, scene.raw_v_model, scene.raw_f)

    c = SimpleNamespace(
        session=session,
        engine=engine,
        data=data,
        maps=maps,
        map_dir=map_dir,
        version=version,
        map_job=map_job,
        job=job,
        work=mesh_pipeline.work_dir(data, 7),
        scene=scene,
        saved=saved,
    )
    try:
        yield c
    finally:
        session.close()
        engine.dispose()


def _run_process(mw, c, calls=None, **kwargs):
    calls = [] if calls is None else calls
    opts = dict(
        runner=_make_fake_runner(calls, c.scene, c.saved),
        lock=lambda: FakeGpuLock(),
        free_bytes=lambda p: 10**12,
        free_vram=lambda: 6000,
    )
    opts.update(kwargs)
    mw.process(c.session, c.job, c.data, c.maps, **opts)
    return calls


def test_stages_run_in_order_and_place_mesh(mw, case, monkeypatch):
    stages: list[str] = []
    real_set_stage = mesh_jobs.set_stage

    def track_stage(session, job, name):
        stages.append(name)
        real_set_stage(session, job, name)

    monkeypatch.setattr(mesh_jobs, "set_stage", track_stage)
    ticks = iter(range(100))
    _run_process(mw, case, clock=lambda: next(ticks))

    assert case.job.status == "done", case.job.error
    assert stages == STAGES
    mesh_file = navmesh.mesh_path(case.map_dir)
    assert mesh_file.is_file()
    bmin, bmax = navmesh.glb_bounds(mesh_file.read_bytes())
    assert len(bmin) == 3 and len(bmax) == 3
    assert sorted(p.name for p in case.work.iterdir()) == ["log.txt", "metrics.json"]


def test_lock_is_held_only_around_dense(mw, case):
    lock = FakeGpuLock()
    held_by_stage: dict[str, bool] = {}
    calls: list[list[str]] = []
    delegate = _make_fake_runner(calls, case.scene, case.saved)

    def checking_runner(argv, log):
        held_by_stage[case.job.stage] = lock.held
        delegate(argv, log)

    _run_process(mw, case, calls=calls, runner=checking_runner, lock=lambda: lock)

    assert case.job.status == "done", case.job.error
    assert lock.events == ["enter", "exit"] and not lock.held
    assert held_by_stage["dense"] is True
    for st in ("undistort", "mesh", "texture"):
        assert held_by_stage[st] is False


def test_low_vram_fails_before_dense(mw, case):
    calls: list[list[str]] = []
    lock = FakeGpuLock()
    _run_process(mw, case, calls=calls, lock=lambda: lock, free_vram=lambda: 512)

    assert case.job.status == "failed" and case.job.stage == "dense"
    assert "512 MiB" in case.job.error and f"{mw.MIN_FREE_VRAM_MIB} MiB" in case.job.error
    assert len(calls) == 1  # hanya undistort; dense tidak berjalan
    assert lock.events == ["enter", "exit"] and not lock.held
    assert not navmesh.mesh_path(case.map_dir).exists()


def test_unknown_vram_does_not_block(mw, case):
    _run_process(mw, case, free_vram=lambda: None)
    assert case.job.status == "done", case.job.error
    assert case.job.summary["vram_free_mib"] is None


def test_low_disk_fails_before_start(mw, case):
    calls: list[list[str]] = []
    _run_process(mw, case, calls=calls, free_bytes=lambda p: 100)

    assert case.job.status == "failed" and case.job.stage == "inputs"
    assert "20 GB" in case.job.error
    assert calls == []
    assert not case.work.exists()


def test_unaligned_version_fails_clearly(mw, case, monkeypatch):
    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: None)
    calls: list[list[str]] = []
    _run_process(mw, case, calls=calls)

    assert case.job.status == "failed" and case.job.stage == "inputs"
    assert "not aligned" in case.job.error
    assert calls == []


def test_version_without_build_job_fails_clearly(mw, case):
    case.session.exec(delete(MapJob).where(MapJob.id == case.map_job.id))
    case.session.commit()
    calls: list[list[str]] = []
    _run_process(mw, case, calls=calls)

    assert case.job.status == "failed" and case.job.stage == "inputs"
    assert "no frames" in case.job.error
    assert calls == []


def test_job_align_hash_is_the_alignment_used(mw, case):
    # Ganti penyelarasan ke OTHER_ALIGN sebelum process dimulai (job masih menyimpan hash lama).
    old_hash = case.job.align_hash
    current = case.session.exec(
        select(Alignment).where(
            Alignment.map_version_id == case.version.id, Alignment.status == "applied"
        )
    ).one()
    current.status = "superseded"
    case.session.add(current)
    case.session.flush()
    case.session.add(
        Alignment(
            map_version_id=case.version.id,
            params=OTHER_ALIGN,
            stats={},
            status="applied",
            source="fit",
            created_by="test",
        )
    )
    case.session.commit()

    new_scene = _synthetic_scene_model(OTHER_ALIGN)
    case.scene = new_scene
    # Perbarui fake load_mesh untuk scene baru.
    sys.modules["server.mesh_raycast"].load_mesh = lambda p: (
        case.saved[Path(p)]
        if Path(p) in case.saved
        else (new_scene.raw_v_model.copy(), new_scene.raw_f.copy())
    )

    _run_process(mw, case)

    new_hash = mesh_jobs.align_hash(OTHER_ALIGN)
    assert new_hash != old_hash
    assert case.job.status == "done", case.job.error
    assert case.job.align_hash == new_hash
    assert case.job.summary["align_hash"] == new_hash


def test_version_deleted_mid_job_is_tolerated(mw, case):
    calls: list[list[str]] = []

    def delete_version_after_dense(tag, argv, log):
        if tag == "dense":
            case.session.exec(delete(MapVersion).where(MapVersion.id == case.version.id))
            case.session.commit()

    runner = _make_fake_runner(calls, case.scene, case.saved, after=delete_version_after_dense)
    _run_process(mw, case, calls=calls, runner=runner)

    assert not navmesh.mesh_path(case.map_dir).exists()


def test_failure_keeps_old_mesh_and_cleans_workdir(mw, case):
    mesh_file = navmesh.mesh_path(case.map_dir)
    old_bytes = b"existing-mesh-must-stay"
    mesh_file.write_bytes(old_bytes)

    calls: list[list[str]] = []
    runner = _make_fake_runner(calls, case.scene, case.saved, fail_on="TextureMesh")
    _run_process(mw, case, calls=calls, runner=runner)

    assert case.job.status == "failed" and case.job.stage == "texture"
    assert "LOG TAIL MARKER FOR TextureMesh" in case.job.error
    assert mesh_file.read_bytes() == old_bytes
    assert [p.name for p in case.work.iterdir()] == ["log.txt"]


def test_summary_contains_metrics_and_tool_versions(mw, case):
    _run_process(mw, case)
    assert case.job.status == "done", case.job.error
    summary = case.job.summary
    expected_keys = {
        "align_hash",
        "stage_seconds",
        "floor",
        "filter",
        "clean",
        "fill",
        "pack",
        "triangles",
        "coverage",
        "sha256",
        "glb_bytes",
        "vram_free_mib",
        "versions",
        "params",
        "built_at",
    }
    assert expected_keys <= set(summary)
    assert summary["versions"] == {"pycolmap": "4.2.1", "openmvs": mesh_pipeline.OPENMVS_VERSION}
    assert summary["clean"]["faces_removed"] == 1
    assert summary["filter"]["removed"] == 3
    assert summary["fill"]["fill_cells"] > 0
    assert summary["coverage"] >= navmesh.MIN_MESH_COVERAGE
    assert summary["glb_bytes"] == navmesh.mesh_path(case.map_dir).stat().st_size
    assert set(summary["stage_seconds"]) == set(STAGES)
    metrics_file = json.loads((case.work / "metrics.json").read_text(encoding="utf-8"))
    assert metrics_file["sha256"] == summary["sha256"]


def test_claim_when_idle_waits_for_map_work(mw, case):
    mesh_jobs.fail(case.session, case.job, "retry")
    mesh_jobs.queue_mesh(case.session, case.version.id)
    case.map_job.status = "queued"
    case.session.add(case.map_job)
    case.session.commit()

    assert mw.claim_when_idle(case.session) is None
    case.session.refresh(case.job)
    assert case.job.status == "queued"

    case.map_job.status = "done"
    case.session.add(case.map_job)
    case.session.commit()
    claimed = mw.claim_when_idle(case.session)
    assert claimed is case.job and claimed.status == "running"


def test_module_imports_without_heavy_dependencies():
    code = (
        "import sys, server.mesh_worker, server.mesh_pipeline; "
        "bad = {'trimesh', 'embreex', 'torch', 'gsplat', 'hloc', 'pycolmap', 'cv2'} "
        "& set(sys.modules); "
        "assert not bad, bad"
    )
    result = subprocess.run(
        [sys.executable, "-B", "-c", code],
        cwd=Path(__file__).resolve().parents[1],
        env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"),
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
