# MapSet rencana 3A: layanan lokalisasi multi-peta (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Satu server melokalisasi foto terhadap semua anggota MapSet lewat `/v2/localize` dan `/v2/localize-multi`, dan menjawab pose di kerangka MapSet (M) tanpa pernah menerima jawaban peta yang salah hanya karena peta itu dicoba lebih dulu.

**Architecture:** `server/localizer.py` dipecah menjadi ekstraksi fitur (sekali per foto) dan pencocokan (per anggota), dengan model GPU yang bisa dipakai bersama (`ModelPool`). Aturan memilih anggota adalah fungsi murni di `server/mapset_select.py`. Pemuatan, pembekuan pose, dan penyegaran anggota ada di `server/mapset_serving.py`. Rute HTTP v2 ada di `server/mapset_localize.py`. Jalur v1 tetap dilayani `EUTOPOS_AREA` dan tidak berubah.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, PyTorch, hloc (MegaLoc, ALIKED, LightGlue), pycolmap, pytest, ruff.

**Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` bagian 5, 6, 10, 15 (butir 3A), 18 (baris 6), dan 19. `/v2/nav`, grid gabungan, occluder gabungan (3B), klien `/nav/` (4), dan editor satu pintu (5) TIDAK ada di rencana ini.

## Global Constraints

- Kerangka G dan M: metrik, tangan kanan, Z ke atas. `p_M = Pose4.apply(p_G)` (`server/mapset_math.py`).
- Tanpa `EUTOPOS_MAPSET`, perilaku layanan sama persis seperti sekarang. `/v2/*` menjawab 404 `map set mode is off`.
- Dengan `EUTOPOS_MAPSET`, endpoint v1 tetap melayani `EUTOPOS_AREA`. Kegagalan apa pun di jalur MapSet tidak boleh menjatuhkan v1.
- `CONTRACT_VERSION` tetap 1. Jawaban v2 memakai `MAPSET_CONTRACT_VERSION = 2`. Fixture v1 di `tests/fixtures/` tidak berubah satu byte pun.
- Nilai yang dipatok spec: paling banyak 8 anggota dimuat (`MAX_MEMBERS`), 4 anggota dicocokkan per permintaan (`MAX_CANDIDATES`), jarak berselisih 1,0 m (`DISAGREE_M`), syarat unggul 2 kali (`MARGIN`). Gerbang inlier tetap `EUTOPOS_MIN_INLIERS` (bawaan 50).
- Anggota dilayani hanya bila `freshness` bernilai `ok` atau `reference_changed`.
- Semua inferensi model bersama berjalan di bawah `app.state.lock`.
- Tanpa dependensi baru, tanpa migrasi database.
- Pesan galat API berbahasa Inggris. Komentar dan docstring berbahasa Indonesia tanpa em dash.
- Repo publik: tidak ada data gedung, foto, log lapangan, alamat internal, atau token.
- Lulus `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, dan `uv run pytest`.
- Commit lokal per task. Tidak push, tidak PR. Tanpa atribusi AI di pesan commit.

## Review Focus

1. Folder peta satu anggota hilang atau pemuatannya gagal (GPU penuh): anggota lain tetap dilayani, dan alasannya terbaca di `/health`. Tes di Task 3.
2. Admin menerapkan pose atau kalibrasi baru saat permintaan berjalan: jawaban memakai pasangan penyelarasan dan pose yang sama-sama lama atau sama-sama baru, tidak pernah campuran. Tes di Task 3.
3. Slug MapSet salah ketik, dihapus, atau ada di dua gedung: server tetap menyala, v1 tetap menjawab, `/v2/*` 503 dengan alasan. Tes di Task 3 dan Task 4.
4. Peta lama dengan ambang deteksi ALIKED berbeda masuk satu MapSet dengan peta baru: tiap anggota menerima fitur yang diekstrak dengan ambangnya sendiri. Tes di Task 4.
5. Klien mengirim `hint_area_id` anggota yang sudah dikeluarkan: petunjuk diabaikan dan permintaan tetap dijawab, bukan 4xx. Tes di Task 2 dan Task 4.

---

### Task 1: Model bersama dan pemisahan ekstraksi dari pencocokan

**Files:**
- Modify: `server/localizer.py` (kelas `Localizer`)
- Modify: `server/active_map.py` (`load_localizer`, `reload_in_background`)
- Test: `tests/test_localizer_shared.py` (baru)

**Interfaces:**
- Produces (di `server/localizer.py`):
  - `class ModelPool: def __init__(self, device: str, *, max_kp: int)`. Atribut `megaloc` dan `lightglue`, dan `aliked(detection_threshold: float)` yang memuat sekali per nilai ambang lalu menyimpannya.
  - `Localizer.__init__(..., models: ModelPool | None = None)`. `None` berarti membuat `ModelPool` sendiri (perilaku sekarang). Atribut `megaloc`, `aliked`, `lightglue` tetap ada.
  - `@dataclass(frozen=True) class QueryFeatures: global_desc: np.ndarray; keypoints: np.ndarray; descriptors: np.ndarray; size: np.ndarray; t: dict[str, float]`
  - `Localizer.feature_key: tuple[int, int, int, float]` = (`max_kp`, `resize`, `global_resize`, `detection_threshold`).
  - `Localizer.extract(images: list[np.ndarray]) -> list[QueryFeatures]`, dengan `t` berisi `prep`, `global`, `local`.
  - `Localizer.localize_query(q: QueryFeatures, camera, *, prior_xy=None, prior_radius_m=None) -> Result`
  - `Localizer.with_align(align: dict) -> Localizer`: salinan dangkal (`copy.copy`) yang `align`-nya dibekukan ke `align`. Model, data peta, dan rekonstruksi dipakai bersama.
- Produces (di `server/active_map.py`): `load_localizer(map_dir, align_source=None, models: ModelPool | None = None)`. `reload_in_background` meneruskan `models=state.models` hanya bila atribut itu ada dan bukan `None`, supaya loader palsu di tes lama tetap jalan.
- `localize_batch` menjadi `extract` lalu `localize_query` per foto. Tanda tangan dan hasilnya tidak berubah.

- [ ] **Step 1: Tulis tes yang gagal.** Pakai pola pemuat model palsu di `tests/test_detection_threshold.py` (`fake_localizer`).
  - `test_two_localizers_share_models`: dua `Localizer` dengan satu `ModelPool` dan ambang sama: `a.megaloc is b.megaloc`, `a.lightglue is b.lightglue`, `a.aliked is b.aliked`.
  - `test_different_thresholds_get_their_own_aliked`: ambang 0,01 dan 0,2: `a.aliked is not b.aliked`, `a.megaloc is b.megaloc`, `a.feature_key != b.feature_key`.
  - `test_without_pool_each_localizer_loads_its_own_models`: dua `Localizer` tanpa `models`: `a.megaloc is not b.megaloc`.
  - `test_batch_equals_extract_then_query`: untuk 2 gambar sintetis, `localize_batch` dan `[localize_query(q, cam) for q in extract(images)]` memanggil `_localize_from_features` dengan array yang identik (`np.array_equal`).
  - `test_with_align_freezes_alignment_and_shares_map`: `b = a.with_align(X)`; lalu sumber penyelarasan `a` diganti ke `Y`. `b.align == X`, `a.align == Y`, `b.db is a.db`.
- [ ] **Step 2:** `uv run pytest tests/test_localizer_shared.py -v`. Expected: FAIL (`ImportError: ModelPool`).
- [ ] **Step 3:** Implementasikan antarmuka di atas. `trust_megaloc_hub_repo()` dipanggil dari `ModelPool`. Pemeriksaan `missing_files` tetap berjalan sebelum model dimuat.
- [ ] **Step 4:** `uv run pytest tests/test_localizer_shared.py tests/test_detection_threshold.py tests/test_multi_localize_r5.py tests/test_prior_and_deep_search_r8.py tests/test_active_map.py tests/test_map_frames.py -v`. Expected: PASS tanpa mengubah tes lama.
- [ ] **Step 5: Commit** `refactor(localizer): model bersama dan ekstraksi fitur terpisah dari pencocokan`.

---

### Task 2: Aturan memilih anggota

**Files:**
- Create: `server/mapset_select.py`
- Test: `tests/test_mapset_select.py`

**Interfaces:**
- Produces (modul murni, tanpa database, torch, atau FastAPI):
  - `MAX_CANDIDATES = 4`, `DISAGREE_M = 1.0`, `MARGIN = 2.0`
  - `shortlist(scores: Sequence[tuple[str, float]], hint: str | None, limit: int = MAX_CANDIDATES) -> list[str]`: `area_id` menurut skor menurun. Petunjuk yang dikenal tetapi di luar `limit` menggantikan kandidat terakhir. Petunjuk yang tidak dikenal diabaikan.
  - `@dataclass(frozen=True) class Answer: area_id: str; ok: bool; inliers: int; position_m: tuple[float, float, float] | None` (posisi di M).
  - `@dataclass(frozen=True) class Choice: index: int; reason: Literal["low_inliers", "ambiguous_member"] | None`. `index` selalu menunjuk jawaban terbaik supaya angka inliernya bisa dilaporkan. `reason is None` berarti diterima.
  - `choose(answers: Sequence[Answer]) -> Choice`. Daftar kosong melempar `ValueError`.
- Aturan `choose`: pemenang = inlier terbanyak di antara `ok` dengan posisi; seri dimenangkan urutan pertama. Pesaing = jawaban `ok` lain yang jarak 3D-nya ke pemenang lebih dari `DISAGREE_M`. Bila inlier pemenang kurang dari `MARGIN` kali inlier pesaing mana pun, alasannya `ambiguous_member`. Tanpa jawaban `ok`, indeks = inlier terbanyak dan alasannya `low_inliers`.

- [ ] **Step 1: Tulis tes yang gagal** dengan nilai batas persis (posisi pemenang di titik asal):
  - `test_most_inliers_wins_even_when_listed_last`: `[(a, 92, 5 m), (b, 400, 0 m)]` memilih `b`, `reason is None`.
  - `test_disagreeing_rival_needs_double_inliers`: pesaing 50 inlier berjarak 5 m: pemenang 100 diterima, pemenang 99 `ambiguous_member`.
  - `test_agreeing_rival_never_blocks`: 60 lawan 55 berjarak 1,0 m diterima; berjarak 1,01 m `ambiguous_member`.
  - `test_height_difference_counts_as_disagreement`: x dan y sama, z berbeda 4 m, 100 lawan 80: `ambiguous_member`.
  - `test_failed_rival_is_ignored`: pesaing `ok=False` berinlier 49 tidak menahan pemenang 60.
  - `test_all_failed_reports_best`: inlier 12 dan 30, keduanya gagal: indeks milik 30, `low_inliers`.
  - `test_shortlist_keeps_hint_and_ignores_unknown_hint`: 5 anggota berskor 0,9 sampai 0,5: petunjuk anggota kelima menghasilkan 4 id dengan anggota kelima di posisi terakhir; petunjuk `"gone"` menghasilkan 4 skor tertinggi.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_select.py -v`. Expected: FAIL (modul belum ada).
- [ ] **Step 3:** Implementasikan `server/mapset_select.py`.
- [ ] **Step 4:** Jalankan ulang Step 2. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mapset): aturan memilih anggota dari semua kandidat`.

---

### Task 3: Memuat, membekukan, dan menyegarkan anggota yang dilayani

**Files:**
- Create: `server/mapset_serving.py`
- Test: `tests/test_mapset_serving.py`

**Interfaces:**
- Consumes: `mapset.freshness`, `mapset.applied_pose`, `alignment.version_alignment`, `mesh_jobs.align_hash`, `navgraph.maps_root`, `Pose4`, `Localizer.with_align`, `ModelPool`, `active_map.load_localizer`.
- Produces:
  - `MAX_MEMBERS = 8`, `REFRESH_S = 10.0`, `RETRY_FAILED_S = 300.0`
  - `serving_map_set() -> str | None`: isi `EUTOPOS_MAPSET` yang sudah dipangkas, kosong menjadi `None`.
  - `@dataclass(frozen=True) class MemberPlan: entry_id: int; area_id: str; label: str; version_id: int; map_version: int; path: Path; align: dict; align_hash: str; pose_id: int; pose: Pose4`
  - `@dataclass(frozen=True) class Skipped: area_id: str; label: str; reason: str`
  - `@dataclass(frozen=True) class SetPlan: slug: str; name: str; origin_area_id: str; members: tuple[MemberPlan, ...]; skipped: tuple[Skipped, ...]`
  - `class MapSetUnavailable(Exception)`
  - `plan_set(s: Session, slug: str) -> SetPlan`: hanya membaca database dan memeriksa keberadaan folder. Induk lebih dulu, lalu menurut `entry.id`. Alasan lewati: nilai `freshness` apa adanya, `map_unavailable` (folder tidak ada), atau `member_limit` (di luar `MAX_MEMBERS`). Melempar `MapSetUnavailable("map set not found")` atau `MapSetUnavailable("map set slug is not unique")`.
  - `@dataclass(frozen=True) class Member: plan: MemberPlan; localizer: Localizer` dengan `to_set(cam_from_world) -> tuple[list[float], list[float]]` (posisi dan kuaternion xyzw di M, dibulatkan 6 desimal).
  - `@dataclass(frozen=True) class ServedSet: plan: SetPlan; members: tuple[Member, ...]; skipped: tuple[Skipped, ...]; revision: str`. `revision` = 12 heksadesimal pertama sha256 dari slug dan (`area_id`, `version_id`, `pose_id`, `align_hash`) tiap anggota yang dimuat.
  - `refresh(state, engine, slug: str, *, loader=active_map.load_localizer, clock=time.monotonic) -> bool`: `True` bila `state.map_set` ditukar.
  - `refresh_loop(state, engine, slug: str, stop: threading.Event, interval: float = REFRESH_S) -> None`: putaran pertama langsung, galat apa pun dicatat dan thread tetap hidup.
- Atribut `app.state`: `map_set: ServedSet | None`, `map_set_error: str | None`, `models: ModelPool | None`.
- Keputusan:
  - Penyelarasan dibaca di sesi database yang sama dengan pose, lalu dibekukan dengan `with_align`. Anggota tidak memakai `DbAlign`.
  - Localizer dipakai ulang berdasarkan `version_id` dari `ServedSet` sebelumnya, jadi perubahan pose tidak memuat ulang peta.
  - Pemuatan terjadi di luar `state.lock`. Hanya penukaran `state.map_set` yang memegang kunci.
  - Anggota yang gagal dimuat dilewati dengan alasan `load_failed`. Dicoba lagi saat rencana berubah atau setelah `RETRY_FAILED_S`.
  - `MapSetUnavailable` mengosongkan `state.map_set` dan mengisi `state.map_set_error`.

- [ ] **Step 1: Tulis tes yang gagal** dengan fixture `client` dari `tests/test_mapset_api.py`, folder versi nyata di `tmp_path`, dan loader palsu yang mencatat panggilan:
  - `test_set_serves_healthy_members_in_order`: induk dan satu anggota berpose: dua anggota, induk pertama, `skipped` kosong.
  - `test_stale_member_is_skipped_with_its_freshness`: hash penyelarasan anggota diubah: `skipped` memuat `alignment_changed`, induk tetap dilayani. Anggota `reference_changed` tetap dilayani.
  - `test_missing_folder_skips_only_that_member_and_recovers`: folder anggota dihapus lalu `refresh`: alasan `map_unavailable`. Folder dibuat lagi lalu `refresh`: anggota kembali.
  - `test_load_failure_keeps_others_and_retries_later`: loader anggota melempar `RuntimeError("out of memory")`: induk dilayani, alasan `load_failed`. `refresh` segera tidak memanggil loader lagi; setelah jam palsu maju 301 detik, loader dipanggil lagi.
  - `test_pose_change_swaps_without_reloading_map`: pose baru disimpan lalu `refresh`: mengembalikan `True`, loader tidak dipanggil lagi, `revision` berubah, dan `ServedSet` lama masih memuat pose lama.
  - `test_alignment_and_pose_never_mix`: setelah `refresh`, penyelarasan di database diganti tanpa `refresh`: `member.localizer.align` tetap nilai beku.
  - `test_unchanged_plan_does_not_swap`: `refresh` kedua mengembalikan `False` dan objek `state.map_set` sama.
  - `test_unknown_and_duplicate_slug`: slug tidak ada dan slug yang sama di dua gedung: `state.map_set is None` dengan pesan masing-masing.
  - `test_member_to_set_applies_pose`: pose `Pose4(2, 1, 3, 90)` dan kamera di G `(1, 0, 0)` dengan rotasi identitas: posisi `[2, 2, 3]`, rotasi yaw 90 derajat.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_serving.py -v`. Expected: FAIL (modul belum ada).
- [ ] **Step 3:** Implementasikan `server/mapset_serving.py`.
- [ ] **Step 4:** Jalankan ulang Step 2. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mapset): muat dan segarkan anggota yang dilayani`.

---

### Task 4: `POST /v2/localize`, `/health`, dan mode `EUTOPOS_MAPSET`

**Files:**
- Create: `server/mapset_localize.py` (router v2)
- Modify: `server/app.py` (`lifespan`, `health`, `include_router`, ekstraksi pembantu)
- Modify: `server/contract.py` (`MAPSET_CONTRACT_VERSION = 2`)
- Modify: `deploy/compose.yaml` (`EUTOPOS_MAPSET: ${EUTOPOS_MAPSET:-}` pada `api`), `deploy/.env.example`
- Test: `tests/test_mapset_localize.py`, `tests/fixtures/localize_v2_ok.json`, `tests/fixtures/localize_v2_ambiguous.json`

**Interfaces:**
- Consumes: Task 1 (`extract`, `localize_query`, `feature_key`, `global_scores`), Task 2, Task 3.
- Produces:
  - `POST /v2/localize`: bidang formulir v1 ditambah `hint_area_id: str | None`.
  - `class MapSetCandidate(BaseModel): area_id: str; status: Literal["ok", "failed"]; inliers: int`
  - `class LocalizeV2Response(LocalizeResponse)`: `contract_version = MAPSET_CONTRACT_VERSION`, `map_set: str`, `map_set_revision: str`, `reason: Literal["low_inliers", "ambiguous_member"] | None`, `candidates: list[MapSetCandidate]`. `pose_building` adalah pose di M. Bila gagal, kedua pose, `area_id`, dan `map_version` bernilai `null`.
  - `HealthResponse.map_set: dict | None`: `null` bila mode mati. Bila hidup: `slug`, `revision`, `error`, `members` (`area_id`, `label`, `map_version`), `skipped` (`area_id`, `label`, `reason`).
  - `set_candidates(served: ServedSet, images: list[np.ndarray], hint: str | None) -> list[tuple[Member, list[QueryFeatures]]]` untuk Task 5. Fitur diekstrak sekali per `feature_key` yang berbeda; skor anggota = maksimum `global_scores` atas semua foto.
- Keputusan:
  - Pembantu yang dipakai v1 dan v2 (model `Pose`, `LocalizeResponse`, `MultiLocalizeResponse`, pembacaan foto, prior, kamera, dan pencatat log) dipindah ke `server/localize_common.py` supaya tidak ada impor melingkar. Kamera diputuskan per anggota dengan aturan v1 (klien, lalu kamera peta, lalu EXIF).
  - Prior dibawa dari M ke G tiap anggota dengan `pose.inverse()`.
  - `t_s`: `prep`, `global`, `local` dari ekstraksi, `match` = jumlah waktu semua kandidat, `total`.
  - Log `localize_request`: `area_id` dan `map_version` pemenang, `reason`, dan `t_s` memuat `map_set`, `hint`, `candidates` (area ke inlier). Tanpa kolom baru.
  - Status: 404 `map set mode is off`; 503 dengan `state.map_set_error`, atau `map set is loading`, atau `no map set member is ready`.
  - `lifespan`: dengan `EUTOPOS_MAPSET` dan `DATABASE_URL`, buat `state.models`, muat localizer v1 dengan `models` itu, lalu jalankan `refresh_loop` di thread daemon. `/health` siap tanpa menunggu MapSet.
  - Registrasi dan kandidat uji tetap memakai model sendiri, karena registrasi berjalan di luar `state.lock`.

- [ ] **Step 1: Tulis tes yang gagal** dengan `ServedSet` berisi localizer palsu (pola `FakeLocalizer` di `tests/test_contract.py`):
  - `test_v2_is_404_without_map_set_mode`.
  - `test_v2_is_503_while_loading_and_on_error`: ketiga pesan, dan `/localize` v1 tetap 200 pada saat yang sama.
  - `test_v2_picks_member_with_most_inliers`: induk 92 inlier berjarak 5 m, anggota 400: `status == "ok"`, `area_id == "member"`, `pose_building` sama dengan `Pose4.apply`, `candidates` memuat keduanya.
  - `test_v2_ambiguous_member_returns_no_pose`: 99 lawan 50 berjarak 5 m: `status == "failed"`, `reason == "ambiguous_member"`, `pose_building is None`, `inliers == 99`.
  - `test_v2_extracts_once_per_threshold`: dua anggota berambang sama: `extract` terpanggil 1 kali; berambang berbeda: 2 kali, dan tiap anggota menerima fitur dari ambangnya sendiri.
  - `test_v2_unknown_hint_is_ignored`: `hint_area_id="gone"` dijawab 200.
  - `test_v2_prior_is_converted_to_member_frame`: pose anggota `Pose4(2, 1, 3, 90)`, prior M `(2, 2)`: localizer anggota menerima `prior_xy` sekitar `(1, 0)`.
  - `test_v2_logs_candidates`: baris `localize_request` memuat `reason` dan `t_s["candidates"]`.
  - `test_health_reports_members_and_skipped`, dan `map_set` bernilai `null` saat mode mati.
  - `test_v2_fixtures_match_server_response`: kedua fixture ditulis dari jawaban server sungguhan, pola `tests/test_contract.py`.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_localize.py -v`. Expected: FAIL (rute 404 bawaan, modul belum ada).
- [ ] **Step 3:** Implementasikan. Pemindahan ke `localize_common.py` dikerjakan lebih dulu dengan seluruh tes v1 tetap hijau, baru router v2.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_localize.py tests/test_contract.py tests/test_server.py tests/test_localize_log.py tests/test_deploy_compose.py -v`. Expected: PASS, dan `git diff --stat 5778e39 -- tests/fixtures` hanya menampilkan berkas baru.
- [ ] **Step 5: Commit** `feat(api): /v2/localize untuk MapSet`.

---

### Task 5: `POST /v2/localize-multi`

**Files:**
- Modify: `server/localize_common.py` (ekstraksi konsensus), `server/app.py`, `server/mapset_localize.py`
- Test: `tests/test_mapset_localize.py`, `tests/fixtures/localize_v2_multi_ok.json`

**Interfaces:**
- Consumes: `set_candidates`, `choose`, `align4dof`.
- Produces:
  - `multi_outcome(results, meta, sources, to_pose, area_id, map_version, total_s) -> MultiOutcome`, dipakai v1 dan v2. `to_pose(cam_from_world)` mengembalikan posisi dan kuaternion di kerangka tujuan (G untuk v1, M untuk v2).
  - `@dataclass(frozen=True) class MultiOutcome: response: MultiLocalizeResponse; agreeing_inliers: int; position_m: tuple[float, float, float] | None`
  - `class MultiLocalizeV2Response(MultiLocalizeResponse)`: tambahan yang sama seperti `LocalizeV2Response`. `alignment` dan semua `pose_building` berada di M. Status gagal tetap `not_found`, dengan `reason` `no_consensus` atau `ambiguous_member`.
- Keputusan:
  - Pose tiap frame dibawa ke M lebih dulu, baru konsensus dijalankan per anggota.
  - `position_m` = rata-rata `ar_position` semua frame yang dibawa ke M dengan kebalikan penyelarasan: `b_to_g(rot_y(-yaw_deg, p_ar - translation))`.
  - `Answer` per anggota: `ok` = konsensus ada, `inliers` = `agreeing_inliers` (atau jumlah inlier semua frame bila gagal), `position_m` seperti di atas. `low_inliers` dari `choose` dilaporkan sebagai `no_consensus`.

- [ ] **Step 1: Tulis tes yang gagal:**
  - `test_outcome_position_is_in_set_frame`: pose M yang diketahui dan penyelarasan AR sintetis (yaw 35): `position_m` sama dengan rata-rata posisi M dalam 1e-6.
  - `test_v2_multi_picks_member_by_agreeing_inliers`: induk 3 frame sepakat total 250, anggota 3 frame sepakat total 900, berjarak 6 m: anggota menang, `alignment` sama dengan hasil `solve_from_poses` terhadap pose M dalam 0,01 derajat dan 1 cm.
  - `test_v2_multi_ambiguous_member`: total 250 dan 200 berjarak 6 m: `not_found`, `ambiguous_member`, `alignment is None`.
  - `test_v2_multi_does_not_mix_members`: frame 1 hanya `ok` di induk dan frame 2 hanya `ok` di anggota: `not_found`, `no_consensus`.
  - `test_v2_multi_fixture_matches_server_response`.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_localize.py -k multi -v`. Expected: FAIL.
- [ ] **Step 3:** Ekstrak `multi_outcome` dari `_localize_multi` dengan jawaban v1 tetap identik, lalu tambahkan rute v2.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_localize.py tests/test_multi_localize_r5.py tests/test_view_diversity_2b.py tests/test_contract.py -v`. Expected: PASS tanpa mengubah tes atau fixture lama.
- [ ] **Step 5: Commit** `feat(api): /v2/localize-multi untuk MapSet`.

---

### Task 6: Dokumentasi operasi dan verifikasi akhir

**Files:**
- Modify: `docs/contract.md` (bagian v2: bidang baru, arti `pose_building` di M, daftar `reason`, tiga fixture baru)
- Modify: `deploy/README.md` (cara menyalakan `EUTOPOS_MAPSET`, membaca `/health`, cara mematikan)

- [ ] **Step 1:** Tulis kedua dokumen. Cara menyalakan: isi slug di `deploy/.env`, jalankan ulang `api`, lalu pastikan `/health` menampilkan semua anggota dan `skipped` kosong. Cara mematikan: kosongkan nilainya, jalankan ulang `api`.
- [ ] **Step 2:** `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, `uv run pytest`. Expected: semua lulus, jumlah tes gagal 0.
- [ ] **Step 3:** `git diff --check 5778e39..HEAD` dan `git status --short`. Expected: keduanya kosong.
- [ ] **Step 4: Commit** `docs(mapset): kontrak v2 dan cara menyalakan layanan MapSet`.

## Penerimaan setelah deploy (bukan bagian agen pelaksana)

Dijalankan Claude dan Bagus di host layanan, setelah PR disetujui:

- Memori GPU proses `api` dengan dua anggota tidak lebih besar dari jumlah dua localizer utuh sekarang (2.312 MiB).
- Latensi `/v2/localize` dengan dua anggota paling besar 0,3 detik di atas `/localize`.
- Memutar ulang 344 foto uji spec bagian 19: jawaban meleset lebih dari 1 m tidak lebih dari 12.
- Uji jalan: melewati sambungan dua anggota selantai tanpa mengganti area.
