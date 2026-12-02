# Pekerja mesh otomatis per versi peta: rencana implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Setiap versi peta yang selaras otomatis mendapat `mesh.glb` (resep 12b) dari pekerja mesh di PC lab, sehingga
editor 3D bisa langsung dipakai.

**Architecture:** Service `mesh-worker` baru meniru splat-worker: tabel `mesh_job` (satu baris per versi), antrean
otomatis setelah map build dan setelah penyelarasan diterapkan, logika antrean GPU bersama di `server/gpu_jobs.py`.
Tahap resep 12b dipisah menjadi fungsi murni (numpy/scipy, teruji tanpa GPU) dan pemanggilan alat (pycolmap CUDA,
OpenMVS) lewat `worker.run`. Hasil ditulis atomik ke `navmesh.mesh_path(version.path)` lewat validasi yang sama dengan
`manage mesh import`.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, Alembic, pytest, ruff; image `deploy/Dockerfile.mesh` (base `ubuntu:24.04`,
pycolmap-cuda12 4.2.1, OpenMVS v2.4.0 resmi, trimesh dan embreex hanya di image mesh); Next.js dashboard.

**Spec:** `docs/specs/2026-11-30-mesh-worker-otomatis-design.md` (disetujui Bagus 2026-11-30).

## Global Constraints

- Worktree `D:/wt/mesh-worker`, cabang `feat/mesh-worker` dari `origin/main` `e510f0f`, tanpa upstream.
- **Commit hanya atas perintah Bagus**, tanpa atribusi AI; push dan merge hanya atas perintah terpisah. Agen (agy) tidak
  menjalankan git; Claude memverifikasi diff dan menjalankan commit atas perintah.
- Tanpa dependensi Python baru di `pyproject.toml`/`uv.lock` (image layanan). trimesh, embreex, scipy versi mesh, dan
  pycolmap-cuda12 hanya dipasang di `deploy/Dockerfile.mesh`. Kode yang diimpor modul layanan atau tes di image tes
  hanya boleh memakai numpy dan scipy (sudah ada lewat hloc); kode yang butuh trimesh atau embree diisolasi di
  `server/mesh_raycast.py` dan diuji dengan `pytest.importorskip`.
- Hanya image resmi dengan digest dipin: `Dockerfile.mesh` memakai base
  `ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b` (diambil di Task 0b; revisi
  30 Nov, spec keputusan 5: OpenMVS v2.4.0 butuh glibc 2.38, base pytorch splat hanya 2.35). Tanpa image Docker Hub
  pihak ketiga.
- Lapisan apt persis hasil sapuan `ldd` Task 0b: `ca-certificates curl unzip libgomp1 libsm6 libice6 libx11-6 libxext6`.
  Pustaka CUDA dari wheel (`site-packages/nvidia/cuda_runtime/lib` dan `nvidia/curand/lib` di venv) didaftarkan ke
  `/etc/ld.so.conf.d/` lalu `ldconfig`. Tanpa paket driver NVIDIA (driver dari host lewat `--gpus all`).
- OpenMVS dari `https://github.com/cdcseacave/openMVS/releases/download/v2.4.0/OpenMVS_Ubuntu_x64.zip` dengan SHA-256
  `7104ae1ddd6ca38fbca9e0e4a70b20af59e21e0b497eb7181c864fbf38ca8d00` dikunci di Dockerfile (build gagal bila berbeda).
- `mem_limit` service `mesh-worker`: `11g` (Task 0b: puncak RAM cgroup 8,28 GiB di tahap dense, ditambah 25 persen,
  dibulatkan ke atas per GiB). Perlu ditinjau ulang setelah area kedua.
- **Pack memakai posisi sumber, bukan posisi GLB TextureMesh** (Task 0b): posisi vertex keluaran TextureMesh bergeser
  sampai 2,02 cm dari mesh masukan, sehingga cek toleransi warisan 12b menolaknya. GLB akhir memakai posisi vertex
  mesh masukan (`clean` plus `isi_lantai`) dan UV serta atlas dari TextureMesh. Setiap vertex atlas dipetakan ke vertex
  sumber terdekat (`cKDTree`); setiap muka atlas, dengan kunci tiga indeks sumber terurut, wajib cocok dengan tepat satu
  muka masukan, dan himpunan muka atlas wajib sama dengan himpunan muka masukan (tidak ada yang hilang, ganda, atau
  tambahan). Jarak pemetaan terbesar (meter) dicatat di `summary`. Atlas boleh lebih dari satu (Task 0b: tiga atlas
  4096); disimpan JPEG kualitas 90, `subsampling=0`.
- Angka resep (spec bagian 6): PatchMatch `max_image_size` 640, 8 source view, 8 sampel, 2 iterasi, fusion
  `geometric`; RANSAC lantai pita 0,03 m, 8.192 percobaan, seed 11, kandidat z `[median_cam_z - 2.0, median_cam_z - 0.5]`;
  buang titik `z < z_floor - 0.10`; `ReconstructMesh --free-space-support 1 --remove-spurious 5`; M2L sisi > 0,5 m dan
  centroid > 0,10 m; isi lantai sel 0,10 m, >= 3 kamera, 0,5 sampai 6 m, toleransi sinar 0,05 m, penghalang
  `abs(nz) < 0.2` di pita `z_floor` sampai `z_floor + 0.5`; `TextureMesh --decimate 1 --close-holes 0 --resolution-level 0
  --global-seam-leveling 0 --local-seam-leveling 0 --max-texture-size 4096 --export-type glb`.
- Kerangka: G metrik z ke atas, GLB Y-up `(x, z, -y)`; `align_hash` = SHA-256 `json.dumps(align["meter_from_model"],
  sort_keys=True)`.
- Kegagalan mesh tidak boleh mengubah status map job atau versi.
- Cek tiap task server: `ruff check .`, `ruff format --check .`, `python -m pytest -q -p no:cacheprovider` (Git Bash di
  PATH, venv repo utama). Tiap task web: `cd web; node --test lib/` dan `npm run build`.
- Repo publik: tanpa nama server, IP, jalur PC lab, data lapangan. Tanpa em dash.

## Review Focus

1. **Versi dihapus saat job berjalan** (CASCADE menghapus baris job): pekerja tidak crash, tidak menulis `mesh.glb`
   setengah jadi; tes di Task 5 (`test_version_deleted_mid_job_is_tolerated`).
2. **Penyelarasan diterapkan saat job mesh sedang berjalan**: setelah job selesai dengan `align_hash` lama, job diantre
   ulang otomatis; tes di Task 2 (`test_finish_requeues_when_alignment_changed_meanwhile`).
3. **VRAM atau disk tidak cukup**: job gagal dengan alasan jelas sebelum tahap GPU, tanpa menyentuh `mesh.glb` lama;
   tes di Task 5 (`test_low_vram_fails_before_dense`, `test_low_disk_fails_before_start`).
4. **Versi tanpa map job** (didaftarkan lewat CLI): tidak ada job, alasan tercatat; tes di Task 2
   (`test_queue_skips_version_without_build_job`).
5. **Mesh hasil impor manual lalu penyelarasan berubah**: impor tercatat sebagai job `done` stage `import`; perubahan
   penyelarasan mengantrekan bangun ulang; tes di Task 3 (`test_import_row_then_alignment_change_requeues`).

---

### Task 0: Spike resep 12b di dalam image prototipe (PC lab, buang)

Tujuan: membuktikan pycolmap-cuda12 dan OpenMVS berjalan berdampingan di satu image `ubuntu:24.04`, dan mengukur
waktu serta VRAM tiap tahap pada v3 job 28. Bukan kode produksi; di luar repo.

Lokasi: scratch baru di PC lab (`/tmp/mesh-worker-spike/`), container sementara, input baca saja (frame job 28, model SfM
dan penyelarasan versi v3). Hasil disalin ke `D:/spike-lapangan/mesh-worker-spike/`.

- [ ] **Step 1:** Dockerfile prototipe dari base digest di Global Constraints: venv Python 3.12 dengan
  `pycolmap-cuda12==4.2.1`, numpy, scipy, trimesh, embreex; OpenMVS zip v2.4.0 (SHA-256
  `7104ae1ddd6ca38fbca9e0e4a70b20af59e21e0b497eb7181c864fbf38ca8d00`), `libgomp1`, dan pustaka pycolmap dari `ldd`.
  Expected: `python -c "import pycolmap; print(pycolmap.__version__, pycolmap.has_cuda)"` -> `4.2.1 True`;
  `InterfaceCOLMAP`, `ReconstructMesh`, `TextureMesh` `--help` mencetak teks bantuan tanpa galat pemuatan pustaka
  (OpenMVS keluar dengan kode 1 saat `--help` tanpa input; kode keluar hanya dicatat). Catat ukuran image.
- [ ] **Step 2:** Jalankan tahap spec bagian 6 berurutan pada job 28 dengan angka Global Constraints (skrip spike
  11/12/12b sebagai acuan). Catat waktu tiap tahap, VRAM puncak (`nvidia-smi` sampling 1 s), RAM puncak, ukuran
  workspace puncak.
- [ ] **Step 3:** Bandingkan dengan 12b: segitiga, persen lantai MVS dan isi sintetis (definisi 12b), ukuran GLB,
  `coverage` kamera. Render satu pose yang sama dengan 12b.
- [ ] **Step 4:** `HASIL.md` dengan angka, SHA-256 OpenMVS zip, dan keputusan menurut tabel:

| Waktu total job | Keputusan |
|---|---|
| <= 60 menit | Lanjut Task 1 dengan resep apa adanya |
| 60 sampai 120 menit | Lanjut; Bagus memutuskan apakah `max_image_size` atau jumlah source view diturunkan |
| > 120 menit atau VRAM habis | Berhenti; revisi spec sebelum Task 1 |

**Gerbang:** Task 1 dimulai setelah Bagus membaca HASIL.md.

**Hasil (Task 0b, 30 Nov, diverifikasi Claude):** G1 sampai G3 lulus pada base `ubuntu:24.04` (putaran pertama di base
pytorch gagal G1). Image 2,03 GB. Jumlah durasi tahap 29 menit 14 detik (dense 20 menit 22 detik, texture 7 menit
11 detik); 39 menit 10 detik kalender termasuk jeda perbaikan skrip, jadi keputusan: lanjut Task 1 dengan resep apa
adanya. PatchMatch berjalan di GPU (utilisasi 96 sampai 98 persen) dengan VRAM puncak hanya 228 MiB di atas baseline
karena `max_image_size` 640. Dibanding 12b: segitiga `clean` 444.371 (12b 444.460), lantai MVS 56,49 persen, isi
sintetis 42,71 persen, 0 pelanggaran, raycast 9/9, cakupan kamera 661/661, GLB 18,84 MB. Lubang dinding dan fragmen
plafon sama dengan 12b. Nilai yang dikunci dari hasil ini ada di Global Constraints (digest base, apt, `mem_limit`,
aturan pack).

---

### Task 1: Logika antrean GPU bersama

**Files:**
- Create: `server/gpu_jobs.py`
- Modify: `server/splat_worker.py` (memakai `gpu_jobs`, perilaku sama)
- Test: `tests/test_gpu_jobs.py`; `tests/test_splat_worker.py` TIDAK diubah dan harus lulus

**Interfaces:**
- Produces:
  - `free_vram_mib(timeout: float = 120.0) -> int | None` (dipindah dari splat_worker; splat_worker tetap mengekspor
    nama yang sama lewat impor, supaya monkeypatch tes lama berlaku).
  - `map_work_pending(session) -> bool` (dipindah).
  - `claim_when_idle(session, claim_next: Callable[[Session], T | None]) -> T | None`.
  - `fail_with_log(session, fail: Callable[[Session, T, str], None], job: T, exc: BaseException, log: Path | None,
    label: str) -> None` (rollback, pesan `str(exc)` setengah `ERROR_MAX` + ekor log, peringatan stderr bila baris
    sudah terhapus; isi persis blok `except` splat sekarang).
  - `run_forever(engine, label: str, recover_stale, claim_next, process, poll_s: float = POLL_S) -> NoReturn`.

- [ ] **Step 1:** Tes `test_claim_when_idle_waits_for_map_jobs`, `test_fail_with_log_truncates_and_tolerates_deleted_row`.
- [ ] **Step 2:** Jalankan; Expected FAIL (modul belum ada).
- [ ] **Step 3:** Implementasi dan ganti bagian splat_worker yang setara dengan pemanggilan `gpu_jobs`.
- [ ] **Step 4:** Suite penuh; Expected: semua lulus, `tests/test_splat_worker.py` tanpa perubahan.
- [ ] **Step 5 (commit atas izin):** `refactor(server): logika antrean GPU bersama untuk pekerja 3D`

---

### Task 2: Model, migrasi, dan antrean mesh

**Files:**
- Modify: `server/db.py` (model `MeshJob`)
- Create: `server/migrations/versions/0011_mesh_job.py`, `server/mesh_jobs.py`
- Test: `tests/test_mesh_jobs.py`

**Interfaces:**
- Produces:
  - `MeshJob(SQLModel, table=True)`, `__tablename__ = "mesh_job"`: `id`, `map_version_id` (fk `map_version.id`,
    `ondelete="CASCADE"`, `unique=True`), `status: str = "queued"`, `stage: str | None`, `align_hash: str | None`,
    `summary: dict | None` (JSON), `error: str | None`, `created_at`, `started_at: datetime | None`,
    `finished_at: datetime | None` (semua datetime `timezone=True`, pola `SplatJob`).
  - `mesh_jobs.align_hash(align: dict) -> str`.
  - `mesh_jobs.queue_mesh(session, version_id: int, *, force: bool = False) -> MeshJob | None`: kembali `None` tanpa
    galat bila `EUTOPOS_MESH_AUTO` mati dan `force` False, versi tidak ada, versi `rejected`/`retired`, versi tanpa map
    job, atau belum selaras; bila baris ada dan `queued`/`running`, kembali baris itu tanpa perubahan; bila `done` dengan
    `align_hash` sama dan `force` False, kembali baris tanpa perubahan; selain itu antre (baru atau ulang) dengan
    `align_hash` sekarang. Galat lain ditelan dengan peringatan stderr (pola `queue_splat`), tidak pernah melempar ke
    map build.
  - `claim_next`, `set_stage`, `finish(session, job, summary)`, `fail(session, job, error)`, `recover_stale(session)`
    meniru `splat_jobs`. `finish` memanggil `queue_mesh(..., force=True)` bila `align_hash` sekarang berbeda dengan
    milik job (penyelarasan berubah selama job).
  - `mesh_jobs.status_for(session, version) -> dict` (`status`, `stage`, `error`, `finished_at`, `stale`: job `done`
    dan `align_hash` beda dengan sekarang, `waiting_alignment`: tanpa job dan belum selaras).

- [ ] **Step 1:** Tes: `test_queue_requires_alignment`, `test_queue_skips_version_without_build_job`,
  `test_queue_is_noop_when_auto_off`, `test_queue_idempotent_while_active`, `test_queue_requeues_on_new_alignment`,
  `test_finish_requeues_when_alignment_changed_meanwhile`, `test_recover_stale_fails_running`,
  `test_status_for_reports_stale_and_waiting`, `test_migration_0011_up_down` (pola `tests/test_nav_db.py`
  `test_migration_0010_up_down`). Tes lama `test_migration_matches_models` menjaga kecocokan migrasi.
- [ ] **Step 2:** Jalankan; Expected FAIL.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Suite penuh lulus.
- [ ] **Step 5 (commit atas izin):** `feat(server): antrean job mesh per versi`

---

### Task 3: Pemicu dan pemilik tunggal mesh

**Files:**
- Modify: `server/worker.py` (panggil `mesh_jobs.queue_mesh` setelah `queue_splat`; `purge` menghapus
  `data/jobs/<id>/mesh`), `server/calibration_api.py` (`apply`: setelah commit penyelarasan, `queue_mesh`),
  `server/manage.py` (`align` dan `quick-align --install`: `queue_mesh` setelah install; `mesh import`: tulis baris
  `MeshJob` `done`, `stage="import"`, `align_hash` sekarang, `summary` `{"source": "import", "sha256": ...}`),
  `README.md` bagian 10 (profil `mesh`, `EUTOPOS_MESH_AUTO`, splat manual)
- Test: tambah ke `tests/test_worker.py`, `tests/test_calibration_api.py`, `tests/test_manage_mesh.py`

**Interfaces:**
- Consumes: `mesh_jobs.queue_mesh`, `mesh_jobs.align_hash`, `MeshJob` (Task 2).
- Produces: fungsi bersama `navmesh.place_mesh(data: bytes, version_path: str, cams_g, *, tmp_prefix=".mesh-") -> dict`
  (validasi `glb_bounds` dan `coverage`, salin atomik, kembali `{"sha256", "coverage", "cameras"}`); `manage mesh import`
  memakainya (perilaku dan pesan CLI sama, tes `test_manage_mesh.py` lama tetap lulus).

- [ ] **Step 1:** Tes: `test_build_finish_queues_mesh_when_aligned`, `test_build_finish_survives_mesh_queue_error`,
  `test_purge_removes_mesh_workdir`, `test_calibration_apply_queues_mesh`, `test_import_writes_done_row`,
  `test_import_row_then_alignment_change_requeues`.
- [ ] **Step 2:** Jalankan; Expected FAIL.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Suite penuh lulus.
- [ ] **Step 5 (commit atas izin):** `feat(server): pemicu mesh dari map build, penyelarasan, dan impor`

---

### Task 4: Geometri tahap murni

**Files:**
- Create: `server/mesh_geometry.py` (numpy/scipy saja), `server/mesh_raycast.py` (trimesh/embree, hanya di image mesh)
- Test: `tests/test_mesh_geometry.py`, `tests/test_mesh_raycast.py` (`pytest.importorskip("trimesh")`)

**Interfaces:**
- Produces (`mesh_geometry`):
  - `fit_floor(points_g: np.ndarray, camera_z: np.ndarray, *, band: float = 0.03, trials: int = 8192, seed: int = 11)
    -> dict` (`z_floor`, `normal`, `tilt_deg`, `inliers`, `candidates`); `ValueError` bila kandidat < 3.
  - `below_floor_mask(z: np.ndarray, z_floor: float, margin: float = 0.10) -> np.ndarray`.
  - `long_membrane_mask(vertices: np.ndarray, faces: np.ndarray, dense_points: np.ndarray, *, edge: float = 0.5,
    dist: float = 0.10) -> np.ndarray` (True = buang; scipy `cKDTree`).
  - `floor_fill_cells(bounds_xy, z_floor, has_mvs_floor: Callable, visible_count: Callable, blocked: Callable,
    cell: float = 0.10, min_cameras: int = 3) -> np.ndarray` (kunci sel; fungsi visibilitas dan penghalang
    diinjeksikan).
  - `fill_mesh(cells: np.ndarray, z_floor: float, cell: float = 0.10) -> tuple[np.ndarray, np.ndarray]` (dua segitiga
    per sel menghadap +z).
  - `to_gltf_yup(vertices_g: np.ndarray) -> np.ndarray` = `(x, z, -y)`.
  - `match_atlas_faces(source_vertices: np.ndarray, source_faces: np.ndarray, atlas_vertices: np.ndarray,
    atlas_faces: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]`: indeks vertex sumber untuk tiap vertex atlas,
    indeks muka sumber untuk tiap muka atlas, dan jarak pemetaan terbesar; `ValueError` bila ada muka atlas yang tidak
    ada di sumber atau muka ganda (aturan pack di Global Constraints). Dipanggil per primitive; pemanggil memeriksa
    gabungan semua primitive menutup setiap muka sumber tepat sekali.
- Produces (`mesh_raycast`): `visible_counts(vertices, faces, eyes, targets, near=0.5, far=6.0, tol=0.05) -> np.ndarray`,
  `wall_blocker(vertices, faces, z_floor) -> Callable[[np.ndarray], np.ndarray]` (aturan penghalang spec).

- [ ] **Step 1:** Tes dengan data sintetis dan angka spec: `test_fit_floor_recovers_plane_and_ignores_ceiling` (lantai
  z=-0,25 plus derau plus plafon z=2,5 -> `abs(z_floor + 0.25) < 0.01`, tilt < 1 derajat, seed tetap -> hasil
  deterministik), `test_below_floor_mask_margin`, `test_long_membrane_mask_keeps_supported_long_edges`,
  `test_floor_fill_respects_mvs_visibility_and_blockers`, `test_fill_mesh_faces_up`, `test_to_gltf_yup`,
  `test_match_atlas_faces_tolerates_drift` (vertex atlas digeser acak sampai 0,02 m dan dipecah per seam UV ->
  setiap muka atlas kembali ke muka sumbernya, jarak terbesar dilaporkan), `test_match_atlas_faces_rejects_unknown_face`,
  `test_match_atlas_faces_rejects_duplicate_face`,
  `test_visible_counts_occluded_by_wall` (importorskip).
- [ ] **Step 2:** Jalankan; Expected FAIL.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Suite penuh lulus (tes raycast dilewati di image tes tanpa trimesh; dicatat).
- [ ] **Step 5 (commit atas izin):** `feat(server): geometri tahap mesh (lantai, filter, membran, isi lantai)`

---

### Task 5: Pekerja mesh, image, dan service

**Files:**
- Create: `server/mesh_pipeline.py` (jalur kerja dan pembangun perintah), `server/mesh_dense.py` (undistort dan
  PatchMatch lewat pycolmap, hanya dijalankan di image mesh), `server/mesh_worker.py`, `deploy/Dockerfile.mesh`
- Modify: `deploy/compose.yaml` (service `mesh-worker`, profil `["mesh"]`, `mem_limit: 11g`, bind `/maps` dan
  `/data`, `EUTOPOS_MESH_AUTO` di service `worker` dan `api`), `tests/test_deploy_compose.py` bila tesnya memeriksa
  daftar service
- Test: `tests/test_mesh_pipeline.py`, `tests/test_mesh_worker.py`

**Interfaces:**
- Consumes: `gpu_jobs` (Task 1), `mesh_jobs` (Task 2), `navmesh.place_mesh` (Task 3), `mesh_geometry` dan
  `mesh_raycast` (Task 4).
- Produces:
  - `mesh_pipeline.work_dir(data: Path, map_job_id: int) -> Path` = `data / "jobs" / str(id) / "mesh"`.
  - Pembangun perintah (kembali `list[str]`, tanpa menjalankan): `interface_colmap_command`, `reconstruct_command`,
    `texture_command` dengan argumen persis Global Constraints. Dense dan undistort lewat skrip Python kecil
    `python -m server.mesh_dense <args>` yang memanggil pycolmap (dijalankan lewat `worker.run`, supaya log masuk ke
    `log.txt`).
  - `mesh_worker.process(session, job, data, maps, runner=run, lock=None, free_bytes=..., clock=..., free_vram=...)
    -> None`, tahap `inputs`, `undistort`, `dense`, `floor`, `filter`, `mesh`, `clean`, `fill`, `texture`, `pack`,
    `place`; `summary` berisi metrik spec bagian 7 dan versi alat; folder kerja dibersihkan (spec keputusan 8).
  - `mesh_worker.main()` lewat `gpu_jobs.run_forever`.

- [ ] **Step 1:** Tes dengan `runner` palsu yang menulis berkas keluaran palsu: `test_stages_run_in_order_and_place_mesh`,
  `test_commands_match_recipe` (argumen persis), `test_low_vram_fails_before_dense`, `test_low_disk_fails_before_start`,
  `test_version_deleted_mid_job_is_tolerated`, `test_failure_keeps_old_mesh_and_cleans_workdir`,
  `test_summary_contains_metrics_and_tool_versions`, `test_pack_uses_source_positions_and_atlas_uv` (GLB TextureMesh
  palsu dengan vertex bergeser 0,02 m dan dua atlas -> GLB akhir memakai posisi sumber, UV dan jumlah atlas dari
  masukan, jarak pemetaan tercatat di `summary`), `test_pack_fails_when_texture_drops_a_face`.
- [ ] **Step 2:** Jalankan; Expected FAIL.
- [ ] **Step 3:** Implementasi; Dockerfile dari prototipe Task 0b (digest base, lapisan apt, `ldconfig` pustaka CUDA
  wheel, SHA-256 OpenMVS sesuai Global Constraints). Tahap `pack` memakai `mesh_geometry.match_atlas_faces`.
- [ ] **Step 4:** Suite penuh lulus; `docker build -f deploy/Dockerfile.mesh .` di PC lab lulus (oleh agy).
- [ ] **Step 5 (commit atas izin):** `feat: pekerja mesh otomatis (resep 12b)`

---

### Task 6: API status dan bangun ulang

**Files:**
- Modify: `server/maps_api.py` (field versi `mesh_status`, `mesh_stage`, `mesh_error`, `mesh_finished_at`,
  `mesh_stale`, `mesh_waiting_alignment` dari `mesh_jobs.status_for`; `POST /api/versions/{id}/mesh` admin dengan
  `_write`, memanggil `queue_mesh(..., force=True)`, 409 dengan kode `mesh_no_frames`/`mesh_not_aligned`/
  `mesh_busy` meniru endpoint splat)
- Test: tambah ke `tests/test_maps_api.py`

- [ ] **Step 1:** Tes `test_versions_report_mesh_status`, `test_rebuild_mesh_requires_admin`,
  `test_rebuild_mesh_conflicts` (tiga kode 409).
- [ ] **Step 2:** Jalankan; Expected FAIL.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Suite penuh lulus.
- [ ] **Step 5 (commit atas izin):** `feat(server): status dan bangun ulang mesh di API versi`

---

### Task 7: Dashboard

**Files:**
- Modify: `web/lib/api.ts` (tipe field mesh, `rebuildMesh`), `web/lib/pipelineGraph.ts` (node "Build 3D" dari field
  mesh; splat tidak lagi menentukan node), halaman versi yang menampilkan splat (aksi splat manual tetap), i18n id/en
- Test: `web/lib/pipelineGraph.test.ts`

- [ ] **Step 1:** Tes node "Build 3D": antre, berjalan dengan tahap, selesai, gagal dengan alasan, basi, menunggu
  penyelarasan; splat apa pun tidak mengubah node.
- [ ] **Step 2:** Jalankan; Expected FAIL.
- [ ] **Step 3:** Implementasi; tombol "Bangun ulang mesh" untuk admin.
- [ ] **Step 4:** `node --test lib/`, `npm run build` dua kali, cek browser desktop dan 390 px (server dev lokal dengan
  baris `mesh_job` contoh).
- [ ] **Step 5 (commit atas izin):** `feat(web): status mesh di grafik pipeline dan halaman versi`

---

### Task 7b: Pengiriman mesh ke editor 3D

Temuan 30 Nov (diukur Claude di Chrome Bagus, area v3 lewat tunnel): `mesh.glb` 18,8 MB turun ~40 kB/s, editor
baru terbuka setelah ~7,5 menit dengan label "Updating" tanpa progres; setiap buka ulang mengunduh dari nol (tanpa
`Cache-Control`). Isi GLB Task 0b: geometri 12,2 MB (deflate -> 8,3 MB), tiga atlas JPEG 6,6 MB, enam primitive.
Jadi pengecil tekstur bukan pengungkit utama; yang utama adalah throughput tunnel, cache, dan kompresi geometri.

**Files:**
- Modify: `server/nav_api.py` (`get_mesh_glb`), `web/components/editor3d/Editor3D.tsx`, `web/lib/api.ts`
  (`navApi.meshUrl(areaId, sha)`), i18n id/en
- Create: `web/lib/editor3d/download.ts` (baca stream dengan progres)
- Test: `tests/test_nav_api.py`, `web/lib/editor3d/download.test.ts`

**Interfaces:**
- `GET /api/areas/{id}/mesh.glb?sha=<sha256>`: bila `sha` sama dengan `mesh_sha` berkas aktif, header
  `Cache-Control: private, max-age=31536000, immutable`; bila tanpa `sha` atau berbeda, `Cache-Control: no-cache`.
  `private` wajib (respons di balik Cloudflare Access, jangan di-cache edge). `ETag` = sha.
- Kompresi gzip bila klien mengirim `Accept-Encoding: gzip` (geometri turun ~32 persen): `GZipMiddleware` Starlette
  (belum terpasang di `server/app.py`, bawaan Starlette, tanpa dependensi baru). Header `X-Mesh-Size` = ukuran berkas
  tak terkompresi, karena `Content-Length` hilang saat gzip.
- `readWithProgress(response: Response, onProgress: (loaded: number, total: number | null) => void,
  signal: AbortSignal) -> Promise<ArrayBuffer>`; `loaded` = byte terdekode, total dari `X-Mesh-Size`.
- StatusBar editor saat `!data`: "Mengunduh mesh 3,2 / 18,8 MB" (atau tanpa total bila tidak diketahui), bukan
  "Updating".

- [ ] **Step 0 (agy, PC lab, baca saja):** ukur unduhan `mesh.glb` v3 dari `localhost:8000` di host dan lewat tunnel
  dari laptop (`curl -w '%{speed_download}'`, dengan dan tanpa gzip). Bila localhost cepat dan tunnel lambat, buka
  tiket terpisah untuk throughput tunnel; itu pengungkit terbesar dan di luar kode ini.
- [ ] **Step 1:** Tes `test_mesh_glb_immutable_when_sha_matches`, `test_mesh_glb_no_cache_when_sha_missing_or_stale`,
  `test_mesh_glb_gzip_when_accepted`; `download.test.ts`: progres naik monoton sampai total, `null` total saat
  `X-Mesh-Size` tidak ada, abort menolak dengan `AbortError`.
- [ ] **Step 2:** Jalankan; Expected FAIL.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Suite server dan `node --test lib/`, `npm run build`; cek browser: buka editor dua kali, pembukaan
  kedua memakai cache (DevTools "disk cache"), progres tampil saat pertama.
- [ ] **Step 5 (commit atas izin):** `feat: cache, gzip, dan progres unduhan mesh editor 3D`

Bukan tujuan task ini: kompresi meshopt/Draco (butuh dependensi dekoder web baru); dipertimbangkan hanya bila setelah
Step 0 dan task ini unduhan pertama masih terlalu lama.

---

### Task 8: Integrasi di PC lab (Bagus dan agy)

- [ ] Merge PR setelah Task 1 sampai 7 terverifikasi (atas perintah Bagus).
- [ ] `deploy/.env`: tambah `mesh` ke `COMPOSE_PROFILES`, `EUTOPOS_MESH_AUTO=1`, `EUTOPOS_SPLAT_AUTO=0`.
- [ ] Bangun ulang mesh v3 lewat tombol, lalu bandingkan dengan HASIL Task 0; buka editor 3D di dashboard.
- [ ] Satu map build baru dari aplikasi capture: mesh terantre dan selesai otomatis.
- [ ] Setelah bangun ulang v3: `/tmp` di kontainer `mesh-worker` tidak berisi berkas `*.log.INFO.*` (glog ke stderr
  lewat `GLOG_logtostderr=1`), dan `log.txt` job memuat baris log COLMAP. Uji 5c menemukan glog menulis dua berkas
  per job ke `/tmp` kontainer.
- [ ] Catatan: `place_mesh` menulis `mesh.glb` dengan mode 600 (berkas sementara). Aman selama semua layanan UID
  1000; ubah ke 644 bila ada pembaca dengan UID lain.
