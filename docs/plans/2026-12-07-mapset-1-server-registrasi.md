# MapSet rencana 1: server dan registrasi (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Server bisa menyimpan MapSet (beberapa area dalam satu kerangka), mendaftarkan area baru secara otomatis dari tumpang tindih, menyimpan penyelarasan manual dan penghubung, serta menegakkan aturan versi dan kalibrasi untuk area anggota.

**Architecture:** Lima tabel baru di `server/db.py` dengan migrasi `0012`. Matematika pose 4-DoF (Z atas) murni numpy di `server/mapset_math.py`. Aturan domain di `server/mapset.py`, API admin di `server/mapset_api.py`. Registrasi berjalan sebagai thread latar di proses API (pola `publish_loop`), memakai `Localizer` area tujuan dan fitur tersimpan area baru, di bawah `gpu_lock`.

**Tech Stack:** Python 3, FastAPI, SQLModel, Alembic, numpy, pycolmap, h5py, pytest, ruff.

**Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` (bagian 5 sampai 8 dan 15 butir 1). Rencana 2 sampai 4 menyusul. Lokalisasi multi-peta, endpoint v2, dan rute TIDAK ada di rencana ini.

## Global Constraints

- Kerangka G dan M: metrik, tangan kanan, Z ke atas. Pose anggota 4-DoF: `p_M = Rz(yaw_deg) p_G + (tx, ty, tz)`, yaw positif berlawanan jarum jam dilihat dari +Z, disimpan dalam derajat dan dibungkus ke (-180, 180].
- Pose induk selalu identitas dan tidak bisa diubah lewat API mana pun (409 `origin is locked`).
- Satu area paling banyak di satu MapSet. Area anggota harus satu gedung dengan MapSet.
- Syarat mutu registrasi (spec 8.5): inlier minimal 10 frame (`alignment.MIN_ARCORE_FRAMES`), sebaran inlier minimal 3,0 m, median residu translasi maksimal 0,25 m (`quick_align.MAX_ARCORE_MEDIAN_RESIDUAL_M`), peringatan kemiringan bila median lebih dari 3,0 derajat. Ambang inlier RANSAC 0,3 m dan 3,0 derajat. K awal 60 frame per anggota tujuan.
- Hasil registrasi selalu `proposed`. Tidak ada yang berlaku tanpa panggilan apply oleh admin.
- Semua endpoint tulis: `Content-Type: application/json` wajib (415) dan admin saja (403), pola `buildings_api._admin_json`. Endpoint baca: `uploads.User`.
- Pesan galat API berbahasa Inggris (seperti endpoint lain). Komentar dan docstring berbahasa Indonesia tanpa em dash.
- Repo publik: tidak ada data gedung, foto, log lapangan, alamat internal, atau token di kode, tes, maupun fixture.
- Lulus `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, dan `uv run pytest`.
- Commit lokal per task diizinkan. Tidak push, tidak PR. Tanpa atribusi AI di pesan commit.

## Review Focus

1. Area anggota yang versi terbitnya hilang atau diganti lewat CLI (`manage publish`, `manage align`), di luar API: GET MapSet tetap 200 dan entri bertanda basi dengan alasan, bukan 500. Tes di Task 3.
2. Dua tab editor menyimpan pose anggota yang sama: penyimpanan kedua dijawab 409 dan tidak menimpa. Tes di Task 3.
3. Server mati saat registrasi `running`: setelah start ulang, pekerjaan itu menjadi `failed` dengan kode `interrupted`, dan registrasi baru bisa diantrekan. Tes di Task 7.
4. Folder peta area tujuan atau area baru hilang: pekerjaan `failed` dengan kode `map_unavailable`, thread tetap hidup untuk pekerjaan berikutnya. Tes di Task 7.
5. Yaw sebenarnya dekat batas 180 derajat: RANSAC dan penghalusan tetap memulihkan pose yang benar. Tes di Task 2.

---

### Task 1: Model data dan migrasi

**Files:**
- Modify: `server/db.py` (tambah model setelah `NavBake`)
- Create: `server/migrations/versions/0012_map_set.py`
- Test: `tests/test_mapset_db.py`

**Interfaces:**
- Produces (SQLModel, `table=True`):
  - `MapSet`: `id`, `building_id` (FK building, index), `slug`, `name`, `origin_area_id` (FK area), `created_by`, `created_at`. `UniqueConstraint("building_id", "slug")`. Tabel `map_set`.
  - `MapSetEntry`: `id`, `map_set_id` (FK map_set, `ondelete="CASCADE"`), `area_id` (FK area, `unique=True`), `label` (str), `revision` (int, bawaan 0), `created_at`. Tabel `map_set_entry`.
  - `MapSetPose`: `id`, `entry_id` (FK map_set_entry, CASCADE, index), `tx`, `ty`, `tz`, `yaw_deg` (float), `map_version_id` (FK map_version), `align_hash` (str), `source` (`origin`, `registration`, `manual`, `revert`), `status` (`proposed`, `applied`, `superseded`), `stats` (JSON, bawaan `{}`), `created_by`, `created_at`, `applied_at` (nullable). Indeks unik bersyarat `one_applied_pose_per_entry` pada `entry_id` dengan `status = 'applied'` (pola `Alignment`, PostgreSQL dan SQLite). Tabel `map_set_pose`.
  - `MapSetRegistration`: `id`, `entry_id` (FK, CASCADE, index), `map_version_id` (FK map_version), `status` (`queued`, `running`, `done`, `failed`), `progress` (float 0..1), `error` (kode, nullable), `summary` (JSON, bawaan `{}`), `result_pose_id` (FK map_set_pose, nullable), `created_by`, `created_at`, `started_at`, `finished_at`. Indeks unik bersyarat `one_active_registration_per_entry` pada `entry_id` dengan `status IN ('queued','running')`. Tabel `map_set_registration`.
  - `NavLink`: `id`, `map_set_id` (FK, CASCADE, index), `name`, `kind` (`stairs`, `elevator`), `a_area_id`, `ax`, `ay`, `az`, `b_area_id`, `bx`, `by`, `bz`, `bidirectional` (bool, bawaan True), `cost_factor` (float, bawaan 1.0), `created_by`, `updated_at`. Tabel `nav_link`.
- Ruling yang sudah diambil: spec menyebut `alignment_id` di `map_set_pose`. Diganti `align_hash` (`mesh_jobs.align_hash`), karena alignment bisa berasal dari `align.json` tanpa baris `Alignment`. Spec sudah diselaraskan.

- [ ] **Step 1: Tulis tes yang gagal** di `tests/test_mapset_db.py` dengan SQLite sementara dan `make_building` dari `tests/conftest.py`:
  - `test_second_applied_pose_for_entry_is_rejected`: dua `MapSetPose` `applied` untuk entri yang sama, commit kedua melempar `IntegrityError`.
  - `test_area_cannot_join_two_map_sets`: dua `MapSetEntry` dengan `area_id` sama melempar `IntegrityError`.
  - `test_second_active_registration_is_rejected`: dua registrasi `queued` untuk entri sama melempar `IntegrityError`, sedangkan `queued` + `done` boleh.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_db.py -v`. Expected: FAIL (`ImportError` model belum ada).
- [ ] **Step 3:** Tambah model di `server/db.py` dan migrasi `0012_map_set.py` (`revision = "0012"`, `down_revision = "0011"`), membuat kelima tabel beserta indeks bersyaratnya, `downgrade` menghapus dalam urutan terbalik.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_db.py tests/test_db.py -v`. Expected: PASS. Jalankan juga tes migrasi yang sudah ada bila ada (`grep -l alembic tests/`).
- [ ] **Step 5: Commit** `feat(mapset): model data dan migrasi MapSet`.

---

### Task 2: Matematika pose 4-DoF dan registrasi pasangan

**Files:**
- Create: `server/mapset_math.py`
- Test: `tests/test_mapset_math.py`

**Interfaces:**
- Produces:
  - `@dataclass(frozen=True) class Pose4: tx: float; ty: float; tz: float; yaw_deg: float` dengan `IDENTITY`, `apply(p: np.ndarray) -> np.ndarray` (bentuk (3,) atau (N, 3)), `compose(self, other: Pose4) -> Pose4` (hasil = self setelah other, yaitu `self.apply(other.apply(p))`), `inverse() -> Pose4`. `yaw_deg` dibungkus ke (-180, 180].
  - `heading_deg(rotation_world_from_cam: np.ndarray) -> float | None`: arah pandang kamera COLMAP (+Z kamera) di dunia, `atan2(f_y, f_x)` dalam derajat. `None` bila komponen horizontal kurang dari `align4dof.MIN_HORIZONTAL_FRACTION` (0,3).
  - `@dataclass(frozen=True) class FramePair: name: str; center_b: np.ndarray; heading_b: float; center_a: np.ndarray; heading_a: float; tilt_deg: float`
  - `@dataclass(frozen=True) class Registration: pose: Pose4 | None; inlier_names: list[str]; residuals_m: dict[str, float]; median_residual_m: float | None; spread_m: float; tilt_deg_median: float | None; passed: bool; reasons: list[str]; warnings: list[str]`
  - `register_pairs(pairs: list[FramePair]) -> Registration`, pose yang dihasilkan memetakan G_b ke G_a.
  - Konstanta: `INLIER_TRANSLATION_M = 0.3`, `INLIER_YAW_DEG = 3.0`, `MIN_INLIER_FRAMES = alignment.MIN_ARCORE_FRAMES`, `MIN_SPREAD_M = 3.0`, `MAX_MEDIAN_RESIDUAL_M = quick_align.MAX_ARCORE_MEDIAN_RESIDUAL_M`, `TILT_WARN_DEG = 3.0`.
  - Kode alasan di `reasons`: `no_overlap` (kurang dari 2 pasangan atau tidak ada hipotesis berinlier 2 atau lebih), `too_few_inliers`, `spread_too_small`, `residual_too_large`. Kode peringatan: `tilt`.
- Algoritma (deterministik, tanpa acak):
  1. Setiap pasangan menjadi hipotesis: `yaw = heading_a - heading_b`, `t = center_a - Rz(yaw) center_b`.
  2. Inlier sebuah hipotesis: pasangan dengan `|center_a - T(center_b)| <= 0.3` dan `|wrap(heading_a - heading_b - yaw)| <= 3.0`.
  3. Ambil hipotesis berinlier terbanyak. Bila seri, median residu translasi terkecil.
  4. Haluskan pada inlier: bila sebaran inlier 1,0 m atau lebih, yaw dari Kabsch 2D pada XY terpusat. Bila kurang, rata-rata melingkar selisih heading. Lalu `t = mean(center_a - Rz(yaw) center_b)`. Hitung ulang inlier sekali dengan pose halus.
  5. `spread_m` = jarak terbesar antara dua pusat inlier (di G_a). `tilt_deg_median` = median `tilt_deg` inlier. `passed` bila tidak ada `reasons`.

- [ ] **Step 1: Tulis tes yang gagal** di `tests/test_mapset_math.py`:
  - `test_compose_and_inverse_round_trip`: untuk `Pose4(1.0, -2.0, 0.5, 120.0)`, `p.compose(p.inverse()).apply(x)` sama dengan `x` dalam 1e-9.
  - `test_yaw_is_wrapped`: `Pose4(0, 0, 0, 190.0).yaw_deg == -170.0` dan `Pose4(0, 0, 0, -180.0).yaw_deg == 180.0`.
  - `test_register_recovers_known_pose_with_noise_and_outliers` (bukti penerimaan spec 15): pose benar `Pose4(3.2, -1.5, 4.1, 37.0)`. 40 pasangan, pusat B seragam dalam kotak 8 x 8 x 0,5 m (seed numpy tetap), derau posisi sigma 0,03 m dan heading sigma 0,5 derajat di sisi A, 12 pasangan (30%) diganti pencilan acak. Assert `passed`, galat translasi <= 0,02 m, galat yaw <= 0,2 derajat.
  - `test_register_near_180_degrees` (Review Focus 5): sama seperti di atas dengan yaw benar 179,5 derajat, tanpa pencilan. Galat yaw <= 0,2 derajat.
  - `test_register_reports_too_few_inliers`: 8 pasangan bersih. `passed` False, `"too_few_inliers"` ada di `reasons`, `pose` tetap terisi.
  - `test_register_reports_small_spread`: 20 pasangan bersih dalam kotak 1 x 1 m. `"spread_too_small"` ada di `reasons`.
  - `test_register_warns_tilt`: 20 pasangan bersih, semua `tilt_deg = 4.0`. `passed` True, `warnings == ["tilt"]`.
  - `test_register_no_overlap`: 0 atau 1 pasangan. `pose is None`, `reasons == ["no_overlap"]`.
  - `test_heading_none_when_looking_straight_down`.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_math.py -v`. Expected: FAIL (`ModuleNotFoundError`).
- [ ] **Step 3:** Implementasikan `server/mapset_math.py` sesuai Interfaces.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_math.py -v`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mapset): pose 4-DoF dan registrasi pasangan frame`.

---

### Task 3: Layanan MapSet dan API admin (MapSet, anggota, pose)

**Files:**
- Create: `server/mapset.py`, `server/mapset_api.py`
- Modify: `server/app.py` (`app.include_router(mapset_api.router)`)
- Test: `tests/test_mapset_api.py`

**Interfaces:**
- Consumes: model Task 1, `Pose4` Task 2, `db.active_version`, `alignment.version_alignment`, `mesh_jobs.align_hash`, `navgraph.maps_root`.
- Produces di `server/mapset.py`:
  - `member_entry(s: Session, area_id: str) -> MapSetEntry | None`
  - `applied_pose(s: Session, entry_id: int) -> MapSetPose | None`
  - `freshness(s: Session, entry: MapSetEntry) -> str` mengembalikan salah satu `ok`, `no_published_version`, `no_alignment`, `version_changed`, `alignment_changed`, `no_pose`. Membandingkan `map_version_id` dan `align_hash` pose `applied` dengan versi terbit dan alignment-nya sekarang.
  - `current_version_and_hash(s: Session, area_id: str) -> tuple[MapVersion, str] | None`
  - `install_pose(s: Session, entry: MapSetEntry, pose: Pose4, *, source: str, map_version_id: int, align_hash: str, stats: dict, user: str, base_revision: int) -> MapSetPose`: tanpa commit. Tolak induk (`ValueError("origin")`) kecuali `source == "origin"`. Tolak revisi basi (`ValueError("revision")`). Yang `applied` lama menjadi `superseded` (flush dulu), yang baru `applied`, `entry.revision += 1`.
- Produces di `server/mapset_api.py` (`router = APIRouter()`):

| Metode dan jalur | Isi | Jawaban dan galat |
|---|---|---|
| `GET /api/buildings/{building_id}/map-sets` | | daftar `{id, slug, name, origin_area_id, entry_count}` |
| `POST /api/buildings/{building_id}/map-sets` | `{slug, name, origin_area_id, origin_label}` | 201 detail. 404 gedung atau area tidak ada. 409 area beda gedung, sudah anggota, atau belum punya versi terbit beralignment. Membuat MapSet, entri induk, dan pose identitas `applied` sumber `origin` dalam satu transaksi |
| `GET /api/map-sets/{id}` | | detail (di bawah) |
| `DELETE /api/map-sets/{id}` | | 204, menghapus entri, pose, registrasi, penghubung |
| `POST /api/map-sets/{id}/entries` | `{area_id, label}` | 201 entri. Syarat sama seperti induk. Antrekan registrasi bila Task 7 sudah ada (sebelum itu cukup membuat entri tanpa pose) |
| `PATCH /api/map-set-entries/{id}` | `{label}` | 200 entri |
| `DELETE /api/map-set-entries/{id}` | | 204. 409 bila induk |
| `PUT /api/map-set-entries/{id}/pose` | `{tx, ty, tz, yaw_deg, revision}` | 200 entri. 409 `origin is locked`, 409 `stale revision`, 409 `area has no published aligned version`. Sumber `manual`, versi dan hash diambil dari versi terbit sekarang |
| `GET /api/map-set-entries/{id}/poses` | | riwayat urut terbaru dulu |
| `POST /api/map-set-poses/{id}/apply` | `{revision}` | hanya pose `proposed` terbaru entri itu. Penerapan yang butuh ganti versi dikerjakan di Task 7. Di task ini, pose dengan `map_version_id` berbeda dari versi terbit dijawab 409 `version switch not available` |
| `POST /api/map-set-poses/{id}/revert` | `{revision}` | hanya pose `superseded` dengan versi dan hash yang masih sama dengan sekarang. Membuat baris baru sumber `revert`. 409 bila tidak cocok |

  Detail MapSet: `{id, slug, name, building_id, origin_area_id, entries: [{id, area_id, label, is_origin, revision, published_version: {id, version} | null, freshness, applied: pose | null, proposed: pose | null, registration: {id, status, progress, error} | null}]}`. Pose: `{id, tx, ty, tz, yaw_deg, source, status, map_version_id, stats, created_by, created_at}`.

- [ ] **Step 1: Tulis tes yang gagal** di `tests/test_mapset_api.py`. Fixture meniru `tests/test_buildings_api.py` (SQLite, `EUTOPOS_DEV_NO_AUTH`, admin) dan menyiapkan dua area satu gedung, masing-masing dengan versi `published` dan baris `Alignment` `applied`, plus satu area di gedung lain.
  - `test_create_map_set_makes_locked_identity_origin`: entri induk `is_origin`, pose `applied` identitas, `freshness == "ok"`.
  - `test_origin_pose_cannot_be_changed`: PUT pose induk dijawab 409 berisi `origin is locked`.
  - `test_area_from_other_building_is_rejected` dan `test_area_already_member_is_rejected`: 409.
  - `test_manual_pose_saves_and_bumps_revision`: PUT dengan `revision` 0 lalu GET: `applied` sama dengan isian, revisi 1, riwayat dua baris bila sebelumnya ada pose.
  - `test_stale_revision_is_rejected` (Review Focus 2): dua PUT dengan `revision` 0 berurutan, yang kedua 409 dan `applied` tetap milik yang pertama.
  - `test_freshness_reports_version_changed_after_cli_publish` (Review Focus 1): terbitkan versi baru area anggota langsung lewat `db.publish` (meniru CLI), GET dijawab 200 dengan `freshness == "version_changed"`. Lalu hapus versi itu: GET tetap 200 dengan `no_published_version`.
  - `test_revert_restores_previous_pose`.
  - `test_delete_map_set_removes_everything`: setelah DELETE, tidak ada baris entri, pose, registrasi, atau penghubung MapSet itu. Endpoint menghapus secara eksplisit, tidak bergantung pada kaskade SQLite.
  - `test_write_requires_json_and_admin`: tanpa JSON 415, bukan admin 403.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_api.py -v`. Expected: FAIL (404 rute atau `ImportError`).
- [ ] **Step 3:** Implementasikan `server/mapset.py`, `server/mapset_api.py`, daftarkan router di `server/app.py`.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_api.py tests/test_server.py -v`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mapset): API admin MapSet, anggota, dan pose`.

---

### Task 4: API penghubung (NavLink)

**Files:**
- Modify: `server/mapset_api.py`
- Test: `tests/test_mapset_links.py`

**Interfaces:**
- Consumes: `NavLink` (Task 1), fixture dan helper Task 3.
- Produces:
  - `GET /api/map-sets/{id}/links` mengembalikan daftar `{id, name, kind, a: {area_id, x, y, z}, b: {area_id, x, y, z}, bidirectional, cost_factor}`. Koordinat ujung di G areanya sendiri. Ujung di kerangka M dihitung rencana 3, bukan di sini.
  - `POST /api/map-sets/{id}/links` dengan isi berbentuk sama tanpa `id`, dijawab 201.
  - `PATCH /api/map-set-links/{id}` untuk bidang mana pun, dan `DELETE` dijawab 204.
  - Validasi: kedua `area_id` anggota MapSet itu (409), berbeda satu sama lain (422), `kind` salah satu `stairs`/`elevator` (422), `cost_factor` > 0 (422), koordinat bilangan hingga (422), `name` 1 sampai 100 karakter.

- [ ] **Step 1: Tulis tes yang gagal:** `test_link_round_trip`, `test_link_endpoints_must_be_members`, `test_link_endpoints_must_differ`, `test_link_rejects_nonpositive_cost`, `test_removing_entry_removes_its_links` (menghapus entri juga menghapus penghubung yang salah satu ujungnya di area itu, kerjakan di endpoint DELETE entri Task 3).
- [ ] **Step 2:** `uv run pytest tests/test_mapset_links.py -v`. Expected: FAIL.
- [ ] **Step 3:** Implementasikan.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_links.py tests/test_mapset_api.py -v`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mapset): API penghubung antarlantai`.

---

### Task 5: Aturan versi dan kalibrasi untuk anggota (spec bagian 6)

**Files:**
- Modify: `server/db.py` (`publish`), `server/maps_api.py` (`publish_version`), `server/active_map.py` (`publish_ready`), `server/calibration_api.py` (`apply`, `revert`)
- Test: `tests/test_mapset_guards.py`

**Interfaces:**
- Consumes: `mapset.member_entry` (Task 3).
- Produces:
  - `db.publish(session, version_id, by=None, *, commit: bool = True) -> MapVersion`. Dengan `commit=False` hanya `flush`, dipakai Task 7.
  - `POST /api/versions/{id}/publish` untuk area anggota dijawab 409 `this area belongs to map set <slug>; switch versions from the map set editor`.
  - `publish_ready` melewati area anggota seluruhnya (tidak menerbitkan, tidak mengubah status versi lama).
  - `apply` dan `revert` kalibrasi: bila versi yang dituju berstatus `published` dan areanya anggota, 409 `this area belongs to map set <slug>; calibrate before adding it, or remove it from the map set`. Versi kandidat tetap boleh dikalibrasi.

- [ ] **Step 1: Tulis tes yang gagal:**
  - `test_publish_endpoint_refuses_member_area`
  - `test_publish_ready_skips_member_area`: area anggota punya versi `ready`, setelah `publish_ready` statusnya tetap `ready` dan versi terbit tidak berubah. Area bukan anggota tetap diterbitkan seperti sebelumnya.
  - `test_calibration_apply_refuses_published_member_version`, `test_alignment_revert_refuses_published_member_version`
  - `test_calibration_apply_allowed_for_candidate_version_of_member`
  - `test_publish_without_commit_can_be_rolled_back`
- [ ] **Step 2:** `uv run pytest tests/test_mapset_guards.py -v`. Expected: FAIL.
- [ ] **Step 3:** Implementasikan keempat perubahan. Pesan memakai `slug` MapSet.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_guards.py tests/test_maps_api.py tests/test_active_map.py tests/test_calibration_api.py -v`. Expected: PASS, tidak ada regresi.
- [ ] **Step 5: Commit** `feat(mapset): tegakkan aturan terbit dan kalibrasi untuk area anggota`.

---

### Task 6: Frame peta tersimpan dan lokalisasi dari fitur tersimpan

**Files:**
- Create: `server/map_frames.py`
- Modify: `server/localizer.py` (metode publik baru)
- Test: `tests/test_map_frames.py`

**Interfaces:**
- Produces:
  - `@dataclass(frozen=True) class MapFrame: name: str; center_g: np.ndarray; rotation_g: np.ndarray (3x3, world_from_cam di G); heading_deg: float | None; global_desc: np.ndarray; keypoints: np.ndarray; descriptors: np.ndarray; image_size: np.ndarray; camera: pycolmap.Camera`
  - `read_map_frames(map_dir: Path, align: dict, *, max_kp: int, resize: int, global_resize: int) -> list[MapFrame]`: membaca jalur yang sama dengan `Localizer` (`kp{max_kp}-r{resize}/sfm`, `kp{max_kp}-r{resize}/features.h5`, `global-r{global_resize}.h5`) tanpa memuat jaringan saraf. Pose di G lewat `sim3.from_align(align["meter_from_model"])`, sama seperti `Localizer.to_building`. Folder tidak lengkap melempar `FileNotFoundError` (pakai `missing_files`).
  - `frame_params_from_env() -> dict` mengembalikan `max_kp`, `resize`, `global_resize` dari variabel lingkungan dan bawaan yang sama dengan `active_map.load_localizer`.
  - `Localizer.localize_features(self, frame: MapFrame) -> Result`: memanggil `_localize_from_features` dengan `desc`, `kp`, `q_desc`, `size` berbentuk dan bertipe persis sama dengan yang dikirim `localize()` (float16 lewat `half`), tanpa prior.
  - `Localizer.global_scores(self, global_desc: np.ndarray) -> np.ndarray`: skor maksimum kemiripan global terhadap basis data peta ini (`max(self.db_global @ desc)`), dipakai Task 7 untuk memilih K frame.

- [ ] **Step 1: Tulis tes yang gagal:**
  - `test_read_map_frames_places_frames_in_building_frame`: buat peta mini sintetis di `tmp_path` (Reconstruction pycolmap dengan 3 gambar berpose diketahui, `features.h5` dan `global-r512.h5` kecil dengan h5py), align dengan skala 2 dan yaw 90 derajat. Pusat dan heading di G sesuai perhitungan tangan.
  - `test_read_map_frames_missing_files_raises`.
  - `test_localize_features_passes_same_shapes_as_localize`: monkeypatch `_localize_from_features` untuk menangkap argumen. Panggil `localize()` dengan jaringan palsu (pola `fake_mega`, `fake_aliked` di `tests/test_multi_localize_r5.py`) dan `localize_features()` dengan frame berbentuk sama. Bentuk dan dtype keempat argumen identik.
  - `test_localize_features_self_localizes_on_real_map` dengan `needs_map` (pola `tests/test_server.py`, dilewati bila `EUTOPOS_MAP_DIR` kosong): frame dari peta itu sendiri terlokalisasi `ok` dengan pusat berselisih paling besar 0,05 m dari `center_g`.
- [ ] **Step 2:** `uv run pytest tests/test_map_frames.py -v`. Expected: FAIL.
- [ ] **Step 3:** Implementasikan.
- [ ] **Step 4:** `uv run pytest tests/test_map_frames.py tests/test_multi_localize_r5.py -v`. Expected: PASS. Bila ada peta lokal, jalankan juga tes `needs_map` dengan `EUTOPOS_MAP_DIR` diisi dan catat hasilnya di laporan.
- [ ] **Step 5: Commit** `feat(mapset): baca frame peta tersimpan dan lokalisasi dari fitur`.

---

### Task 7: Pekerjaan registrasi, antrean, dan ganti versi

**Files:**
- Create: `server/mapset_registration.py`
- Modify: `server/mapset_api.py`, `server/app.py` (lifespan), `server/mapset.py`
- Test: `tests/test_mapset_registration.py`

**Interfaces:**
- Consumes: `register_pairs`, `FramePair`, `Pose4` (Task 2), `read_map_frames`, `frame_params_from_env`, `Localizer.localize_features`, `Localizer.global_scores` (Task 6), `install_pose`, `freshness`, `current_version_and_hash` (Task 3), `db.publish(..., commit=False)` (Task 5), `gpu_lock`, `alignment.version_alignment`, `alignment.DbAlign`, `active_map.load_localizer`, `active_map.serving_area`.
- Produces:
  - `queue_registration(s: Session, entry: MapSetEntry, map_version_id: int, user: str) -> MapSetRegistration`: 409 (`ValueError("active")`) bila sudah ada yang aktif.
  - `run_registration(engine, registration_id: int, *, loader=active_map.load_localizer, k: int = 60) -> None`
  - `recover_interrupted(engine) -> int`: semua `running` menjadi `failed`, `error="interrupted"`. Dipanggil sekali saat start.
  - `registration_loop(engine, stop: threading.Event, interval: float = 5.0, *, run=run_registration) -> None`: ambil `queued` tertua satu per satu. Galat apa pun dalam satu pekerjaan menjadi `failed` dengan `error="error"` dan pesan di `summary["message"]`. Loop tidak pernah berhenti karena satu pekerjaan.
  - API:
    - `POST /api/map-set-entries/{id}/register` dengan `{map_version_id?: int}`, dijawab 202 registrasi. Tanpa `map_version_id` memakai versi terbit. Dengan `map_version_id` (Ganti versi): versi harus milik area itu, berstatus dapat diuji (`candidate_map.TESTABLE`), dan punya alignment. 409 untuk induk (induk tidak diregistrasi), 409 bila sudah ada yang aktif.
    - `GET /api/map-set-entries/{id}/registration` mengembalikan registrasi terbaru.
    - `POST /api/map-sets/{id}/entries` (Task 3) sekarang langsung mengantrekan registrasi versi terbit.
    - `POST /api/map-set-poses/{id}/apply` sekarang mendukung ganti versi: bila `pose.map_version_id` bukan versi terbit, dalam satu transaksi `db.publish(..., commit=False)` lalu `install_pose`. Bila area itu `active_map.serving_area()`, dijawab 409 `this area is being served; switch its version in map set mode` (Ruling: penerbitan area yang dilayani butuh muat ulang localizer, ditangani rencana 3).
  - Lifespan `server/app.py`: bila `DATABASE_URL` ada, panggil `recover_interrupted` lalu jalankan `registration_loop` di thread daemon dengan `stop` yang sama seperti `publish_loop`.
- Alur `run_registration`:
  1. Tandai `running`, `started_at`. Muat alignment versi B (`version_alignment`). Bila tidak ada, `failed`, `error="no_alignment"`.
  2. `read_map_frames` untuk B. `FileNotFoundError` menjadi `failed`, `error="map_unavailable"`.
  3. Anggota tujuan: semua anggota lain dengan `freshness == "ok"` dan pose `applied`.
  4. Di bawah `gpu_lock(engine)`, untuk tiap tujuan A: muat `loader(Path(version_a.path), align_source=DbAlign(engine, version_a.id).get)`. Pilih K frame B dengan `global_scores` tertinggi yang punya `heading_deg`. Lokalisasi masing-masing dengan `localize_features`. Hasil yang `ok` dan tidak `ambiguous` diubah ke G_a dengan `to_building`, lalu menjadi `FramePair`. `tilt_deg` = sudut antara sumbu Z G_a dan sumbu Z G_b yang dibawa rotasi relatif `R_a R_b^T`. Perbarui `progress` per frame. Lepas localizer A sebelum tujuan berikutnya.
  5. `register_pairs` per tujuan. Pilih tujuan dengan inlier terbanyak di antara yang `passed`. Bila tidak ada yang lolos, pilih yang inliernya terbanyak untuk laporan.
  6. `summary` = `{target_area_id, pairs, inliers, median_residual_m, spread_m, tilt_deg_median, reasons, warnings, frames: [{name, position_m (di M), residual_m, inlier}] (maksimal 200), per_target: [...]}`.
  7. Lolos: buat `MapSetPose` `proposed` sumber `registration`, pose = `T_M<-G_a.compose(T_A<-B)`, dengan `map_version_id` dan `align_hash` milik B, lalu registrasi `done` dengan `result_pose_id`. Tidak lolos: `failed`, `error` = alasan pertama (`no_overlap` bila tidak ada tujuan atau tidak ada pasangan).

- [ ] **Step 1: Tulis tes yang gagal** dengan localizer palsu yang dikendalikan tes (tanpa GPU dan tanpa peta asli). Localizer palsu mengembalikan pose A dari pose B memakai `Pose4` yang diketahui, dan `read_map_frames` dipalsukan lewat monkeypatch:
  - `test_registration_proposes_composed_pose`: induk dan anggota kedua, pose benar `Pose4(0.4, 7.9, 3.6, -12.0)`, 30 frame. Hasil `done`, pose `proposed` dalam 0,02 m dan 0,2 derajat, `applied` tidak berubah.
  - `test_registration_composes_through_non_origin_member`: anggota ketiga hanya tumpang tindih dengan anggota kedua yang sudah punya pose bukan identitas. Pose hasil = `T_M<-G_2.compose(T_2<-3)`.
  - `test_registration_without_overlap_fails_with_reason`: localizer palsu selalu gagal. `failed`, `error == "no_overlap"`, tidak ada pose baru.
  - `test_missing_map_folder_fails_and_loop_continues` (Review Focus 4): pekerjaan pertama `map_unavailable`, pekerjaan kedua dalam antrean tetap selesai.
  - `test_interrupted_running_job_is_recovered_on_start` (Review Focus 3): baris `running` menjadi `failed` `interrupted`, lalu `POST register` dijawab 202.
  - `test_register_rejects_origin_and_duplicate_active`.
  - `test_apply_with_version_switch_publishes_and_installs_atomically`: pose `proposed` untuk versi kandidat, apply. Versi itu `published`, versi lama `retired`, pose `applied`, `freshness == "ok"`. Bila `install_pose` dipaksa gagal (monkeypatch), versi terbit tidak berubah.
  - `test_apply_with_version_switch_refused_for_serving_area`.
  - `test_adding_entry_queues_registration`.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_registration.py -v`. Expected: FAIL.
- [ ] **Step 3:** Implementasikan sesuai Interfaces dan alur.
- [ ] **Step 4:** `uv run pytest -q`. Expected: seluruh suite PASS. Lalu `uv run --locked ruff check .` dan `uv run --locked ruff format --check .` bersih.
- [ ] **Step 5: Commit** `feat(mapset): registrasi otomatis dari tumpang tindih dan ganti versi`.

---

## Bukti untuk laporan eksekutor

- Keluaran `uv run pytest -q` lengkap (jumlah lulus dan dilewati), ruff bersih.
- Tes `needs_map` Task 6: dijalankan dengan peta lokal atau dinyatakan dilewati, beserta alasannya.
- Daftar Ruling yang diambil selama eksekusi beserta biayanya bila salah.
- Tidak ada perubahan di luar berkas yang disebut tiap task, kecuali yang dijelaskan sebagai Ruling.
