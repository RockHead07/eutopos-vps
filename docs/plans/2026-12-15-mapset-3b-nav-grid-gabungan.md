# MapSet rencana 3B: `/v2/nav` dengan satu grid per lantai (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Klien mendapat satu area jalan gabungan per lantai di kerangka MapSet (M) lewat `GET /v2/nav`, sehingga satu rute bisa melintasi sambungan dua peta, dan mesh penghalang tiap anggota lewat `GET /v2/occluder.bin`.

**Architecture:** Penggabungan grid adalah fungsi murni di `server/mapset_grid.py`. Pembacaan database dan rute HTTP ada di `server/mapset_nav.py`, memakai cuplikan anggota yang sama dengan `/v2/localize` (`ServedSet`). A* yang ada (`server/walkable.py`, `web/lib/navcore/route.ts`) dipakai apa adanya. Tidak ada penggabungan mesh: klien memasang mesh tiap anggota dengan pose anggota itu.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, numpy, pytest, ruff.

**Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` bagian 5, 10, 11, dan 20. Klien `/nav/` (Rencana 4) dan editor, termasuk uji rute di editor (Rencana 5), TIDAK ada di rencana ini.

## Global Constraints

- Kerangka G dan M: metrik, tangan kanan, Z ke atas. `p_M = pose.apply(p_G)` dan `p_G = pose.inverse().apply(p_M)` (`server/mapset_math.py`).
- Pose anggota diambil dari `ServedSet` (`member.plan.pose`), bukan dibaca ulang dari database, supaya sama dengan yang dipakai `/v2/localize`. Grid, tujuan, dan `floor_z` dibaca dari database tiap permintaan.
- Nilai yang dipatok spec: satu lantai = selisih `floor_z` di M paling besar 1,0 m (`SAME_FLOOR_M`). Pulau dilaporkan mulai 1,0 m2 (`MIN_ISLAND_M2`). Sel gabungan 0,10 m (`walkable.CELL_M`), turun ke 0,20 m (`walkable.COARSE_CELL_M`) hanya bila lebih dari 1.000.000 sel (`walkable.MAX_CELLS`, batas yang sama di klien web).
- Grid terbit tidak diubah, tidak dijahit otomatis, dan tidak dierosi lagi: radius agen sudah dihitung saat bake.
- Endpoint v1 (`/navgraph`, `/occluder.bin`) dan fixture-nya tidak berubah satu byte pun.
- Tanpa dependensi baru, tanpa migrasi database, tanpa perubahan di `web/`.
- Pesan galat API berbahasa Inggris. Komentar dan docstring berbahasa Indonesia tanpa em dash.
- Repo publik: tidak ada data gedung, foto, log lapangan, alamat internal, atau token.
- Lulus `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, dan `uv run pytest`.
- Commit lokal per task. Tidak push, tidak PR. Tanpa atribusi AI di pesan commit.

## Review Focus

1. Anggota yang dilokalisasi tetapi belum punya area jalan terbit, belum di-bake, atau isi grid terbitnya rusak: anggota lain tetap dilayani, alasannya terbaca di `issues`. Tes di Task 2.
2. Area jalan dua anggota tidak bersentuhan: tidak ada rute palsu, pulau dan tujuan yang tidak terjangkau dilaporkan. Tes di Task 1.
3. Pose diubah admin saat klien sedang meminta: grid, tujuan, dan pose dalam satu jawaban berasal dari cuplikan yang sama. Tes di Task 2.
4. Mesh anggota yang nomor versinya berbeda dari peta v1: `occluder_for_area` memakai `app.state.map_version`, yaitu versi milik area v1. Anggota harus memakai versinya sendiri. Tes di Task 3.
5. Dua anggota terpisah ratusan meter karena pose salah: jawaban tetap 200 dengan `grid_too_large`, bukan 500 atau kehabisan memori. Tes di Task 1 dan Task 2.

---

### Task 1: Menggabungkan grid (fungsi murni)

**Files:**
- Create: `server/mapset_grid.py`
- Test: `tests/test_mapset_grid.py`

**Interfaces:**
- Consumes: `walkable.Grid`, `walkable.components`, `walkable.room_issues`, `walkable.CELL_M`, `COARSE_CELL_M`, `MAX_CELLS`, `mapset_math.Pose4`.
- Produces (tanpa database, HTTP, atau torch):
  - `SAME_FLOOR_M = 1.0`, `MIN_ISLAND_M2 = 1.0`
  - `@dataclass(frozen=True, eq=False) class NavMember: area_id: str; pose: Pose4; floor_z: float; grid: Grid; targets: tuple[dict, ...] = ()` (`floor_z`, `grid`, dan `targets` di G) dengan properti `floor_z_m -> float` = `pose.tz + floor_z`.
  - `group_floors(members: Sequence[NavMember]) -> list[list[NavMember]]`: lantai terendah lebih dulu. Urutan anggota di dalam lantai mengikuti urutan masukan.
  - `merge_grids(members: Sequence[NavMember]) -> tuple[Grid, list[np.ndarray]]`: grid di M dan, per anggota, sel yang berasal darinya (bool, bentuk `(height, width)`). `ValueError` bila melebihi `MAX_CELLS` pada 0,20 m.
  - `targets_in_set(member: NavMember) -> list[dict]`: `id`, `name`, `x`, `y` di M (dibulatkan 6 desimal), `area_id`.
  - `floor_issues(grid: Grid, masks: list[np.ndarray], members: Sequence[NavMember], targets: list[dict]) -> list[dict]`

**Keputusan:**
- `group_floors`: urutkan menurut `floor_z_m`. Anggota masuk lantai terakhir bila selisihnya ke anggota TERENDAH lantai itu paling besar `SAME_FLOOR_M` (toleransi 1e-9). Dibandingkan dengan yang terendah, bukan yang terakhir, supaya rantai 0,0 / 0,8 / 1,6 tidak menjadi satu lantai.
- `merge_grids`:
  1. Batas = kotak sel walkable tiap anggota (bukan seluruh gridnya), keempat sudutnya dibawa ke M, ditambah satu sel di tiap sisi.
  2. Kisi M dijangkarkan ke `pose.apply(origin grid anggota pertama)`. Akibatnya induk yang posenya identitas tersalin persis sel demi sel.
  3. Sel M walkable bila pusatnya, dibawa ke G salah satu anggota, jatuh di sel walkable anggota itu (gabungan, "salah satu cukup"). Vektorkan dengan numpy, tanpa loop per sel.
- Hasil gabungan berarti kotak penghalang di satu anggota tidak menutup sel yang walkable di anggota lain. Itu disengaja dan ditulis di kontrak: bit grid tidak membedakan "terhalang" dan "tidak terpindai".
- `floor_issues` mengembalikan, berurutan:
  - `{"kind": "island", "area_m2": <1 desimal>, "area_ids": [...], "x": .., "y": ..}` untuk tiap komponen selain yang terbesar yang luasnya minimal `MIN_ISLAND_M2`, dari yang terluas. `area_ids` = anggota yang menyumbang sel di komponen itu. `x`, `y` = pusat sel berindeks terkecil.
  - `{"kind": "target_far" | "target_disconnected", "target_id", "name", "distance_m"}` dari `walkable.room_issues`.

- [ ] **Step 1: Tulis tes yang gagal.** Pembantu: `rect(w_m, h_m)` = grid walkable penuh berasal (0, 0) dengan sel 0,1 m.
  - `test_identity_member_is_copied_cell_for_cell`: grid acak tetap (`np.random.default_rng(7)`, 20 x 30, asal `(0.3, -0.7)`): himpunan pusat sel walkable (dibulatkan 6 desimal) sebelum dan sesudah `merge_grids([m])` sama.
  - `test_route_crosses_rotated_seam`: A = `rect(4, 1)` pose identitas, B = `rect(4, 1)` pose `Pose4(4, 0, 0, 90)` (lorong L, tumpang tindih 1 m2). `components(grid).max() == 1`, luas 7,0 m2, dan `plan_route(grid, (0.55, 0.55), (3.55, 3.55))` sepanjang 4,9 sampai 5,4 m.
  - `test_oblique_pose_keeps_area`: B berpose `Pose4(3, 0, 0, 35)`: luas sel B di M antara 3,9 dan 4,1 m2, satu komponen.
  - `test_groups_by_lowest_floor`: `floor_z_m` 0 dan 1,0 satu lantai. 0 dan 1,01 dua lantai. 0 / 0,8 / 1,6 menjadi `[[0, 0.8], [1.6]]`. Masukan tinggi lalu rendah keluar rendah lebih dulu. Tinggi dihitung dari `pose.tz + floor_z` (pakai kasus `tz=0.5, floor_z=0.3`).
  - `test_large_extent_uses_coarse_cells_then_fails`: anggota kedua `rect(1, 1)` digeser (150, 150): `cell_m == 0.2`. Digeser (300, 300): `ValueError`.
  - `test_union_keeps_cell_blocked_in_one_member`: sel yang tidak walkable di A tetapi walkable di B bernilai walkable.
  - `test_targets_move_to_set_frame`: pose `Pose4(2, 1, 3, 90)`, tujuan `(1, 0)` menjadi `(2, 2)` dengan `area_id` anggota.
  - `test_reports_island_and_unreachable_target`: A = `rect(4, 1)`, B = `rect(2, 1)` digeser x 6 m, tujuan `R2` di B dan `R1` di A: satu `island` 2,0 m2 dengan `area_ids == ["b"]`, dan `target_disconnected` hanya untuk `R2`.
  - `test_small_island_is_not_reported`: B = `rect(0.9, 1)` digeser 6 m: tanpa `island`.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_grid.py -v`. Expected: FAIL (modul belum ada).
- [ ] **Step 3:** Implementasikan `server/mapset_grid.py`.
- [ ] **Step 4:** Jalankan ulang Step 2. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mapset): gabungkan area jalan anggota selantai`.

---

### Task 2: `GET /v2/nav`

**Files:**
- Create: `server/mapset_nav.py`
- Modify: `server/app.py` (`include_router`)
- Test: `tests/test_mapset_nav.py`, `tests/fixtures/nav_v2_response.json`

**Interfaces:**
- Consumes: Task 1, `mapset_localize._ready` (404 dan 503 yang sama dengan `/v2/localize`), `ServedSet`, `db.DB`, `PublishedGraph`, `NavBake`, `MapVersion`, `walkable.decode`, `walkable.encode`, `nav_api._etag_matches`, `area_api.version_mesh`.
- Produces:
  - `router = APIRouter(prefix="/v2")`
  - `load_members(s: Session, served: ServedSet) -> tuple[list[NavMember], list[dict]]`: anggota yang bisa dirutekan dan `issues` berisi `{"kind", "area_id"}`.
  - `GET /v2/nav`:

```json
{
  "contract_version": 2,
  "map_set": "test-set",
  "map_set_revision": "abcdef123456",
  "revision": "0123456789ab",
  "floors": [
    {
      "floor_id": "origin",
      "label": "Origin",
      "floor_z": 0.0,
      "area_ids": ["origin", "member"],
      "walkable": {"frame": "building", "units": "m", "cell_m": 0.1, "origin": [0.0, 0.0], "width": 1, "height": 1, "bits": "AQ==", "targets": []},
      "issues": []
    }
  ],
  "members": [
    {"area_id": "origin", "label": "Origin", "map_version": 1, "floor_id": "origin", "floor_z": 0.0, "pose": {"tx": 0.0, "ty": 0.0, "tz": 0.0, "yaw_deg": 0.0}, "occluder": true}
  ],
  "issues": []
}
```

**Keputusan:**
- `walkable` = `walkable.encode(grid)` ditambah `targets`, bentuk yang sama dengan `/navgraph`, jadi `decodeWalkable` di web membacanya tanpa perubahan. `frame` tetap `"building"`: M adalah kerangka G milik induk. Tiap tujuan mendapat tambahan `area_id`.
- `floor_id`, `label`, dan `floor_z` sebuah lantai diambil dari anggota pertamanya (induk lebih dulu, lalu urutan `ServedSet`). Semua `floor_z` di jawaban berada di M.
- Alasan di `issues` tingkat atas, satu per anggota, diperiksa berurutan: `no_walkable` (tanpa `PublishedGraph`, tanpa `walkable`, atau tanpa sel walkable), `invalid_walkable` (`walkable.decode` melempar `KeyError`, `TypeError`, atau `ValueError`), `no_floor_z` (tanpa `NavBake` atau `floor_z` tidak berhingga). Anggota itu tetap muncul di `members` dengan `floor_id: null`.
- `merge_grids` melempar `ValueError`: lantai itu dijawab dengan `walkable: null` dan `issues: [{"kind": "grid_too_large"}]`.
- `occluder` = `true` bila `floor_z` diketahui dan `area_api.version_mesh(s.get(MapVersion, plan.version_id), check_root=False)` bukan `None`. Mesh TIDAK dibangun di sini, karena pembangunan pertama memakan beberapa detik per anggota.
- `revision` = 12 heksadesimal pertama sha256 dari JSON seluruh jawaban lain (`sort_keys=True`). Header `ETag: "<revision>"`, `Cache-Control: no-cache`, dan 304 bila cocok dengan `If-None-Match`.
- Tanpa cache hasil: dua grid nyata (281 x 269 sel) digabung dan diperiksa dalam kurang dari 0,1 detik. Beri komentar `ponytail:` yang menyebut batas ini.
- Permintaan ini tidak memegang `app.state.lock` dan tidak memakai GPU.

- [ ] **Step 1: Tulis tes yang gagal.** Database dan `ServedSet` dibuat dengan fixture `client` dari `tests/test_mapset_api.py` dan pola `maps` di `tests/test_mapset_serving.py`. Aplikasi uji = `FastAPI()` dengan router ini dan `app.state` berisi `map_set`, `map_set_error`.
  - `test_nav_merges_members_on_one_floor`: satu lantai, `area_ids` kedua anggota, tujuan kedua anggota di M, dan `plan_route(decode(walkable), tujuan induk, tujuan anggota)` menghasilkan rute.
  - `test_nav_splits_floors`: pose anggota `tz=4`: dua lantai, lantai terendah pertama, tiap `targets` hanya milik lantainya.
  - `test_member_without_published_grid_is_reported`, `test_member_without_bake_is_reported`, `test_corrupt_grid_is_reported`: alasan masing-masing, induk tetap punya lantai, anggota bermasalah `floor_id: null`.
  - `test_nav_uses_served_pose`: pose baru disimpan di database tanpa `refresh`: jawaban tetap memakai pose di `ServedSet`.
  - `test_far_members_report_grid_too_large`: pose digeser 300 m di x dan y: 200, `walkable is None`.
  - `test_nav_etag_changes_with_published_grid`: permintaan kedua dengan `If-None-Match` dijawab 304. Setelah grid anggota diterbitkan ulang, 200 dengan `revision` baru.
  - `test_nav_is_404_when_off_and_503_while_loading`.
  - `test_nav_fixture_matches_server_response`: fixture ditulis dari jawaban server sungguhan, pola `tests/test_contract.py`.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_nav.py -v`. Expected: FAIL (modul belum ada).
- [ ] **Step 3:** Implementasikan `server/mapset_nav.py` dan daftarkan routernya di `server/app.py`.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_nav.py tests/test_mapset_localize.py tests/test_contract.py tests/test_navgraph.py -v`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): /v2/nav dengan satu grid per lantai`.

---

### Task 3: `GET /v2/occluder.bin?area_id=...`

**Files:**
- Modify: `server/occluder.py` (`occluder_for_area`, `_cached_mesh`)
- Modify: `server/navgraph.py` (`get_occluder`), `server/mapset_nav.py`
- Test: `tests/test_mapset_nav.py`

**Interfaces:**
- Produces:
  - `occluder.occluder_for_mesh(s: Session, area_id: str, path: Path | None) -> tuple[bytes, str] | None`: isi `occluder_for_area` sekarang, dengan jalur mesh sebagai argumen. `occluder_for_area` menjadi pemanggil tipis yang mengisi `path` dari `served_mesh`. Tanda tangan dan hasilnya tidak berubah.
  - `navgraph.occluder_response(request: Request, payload: tuple[bytes, str] | None) -> Response`: ETag, gzip, 304, dan 404 `occluder not available`, dipindah dari `get_occluder` dan dipakai v1 dan v2.
  - `GET /v2/occluder.bin?area_id=<id>`: EOCC di **G milik anggota**. Klien memasangnya dengan `members[].pose`.

**Keputusan:**
- Jalur mesh anggota = `version_mesh(s.get(MapVersion, plan.version_id), check_root=False)`, BUKAN `served_mesh`, karena `served_mesh` memakai nomor versi area v1.
- `area_id` yang bukan anggota yang dilayani dijawab 404 `area is not a served map set member`.
- Galat saat membangun (`OSError`, `ValueError`) dicatat dan dijawab 404 `occluder not available`, sama seperti v1.
- `_cached_mesh` menaikkan `maxsize` dari 2 menjadi 9 (8 anggota ditambah peta v1), supaya dua anggota atau lebih tidak saling mengusir dan dibangun ulang terus.

- [ ] **Step 1: Tulis tes yang gagal** (mesh dibuat dengan `write_occluder_mesh` dari `tests/test_occluder.py`):
  - `test_occluder_uses_member_version`: `app.state.map_version = 1`, versi yang dilayani untuk anggota adalah versi 2 dengan mesh berbeda: jawaban berisi mesh versi 2.
  - `test_occluder_etag_and_gzip`: sama seperti `test_occluder_bin_gzip_and_etag` v1, untuk `/v2/occluder.bin`.
  - `test_occluder_rejects_area_outside_set`: 404 dengan pesannya.
  - `test_occluder_without_mesh_is_404`, dan `members[].occluder` di `/v2/nav` bernilai `false` pada keadaan yang sama.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_nav.py -k occluder -v`. Expected: FAIL (404 bawaan FastAPI `Not Found`).
- [ ] **Step 3:** Implementasikan. Pemisahan di `occluder.py` dan `navgraph.py` lebih dulu dengan tes lama tetap hijau, baru rute v2.
- [ ] **Step 4:** `uv run pytest tests/test_mapset_nav.py tests/test_occluder.py tests/test_navgraph.py -v`. Expected: PASS tanpa mengubah tes lama.
- [ ] **Step 5: Commit** `feat(api): /v2/occluder.bin per anggota MapSet`.

---

### Task 4: Kontrak dan verifikasi akhir

**Files:**
- Modify: `docs/contract.md` (subbagian navigasi v2 di bawah "Lokalisasi MapSet v2", baris fixture baru)
- Modify: `deploy/README.md` (pada bagian Lokalisasi MapSet: cara memeriksa `issues` di `/v2/nav`)

- [ ] **Step 1:** Tulis kedua dokumen: arti tiap bidang, kerangka tiap koordinat (grid, tujuan, `floor_z` di M, mesh penghalang di G anggota), semua nilai `kind`, dan aturan "walkable di salah satu anggota cukup", termasuk akibatnya: untuk menutup daerah tumpang tindih, kotak penghalang dipasang di semua anggota yang meliputinya.
- [ ] **Step 2:** `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, `uv run pytest`. Expected: semua lulus, jumlah tes gagal 0.
- [ ] **Step 3:** `git diff --check origin/main..HEAD` dan `git status --short`. Expected: keduanya kosong.
- [ ] **Step 4: Commit** `docs(mapset): kontrak /v2/nav dan /v2/occluder.bin`.

## Penerimaan setelah selesai (bukan bagian agen pelaksana)

Dijalankan Claude dengan data layanan, baca-saja:

- Dua anggota nyata menjadi satu lantai, komponen utama sekitar 153,6 m2, dan sel induk tersalin persis.
- Setiap tujuan di anggota induk punya rute ke tujuan di anggota kedua.
- `GET /v2/nav` dijawab kurang dari 1 detik.
