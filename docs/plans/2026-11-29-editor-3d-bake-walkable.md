# Editor 3D area dan bake walkable: rencana implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Editor 3D di halaman area yang mem-bake walkable dari mesh dan objek navigasi dengan Recast, lalu menerbitkannya
dalam format grid yang sama dengan sekarang.

**Architecture:** Server (FastAPI, SQLModel) menyimpan objek navigasi, pengaturan, dan draf bake per area, menyajikan
mesh per versi peta, memvalidasi grid hasil bake, dan menerbitkannya lewat `publish-graph` yang ada. Bake berjalan di
browser (Web Worker) dengan `@recast-navigation/core`, berhenti di compact heightfield dan membaca sel langsung menjadi
grid. Editor memakai PlayCanvas 2.23.3 yang sudah terpasang.

**Tech Stack:** Python 3 + FastAPI + SQLModel + Alembic + pytest + ruff; Next.js 16 + React 19 + PlayCanvas 2.23.3 +
`@recast-navigation/core` 0.44.0; tes web dengan `node --test` (Node 24, type stripping).

**Spec:** `docs/specs/2026-11-29-editor-3d-bake-walkable-design.md` (disetujui Bagus 2026-11-29).

## Global Constraints

- Kerja di worktree baru dari `origin/main` (terakhir dicek `ba415ed`), cabang `feat/editor-3d-bake`.
- **Commit hanya atas perintah Bagus.** Langkah "Commit" di tiap task adalah titik commit yang diusulkan; jalankan hanya
  setelah izin. Tanpa atribusi AI di pesan commit. Tanpa push tanpa perintah terpisah.
- Dependensi baru hanya `@recast-navigation/core` versi persis `0.44.0` (membawa `@recast-navigation/wasm` 0.44.0).
  Tidak ada dependensi Python baru (tanpa trimesh di server), tidak ada framework tes JS baru.
- Kontrak mobile tetap: `walkable` terbit = `walkable.encode` (`frame: "building"`, `units: "m"`, `cell_m`, `origin`,
  `width`, `height`, `bits` base64 row-major LSB dulu, baris 0 = y terendah) + `targets`. `graph` jalur scan tetap terbit.
- Grid sudah dierosi saat terbit (aplikasi tidak mengerosi).
- Penulisan hanya admin, lewat aturan `_write` di `server/area_api.py` (Content-Type `application/json`, `auth.is_admin`).
  Semua endpoint area memakai gerbang `_aligned`.
- Default bake (spec 6.2): radius agen 0,20 m, tinggi agen 1,80 m, step 0,10 m, max slope 15°, cell height 0,05 m,
  cell size = `cell_m` grid (0,10 atau 0,20 menurut `walkable.make_grid`).
- Sumbu: G `(x, y, z)` (z ke atas) ke Recast/GLB `(x, z, -y)`, sama dengan `web/lib/splatAxes.ts`.
- Teks UI lewat `web/lib/i18n/id.ts` dan `en.ts`. Tanpa em dash di teks UI dan dokumen.
- Repo publik: tanpa nama server, IP, jalur PC lab, foto atau data lapangan. Berkas mesh tidak di-commit.
- Cek sebelum selesai tiap task server: `uv run ruff check . && uv run ruff format --check . && uv run pytest -q`.
  Tiap task web: `cd web && node --test lib/navbake/` dan `npm run build`.

## Review Focus

1. **Area besar dengan `cell_m` 0,20** (lebih dari 400.000 sel di 0,10): bake harus memakai cs 0,20 dan erosi 1 sel;
   dipasang sebagai tes di Task 7 (`bake uses coarse cell size`).
2. **Grid lebih luas dari mesh** (margin 3 m, ruang yang tidak ter-scan): sel tanpa geometri harus tidak walkable, tanpa
   galat; tes di Task 7 (`cells without geometry stay blocked`).
3. **Objek tidak valid** (ukuran nol atau negatif, NaN, yaw di luar -360..360, role tak dikenal, Plane dengan `sz`):
   server menolak 422; tes di Task 4 (`test_nav_object_rejects_invalid`).
4. **Versi aktif berganti setelah bake** (sha mesh berbeda): terbit ditolak 409 dengan pesan basi; tes di Task 5
   (`test_publish_rejects_bake_for_other_mesh`).
5. **Dua admin menyunting bersamaan:** penulisan dengan revisi lama ditolak 409, data tidak tertimpa; tes di Task 4
   (`test_stale_revision_conflicts`).

---

### Task 0: Spike bake 12b di Node (buang, di luar repo) - SELESAI 29 Nov

Hasil (`D:/spike-lapangan/editor-bake-spike/HASIL.md`, 14 berkas hash cocok, diperiksa Claude): S1 lulus; sifat
keputusan 8 terbukti (kotak tertutup 1 x 1 x 2 m menyisakan 25 sel walkable bila hanya segitiga, 0 dengan
`markConvexPolyArea`); median bake 12b 114,5 ms, jadi bake penuh tiap perubahan; S2 gagal dengan rumus lama (-0,200
vs -0,246, kuantisasi cell height) dan rumus diganti ke segitiga mesh (-0,2435, spec 6.3 butir 8); 7 pulau; 83
gumpalan serpihan total 2,23 m2; erosi Recast vs `walkable.py` IoU 95,1%.

Tujuan: membuktikan API Recast yang dipakai, mengunci pemetaan sumbu, dan mengukur angka yang menentukan desain live
update. Hasilnya dibaca Bagus sebelum Task 1. Bukan kode produksi; tidak masuk repo.

**Files (di luar repo):**
- Create: `D:/spike-lapangan/editor-bake-spike/package.json` (dependensi `@recast-navigation/core` 0.44.0 saja)
- Create: `D:/spike-lapangan/editor-bake-spike/bake-12b.mjs`
- Create: `D:/spike-lapangan/editor-bake-spike/HASIL.md`, `metrics.json`, `walkable.png`

Input (baca saja):
- Mesh: `D:/spike-lapangan/mesh-spike-12b/T640.glb` (geometri sama dengan TFULL), posisi dalam frame GLB `(x, z, -y)`
  dari G.
- Pusat kamera G: `D:/spike-lapangan/mesh-spike-12/camera-models.json`, kunci `T640`, field `eye_metric` per foto.
- Pembanding lantai: `D:/spike-lapangan/mesh-spike-11/setup.json` `plane.z_floor_m` (-0,24644).

- [ ] **Step 1: Uji sumbu sintetis lebih dulu.** Mesh lantai 10 x 6 m di z=0 plus satu kotak padat 1 x 1 x 1 m berpusat di
  G `(7.5, 4.5, 0.5)`. Grid origin `(0, 0)`, cell 0,10, 100 x 60. Bake dengan parameter default.
  Expected: sel `row = 45, col = 75` tidak walkable; sel `row = 15, col = 25` walkable; sel `row = 45, col = 25`
  walkable. Bila salah, perbaiki pemetaan sebelum lanjut dan catat di HASIL.md.
- [ ] **Step 2: Bake 12b penuh tiga kali**, grid dari bounds XY mesh + margin 3 m dengan aturan `make_grid`
  (0,10 m; 0,20 m bila lebih dari 400.000 sel). Catat waktu tiap tahap (rasterize, filter, compact, erode, baca sel) dan
  median total.
- [ ] **Step 3: Ukur `floor_z`** dengan rumus spec 6.3 butir 8 (`h0 = median(z kamera) - 1,3`, modus histogram 1 cm
  puncak span walkable dalam `h0 +- 0,5`). Expected: `|floor_z - (-0.246)| <= 0.03`.
- [ ] **Step 4: Ukur kualitas:** jumlah sel walkable dan luasnya; pulau (komponen 8-tetangga) dengan luas tiap pulau;
  sel di dalam jejak lantai 12b yang tidak walkable karena span pada pita 0,10 sampai 1,80 m di atas lantai (perkiraan
  serpihan, kelompokkan jadi gumpalan dan hitung); selisih erosi Recast vs erosi lingkaran `server/walkable.py::erode` pada
  grid pra-erosi yang sama (persen sel berbeda).
- [ ] **Step 5: Tulis HASIL.md** dengan angka di atas, `walkable.png` (tampak atas, walkable di atas siluet mesh), nama
  import dan helper array Recast yang terbukti jalan (dipakai Task 7), lalu keputusan menurut tabel:

| Median bake penuh | Keputusan live update |
|---|---|
| <= 0,5 s | bake penuh tiap perubahan (debounce 300 ms) |
| 0,5 sampai 5 s | bake penuh di Worker tiap perubahan, status "Memperbarui" |
| > 5 s | revisi spec ke bake per tile sebelum Task 7 |

Ambang pulau yang disembunyikan di panel Masalah (spec risiko 7) diusulkan dari distribusi luas pulau.

**Gerbang:** Task 1 dimulai setelah Bagus membaca HASIL.md. Bila tabel menunjuk ">5 s", berhenti dan revisi spec.

---

### Task 1: Model data dan migrasi

**Files:**
- Modify: `server/db.py` (tambah tiga model setelah `PublishedGraph`)
- Create: `server/migrations/versions/0010_nav_editor.py` (revises `0009`)
- Test: `tests/test_nav_db.py`

**Interfaces:**
- Produces:
  - `NavObject(SQLModel, table=True)`, `__tablename__ = "nav_object"`: `id: int | None` (pk), `area_id: str` (fk
    `area.id`, index), `name: str`, `shape: str` (`plane` | `box`), `role: str` (`walkable` | `obstacle` | `no_walk` |
    `ignore` | `none`), `occluder: bool = False`, `cx, cy, cz, sx, sy, sz, yaw_deg: float`, `created_by: str`,
    `updated_at: datetime`.
  - `AreaNav(SQLModel, table=True)`, `__tablename__ = "area_nav"`: `area_id: str` (pk, fk), `walkable_source: str =
    "scan"`, `nav_revision: int = 0`, `floor_z_override: float | None = None`, `agent_radius_m: float = 0.2`,
    `agent_height_m: float = 1.8`, `step_height_m: float = 0.10`, `max_slope_deg: float = 15.0`,
    `cell_height_m: float = 0.05`.
  - `NavBake(SQLModel, table=True)`, `__tablename__ = "nav_bake"`: `area_id: str` (pk, fk), `grid: dict` (JSON),
    `nav_revision: int`, `mesh_sha256: str`, `settings: dict` (JSON), `recast_version: str`, `floor_z: float`,
    `baked_by: str`, `baked_at: datetime`.

- [ ] **Step 1: Tulis tes** `test_nav_models_roundtrip` (simpan dan baca ulang ketiga model di SQLite `create_all`,
  default `AreaNav` sama dengan nilai di atas) dan `test_migration_0010_up_down` (alembic `upgrade head` lalu
  `downgrade 0009` di SQLite sementara memakai `server/alembic.ini`; tiga tabel muncul lalu hilang).
- [ ] **Step 2: Jalankan** `uv run pytest tests/test_nav_db.py -q`. Expected: FAIL (`ImportError: NavObject`).
- [ ] **Step 3: Tambah model dan migrasi** mengikuti pola `0004_area_walkable.py` (indeks `ix_nav_object_area_id`).
- [ ] **Step 4: Jalankan ulang.** Expected: 2 passed. Lalu cek global (ruff, pytest penuh).
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(server): model dan migrasi editor navigasi 3D`

---

### Task 2: Modul murni `server/navmesh.py`

**Files:**
- Create: `server/navmesh.py`
- Modify: `server/area_api.py` (ekstrak penghitung bounds dari `_grid`)
- Test: `tests/test_navmesh.py`

**Interfaces:**
- Consumes: `walkable.Grid`, `walkable.make_grid`, `walkable.decode`, `walkable.components`.
- Produces:
  - `area_api.plan_bounds(area_id: str, loc) -> tuple[float, float, float, float]` (isi lama `_grid` yang menghitung
    bounds dari meta denah; `_grid` memanggilnya).
  - `navmesh.expected_grid(bounds) -> walkable.Grid` (grid kosong dari `make_grid(bounds)`).
  - `navmesh.validate_bake(payload: dict, expected: walkable.Grid) -> walkable.Grid`: `ValueError` dengan pesan Inggris
    singkat bila `frame != "building"`, `units != "m"`, `cell_m`/`width`/`height` beda, `origin` beda lebih dari 1e-6,
    atau panjang bit salah (lewat `walkable.decode`).
  - `navmesh.islands(g: walkable.Grid) -> list[dict]`: tiap komponen `{"cells": int, "area_m2": float,
    "center": [x, y]}`, urut luas menurun.
  - `navmesh.glb_bounds(data: bytes) -> tuple[list[float], list[float]]`: min dan max gabungan accessor `POSITION`
    dari chunk JSON GLB; `ValueError` bila bukan GLB v2 atau ada node dengan `matrix`, `rotation`, `scale`, atau
    `translation` bukan identitas.
  - `navmesh.coverage(bmin: list[float], bmax: list[float], cams_g, pad_m: float = 0.5) -> float`: proporsi pusat
    kamera G yang, setelah dipetakan ke `(x, z, -y)`, berada di dalam kotak bounds yang diperlebar `pad_m`.
  - `navmesh.mesh_path(version_path: str) -> Path` = `Path(version_path) / "mesh.glb"`.
  - `navmesh.file_sha256(path: Path) -> str` (hex, dibaca per blok).

- [ ] **Step 1: Tulis tes:**

```python
def test_validate_bake_accepts_matching_grid():
    exp = navmesh.expected_grid((0, 0, 4, 2))
    g = navmesh.validate_bake(walkable.encode(exp), exp)
    assert (g.width, g.height, g.cell_m) == (exp.width, exp.height, exp.cell_m)


@pytest.mark.parametrize(
    "key,value",
    [
        ("frame", "model"),
        ("units", "cm"),
        ("cell_m", 0.2),
        ("width", 1),
        ("origin", [9.0, 9.0]),
        ("bits", "AA=="),
    ],
)
def test_validate_bake_rejects(key, value): ...  # ValueError


def test_validate_bake_accepts_web_encoded_grid():
    # pasangan tes "encodeBits matches server encode" di Task 6
    exp = walkable.Grid((0.0, 0.0), 0.1, 5, 3, np.zeros((3, 5), dtype=bool))
    g = navmesh.validate_bake(
        {
            "frame": "building",
            "units": "m",
            "cell_m": 0.1,
            "origin": [0.0, 0.0],
            "width": 5,
            "height": 3,
            "bits": "zQ4=",
        },
        exp,
    )
    assert g.cells.astype(int).tolist() == [[1, 0, 1, 1, 0], [0, 1, 1, 0, 1], [1, 1, 0, 0, 0]]


def test_islands_sorted_by_area(): ...  # grid_from_rows dua pulau 6 dan 2 sel -> [6, 2], center pulau besar benar


def test_glb_bounds_reads_position_minmax(): ...  # GLB sintetis 1 segitiga dibuat di tes
def test_glb_bounds_rejects_node_transform(): ...
def test_coverage_maps_axes(): ...  # kamera G (1, 2, 1.3) masuk kotak GLB min (0,0,-3) max (2,2,0) -> 1.0
```

- [ ] **Step 2: Jalankan** `uv run pytest tests/test_navmesh.py -q`. Expected: FAIL (modul belum ada).
- [ ] **Step 3: Implementasi** sesuai interface; `plan_bounds` adalah ekstraksi tanpa perubahan perilaku.
- [ ] **Step 4: Jalankan ulang + `tests/test_area_api.py`.** Expected: semua lulus (refaktor tidak mengubah apa pun).
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(server): validasi bake, pulau, dan bounds mesh`

---

### Task 3: Impor mesh lewat CLI

**Files:**
- Modify: `server/manage.py` (subperintah `mesh import`)
- Test: `tests/test_manage_mesh.py`

**Interfaces:**
- Consumes: `navmesh.glb_bounds`, `navmesh.coverage`, `navmesh.mesh_path`, `navmesh.file_sha256`.
- Produces: `python -m server.manage mesh import --version <map_version.id> <path.glb>`. Menyalin berkas ke
  `navmesh.mesh_path(v.path)` lewat berkas sementara lalu `os.replace`, mencetak `sha256` dan `coverage`. Pusat kamera G
  dihitung ringan tanpa memuat Localizer (revisi 29 Nov): penyelarasan dari `alignment.version_alignment(session, v,
  navgraph.maps_root())` (sumber yang sama dengan Localizer: baris database dulu, lalu `align.json`), pusat kamera model
  dari `quick_align.load_model(run_dir(Path(v.path)) / "sfm")`, lalu `floorplan.to_building(...,
  align["meter_from_model"])`. Menolak dengan `SystemExit(pesan)` seperti `_quick_align` (kode keluar bukan 0, berkas
  tujuan tidak berubah) bila versi tidak ada, versi belum selaras, GLB tidak valid, atau `coverage < 0.95`. Dijalankan di
  container worker karena container api memasang `/maps` hanya-baca.

- [ ] **Step 1: Tulis tes** dengan GLB sintetis, `alignment.version_alignment` dan `quick_align.load_model`
  di-monkeypatch (pola fixture `cli_db` di `tests/test_manage_building.py`): `test_mesh_import_copies_and_reports`,
  `test_mesh_import_rejects_low_coverage` (berkas lama tetap), `test_mesh_import_rejects_unaligned_version`.
- [ ] **Step 2: Jalankan.** Expected: FAIL (`invalid choice: 'mesh'`).
- [ ] **Step 3: Implementasi** subperintah, ikuti gaya `building` subparser yang ada.
- [ ] **Step 4: Jalankan ulang.** Expected: 3 passed; cek global.
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(server): impor mesh per versi peta`

---

### Task 4: API objek, pengaturan, mesh, check, dan bake

**Files:**
- Create: `server/nav_api.py` (router baru), daftarkan di `server/app.py` di samping `area_api.router`
- Test: `tests/test_nav_api.py`

**Interfaces:**
- Consumes: `area_api._aligned`, `area_api._write`, `area_api.plan_bounds`, `area_api._rooms`, `walkable.room_warnings`,
  semua fungsi `navmesh`.
- Produces (semua di bawah `/api/areas/{area_id}`; bentuk objek JSON: `{"id", "name", "shape", "role", "occluder",
  "center": [x, y, z], "size": [sx, sy, sz], "yaw_deg"}`):
  - `GET /nav-objects` -> `{"objects": [...], "revision": int}`
  - `POST /nav-objects` body objek tanpa `id` + `"revision"` -> 201 `{"object", "revision"}`
  - `PATCH /nav-objects/{oid}` body sebagian + `"revision"` -> `{"object", "revision"}`
  - `DELETE /nav-objects/{oid}?revision=N` -> `{"revision"}`
  - `GET /nav-settings` -> `{"source", "revision", "floor_z_override", "params": {agent_radius_m, agent_height_m,
    step_height_m, max_slope_deg, cell_height_m}, "grid": {origin, cell_m, width, height}, "mesh": {"available": bool,
    "sha256": str | None}}`
  - `PATCH /nav-settings` body `{"revision", "source"?, "floor_z_override"?, "params"?}` -> sama dengan GET
  - `GET /mesh.glb` -> berkas mesh versi aktif, header `X-Mesh-Sha256`; 404 bila tidak ada. Sha di-cache per
    `(path, mtime)`.
  - `POST /walkable/check` body `{"grid"}` -> `{"warnings": [...], "islands": [...]}`, tanpa menyimpan
  - `PUT /bake` body `{"grid", "revision", "mesh_sha256", "settings", "recast_version", "floor_z"}` -> `{"baked_at",
    "warnings", "islands"}`
  - Setiap tulis objek atau pengaturan menaikkan `AreaNav.nav_revision` satu. Revisi tidak cocok -> 409
    `"stale revision"`. Validasi objek -> 422: `shape`/`role` di luar daftar, ukuran <= 0 atau tidak hingga, `sz` bukan
    0 untuk `plane`, `yaw_deg` di luar -360..360, `role == "walkable"` hanya untuk `plane`, `role` `obstacle`/`no_walk`/
    `ignore` hanya untuk `box`. `PUT /bake` 409 bila `mesh_sha256` beda dengan mesh aktif, 422 dari
    `validate_bake`.

- [ ] **Step 1: Tulis tes** (fixture `client` meniru `tests/test_area_api.py`, tulis `mesh.glb` sintetis ke folder versi):
  `test_nav_objects_crud_bumps_revision`, `test_stale_revision_conflicts` (dua klien, revisi lama -> 409, objek tidak
  berubah), `test_nav_object_rejects_invalid` (parametrize semua aturan 422 di atas), `test_non_admin_cannot_write`,
  `test_settings_defaults_and_grid` (grid sama dengan `navmesh.expected_grid(plan_bounds(...))`),
  `test_mesh_served_with_sha`, `test_mesh_missing_404`, `test_check_matches_room_warnings`,
  `test_bake_saved_and_rejects_wrong_mesh_sha`, `test_unaligned_area_409` (semua GET).
- [ ] **Step 2: Jalankan** `uv run pytest tests/test_nav_api.py -q`. Expected: FAIL (404 semua rute).
- [ ] **Step 3: Implementasi router.**
- [ ] **Step 4: Jalankan ulang.** Expected: semua lulus; cek global.
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(server): API editor navigasi 3D`

---

### Task 5: Sumber walkable `mesh` di rute uji dan terbit

**Files:**
- Modify: `server/area_api.py` (`get_walkable`, `route`, `publish_graph`)
- Test: tambahkan ke `tests/test_nav_api.py`

**Interfaces:**
- Consumes: `NavBake`, `AreaNav`, `navmesh.mesh_path`, `navmesh.file_sha256`.
- Produces: fungsi `area_api.active_grid(s, area_id, loc) -> walkable.Grid`: bila sumber `scan`, perilaku `_grid` lama;
  bila `mesh`, `walkable.decode(NavBake.grid)`, dengan `HTTPException(409, "bake is stale: bake again")` bila draf
  tidak ada, `nav_revision` draf lebih kecil dari `AreaNav.nav_revision`, atau `mesh_sha256` draf beda dengan mesh
  aktif. `get_walkable` menambah `"source"` dan `"revision"`; `route` dan `publish_graph` memakai `active_grid`.
  `graph` jalur scan tetap dibangun seperti sekarang.
- Revisi 29 Nov (sebelum tiket Task 5): (a) pencarian mesh versi yang dilayani dan cache SHA dipindah dari `nav_api`
  ke `area_api` (`active_mesh`, `mesh_sha`, `expected_grid` yang melempar 409), supaya ketergantungan tetap satu arah
  `nav_api -> area_api`; (b) draf juga basi bila geometri gridnya beda dengan grid yang diharapkan sekarang
  (penyelarasan berubah); (c) `get_walkable` tidak pernah 409 karena basi: ia menambah `"bake_state"`
  (`"fresh"`, `"stale"`, `"missing"`, atau `null` untuk sumber `scan`) dan menyajikan grid draf terakhir, atau grid
  kosong bila belum ada; (d) `_bump_revision` mengubah bentrok insert baris pertama (`IntegrityError`) menjadi 409.

- [ ] **Step 1: Tulis tes:** `test_publish_uses_bake_when_source_mesh` (grid terbit = draf, `graph` tetap ada),
  `test_publish_rejects_stale_bake_after_object_change`, `test_publish_rejects_bake_for_other_mesh` (ganti isi
  `mesh.glb` setelah bake -> 409), `test_scan_source_unchanged` (hasil sama persis dengan sebelum task ini),
  `test_route_uses_bake`.
- [ ] **Step 2: Jalankan.** Expected: FAIL pada empat tes pertama.
- [ ] **Step 3: Implementasi** `active_grid` dan ganti pemanggil `_grid` di tiga endpoint.
- [ ] **Step 4: Jalankan** pytest penuh. Expected: semua lulus, termasuk `tests/test_area_api.py` dan tes navgraph.
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(server): terbitkan walkable dari bake mesh`

---

### Task 6: Geometri bake murni di web (tanpa WASM)

**Files:**
- Create: `web/lib/navbake/types.ts`, `geometry.ts`, `glb.ts`, `floor.ts`
- Modify: `web/lib/walkable.ts` (tambah `encodeBits`)
- Test: `web/lib/navbake/geometry.test.ts`, `glb.test.ts`, `floor.test.ts`, `web/lib/walkable.test.ts`

**Interfaces:**
- Produces:
  - `types.ts`: `type Vec3 = [number, number, number]`; `type NavObjectData = { id: number; name: string; shape:
    "plane" | "box"; role: "walkable" | "obstacle" | "no_walk" | "ignore" | "none"; occluder: boolean; center: Vec3;
    size: Vec3; yaw_deg: number }`; `type NavParams = { agent_radius_m; agent_height_m; step_height_m; max_slope_deg;
    cell_height_m }` (semua `number`); `type GridGeom = { origin: [number, number]; cell_m: number; width: number;
    height: number }`.
  - `geometry.ts`: `gToRecast(p: Vec3): Vec3` = `[x, z, -y]`; `boxCornersXY(o: NavObjectData): [number, number][]`
    (empat sudut di G, yaw berlawanan jarum jam dilihat dari +z, urut berlawanan jarum jam);
    `planeTriangles(o: NavObjectData): { verts: number[]; tris: number[] }` (frame Recast, dua segitiga menghadap atas);
    `dropIgnored(positionsG: Float32Array, indices: Uint32Array, ignores: NavObjectData[]): Uint32Array` (buang segitiga
    yang centroid-nya di dalam kotak ignore, termasuk rentang tinggi `cz +- sz/2`);
    `recastBounds(grid: GridGeom, zMinG: number, zMaxG: number): { bmin: Vec3; bmax: Vec3 }`;
    `cellToRowCol(cx: number, cz: number, grid: GridGeom): [number, number]`.
  - `glb.ts`: `glbTriangles(buf: ArrayBuffer): { positionsG: Float32Array; indices: Uint32Array }` (gabung semua
    primitive, posisi GLB `(x, y, z)` dikonversi ke G `(x, -z, y)`, indeks u16/u32, tolak transform node non-identitas).
  - `floor.ts`: `estimateFloorZ(positionsG: Float32Array, indices: Uint32Array, cameraZ: number[], maxSlopeDeg: number,
    phoneHeightM = 1.3): number | null` (spec 6.3 butir 8 revisi: histogram 1 cm z centroid segitiga hampir horizontal,
    berbobot luas, dalam `h0 +- 0,5`; `null` bila tidak ada segitiga dalam jendela). Acuan nyata: T640.glb 12b memberi
    -0,2435 (`D:/spike-lapangan/editor-bake-spike/`, skrip pembanding `floorz_mesh_claude.py`).
  - `walkable.ts`: `encodeBits(cells: Uint8Array): string` (kebalikan `decodeBits`, satu nilai 0/1 per sel).

Pemetaan Recast ke grid (keputusan, bukan diturunkan dari signature): `bmin = [origin_x, zMinG, -(origin_y + height *
cell_m)]`, `cs = cell_m`. Kolom Recast `(cx, cz)` berpusat di G `x = origin_x + (cx + 0.5) * cs`,
`y = origin_y + (height - cz - 0.5) * cs`, sehingga `col = cx`, `row = height - 1 - cz`.

- [ ] **Step 1: Tulis tes:**

```ts
test("gToRecast matches splatAxes", () => assert.deepEqual(gToRecast([1, 2, 3]), [1, 3, -2]));
test("cellToRowCol flips rows", () => {
  const g = { origin: [0, 0] as [number, number], cell_m: 0.1, width: 100, height: 60 };
  assert.deepEqual(cellToRowCol(75, 60 - 1 - 45, g), [45, 75]);
});
test("boxCornersXY yaw 90", () => { /* kotak 2x1 di (0,0) yaw 90 -> sudut (+-0.5, +-1) */ });
test("dropIgnored removes floating shard only", () => { /* segitiga lantai tetap, segitiga z=1.2 di dalam kotak hilang */ });
test("glbTriangles converts to G", () => { /* GLB sintetis: titik GLB (1, 3, -2) -> G (1, 2, 3) */ });
test("estimateFloorZ finds v3 floor", () => {
  // kamera z 1.30; lantai 20 m2 di z -0.246, atap meja 2 m2 di z 0.45, dinding vertikal -> -0.245 (pusat bin 1 cm)
});
test("estimateFloorZ ignores steep and out-of-window triangles", () => { /* hanya dinding dan plafon 2.5 m -> null */ });
test("encodeBits round-trips decodeBits", () => { /* 13 sel acak */ });
test("encodeBits matches server encode", () => {
  // baris 0 (y terendah) = 1 0 1 1 0, baris 1 = 0 1 1 0 1, baris 2 = 1 1 0 0 0; nilai dari walkable.encode Python
  assert.equal(encodeBits(Uint8Array.from([1,0,1,1,0, 0,1,1,0,1, 1,1,0,0,0])), "zQ4=");
});
```

- [ ] **Step 2: Jalankan** `cd web && node --test lib/navbake/ lib/walkable.test.ts`. Expected: FAIL (modul belum ada).
- [ ] **Step 3: Implementasi** sesuai interface (impor relatif dengan ekstensi `.ts`, seperti `buildings.test.ts`).
- [ ] **Step 4: Jalankan ulang.** Expected: semua lulus; `npm run build` lulus.
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(web): geometri dan parser GLB untuk bake walkable`

---

### Task 7: Bake Recast di web

**Files:**
- Modify: `web/package.json`, `web/package-lock.json` (`"@recast-navigation/core": "0.44.0"`)
- Create: `web/lib/navbake/bake.ts`, `web/lib/navbake/worker.ts`
- Test: `web/lib/navbake/bake.test.ts`

**Interfaces:**
- Consumes: semua fungsi Task 6; nama import dan helper array Recast dari HASIL.md Task 0.
- Produces:
  - `type BakeInput = { positionsG: Float32Array; indices: Uint32Array; objects: NavObjectData[]; grid: GridGeom;
    params: NavParams; floorZ: number | null; cameraZ: number[] }`.
  - `type BakeOutput = { grid: { frame: "building"; units: "m"; cell_m: number; origin: [number, number]; width: number;
    height: number; bits: string }; floorZ: number; ms: number; recastVersion: string }`.
  - `bakeWalkable(input: BakeInput): Promise<BakeOutput>` mengikuti urutan spec 6.3 butir 1 sampai 10: `dropIgnored`,
    `markWalkableTriangles` (max slope) untuk mesh, area walkable untuk segitiga Plane, `createHeightfield` dengan
    `recastBounds`, `rasterizeTriangles`, tiga filter, `buildCompactHeightfield`, `markConvexPolyArea` area 0 untuk
    `obstacle` dan `no_walk` (`hmin/hmax` = `cz -+ sz/2` di frame Recast), `erodeWalkableArea` (radius dalam sel =
    `ceil(agent_radius_m / cell_m)`), `floorZ ?? estimateFloorZ(positionsG, indices, cameraZ, max_slope_deg)` dihitung
    sebelum objek ditambahkan, baca sel dengan aturan lapisan lantai spec
    keputusan 5, `encodeBits`. Parameter Recast dalam satuan sel: `walkableHeight = ceil(agent_height_m /
    cell_height_m)`, `walkableClimb = floor(step_height_m / cell_height_m)`. Semua objek Recast dibebaskan di `finally`.
  - `worker.ts`: pesan masuk `BakeInput`, keluar `{ ok: true, out: BakeOutput } | { ok: false, error: string }`; satu
    bake berjalan, permintaan baru menggantikan yang menunggu.
- Revisi 30 Nov (sebelum tiket Task 7): (a) `web/tsconfig.json` mendapat `"allowImportingTsExtensions": true`
  (sah karena `noEmit`), modul `navbake` saling impor dengan ekstensi `.ts`, dan baris `@ts-expect-error Node's type
  stripping ...` di semua tes web dihapus karena menjadi direktif yang tidak terpakai; (b) batas atas lapisan lantai
  ditambah satu cell height (spec keputusan 5 revisi 30 Nov); (c) segitiga Plane digabung ke larik mesh sebelum
  `markWalkableTriangles` (Plane selalu horizontal, jadi lolos kemiringan); (d) `RECAST_VERSION` adalah konstanta di
  `bake.ts` yang dijaga tes agar sama dengan versi di `web/package.json`; (e) `floorZ` dihitung dari segitiga mesh
  setelah `dropIgnored`, sebelum Plane; bila `null`, `bakeWalkable` melempar `Error("floor not found")`.

- [ ] **Step 1: Tulis tes** (fixture mesh sintetis dibuat di tes, lantai 10 x 6 m di z=0, grid origin (0,0) cell 0,10):
  `axis: box at (7.5, 4.5) blocks row 45 col 75 only` (angka Task 0 Step 1),
  `table top is not walkable and blocks floor below` (meja padat 1 x 1 m, puncak 0,75 m),
  `tall obstacle object blocks floor` (objek `obstacle` 1 x 1 x 2 m, semua sel di bawahnya 0),
  `plane bridges a floor gap` (celah 0,6 m memisah dua pulau; dengan Plane di celah, `islands` = 1),
  `no_walk zone cuts` (objek `no_walk`, sel di dalam dan dalam radius agen 0),
  `ignore removes floating shard` (lempeng 1 x 1 m di z 1,2: tanpa ignore sel di bawahnya 0, dengan ignore 1),
  `bake uses coarse cell size` (grid `cell_m` 0,2: `out.grid.cell_m === 0.2`, kotak memblok sel yang benar),
  `cells without geometry stay blocked` (grid 2 m lebih lebar dari lantai: sel di luar lantai 0).
- [ ] **Step 2: Jalankan** `cd web && node --test lib/navbake/bake.test.ts`. Expected: FAIL (modul belum ada).
- [ ] **Step 3: Pasang dependensi** (`npm install --save-exact @recast-navigation/core@0.44.0`) dan implementasi.
- [ ] **Step 4: Jalankan ulang + `npm run build`.** Expected: 8 tes lulus, build lulus (WASM terbundel untuk Worker).
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(web): bake walkable dengan Recast`

---

### Task 8: Lapisan data editor (API klien dan undo)

**Files:**
- Modify: `web/lib/api.ts` (tipe dan `navApi`)
- Create: `web/lib/navbake/commands.ts`
- Test: `web/lib/navbake/commands.test.ts`

**Interfaces:**
- Consumes: endpoint Task 4 dan 5.
- Produces:
  - `api.ts`: `type NavSettings` (bentuk `GET /nav-settings`), `navApi = { objects(id), addObject(id, o, revision),
    editObject(id, oid, patch, revision), deleteObject(id, oid, revision), settings(id), editSettings(id, patch),
    meshUrl(id): string, check(id, grid), saveBake(id, body) }`, semua lewat `call` yang ada. `WalkableData` mendapat
    `source: "scan" | "mesh"` dan `revision: number`.
  - `commands.ts`: `type Command = { label: string; apply(): Promise<void>; revert(): Promise<void> }`;
    `class CommandStack { do(c: Command): Promise<void>; undo(): Promise<boolean>; redo(): Promise<boolean>;
    canUndo: boolean; canRedo: boolean }`. `do` mengosongkan tumpukan redo; galat dari `apply`/`revert` tidak mengubah
    tumpukan dan dilempar ke pemanggil.
- Revisi 30 Nov (sebelum tiket Task 8): undo atas objek server punya dua jebakan yang tidak ditangani tumpukan generik:
  (1) setiap penulisan butuh revisi terbaru, bukan revisi saat perintah dibuat; (2) undo "hapus" membuat objek baru
  dengan id server BARU, sehingga redo atau undo lain yang memegang id lama gagal. Karena itu `commands.ts` juga memuat
  `NavStore` (satu pemilik state objek di klien: `revision` dan `objects: Map<kunci klien, NavObjectData>`, dengan
  `NavObjectData.id` = id server terkini) dan tiga pabrik perintah `addObjectCmd`, `editObjectCmd`, `deleteObjectCmd`
  yang merujuk objek lewat kunci klien yang stabil dan selalu membaca `store.revision` saat dijalankan. Diuji dengan
  API palsu.

- [ ] **Step 1: Tulis tes** `do then undo reverts`, `redo cleared after new do`, `failed apply leaves stacks unchanged`,
  `undo on empty returns false`.
- [ ] **Step 2: Jalankan.** Expected: FAIL.
- [ ] **Step 3: Implementasi.**
- [ ] **Step 4: Jalankan ulang + `npm run build`.** Expected: lulus.
- [ ] **Step 5: Commit (atas izin Bagus):** `feat(web): klien API navigasi dan tumpukan undo`

---

### Task 9: Editor 3D

**Files:**
- Create: `web/components/editor3d/Editor3D.tsx` (tata letak dan state), `Viewport.tsx` (PlayCanvas: mesh, objek,
  gizmo, lapisan walkable, kamera Top/Iso, potong plafon, picking ke mesh), `Hierarchy.tsx`, `Inspector.tsx`,
  `ProblemsPanel.tsx`, `AddObjectMenu.tsx`, `PublishDialog.tsx`, `StatusBar.tsx`
- Modify: `web/app/area/page.tsx` (tab "3D" di samping editor 2D), `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`

**Interfaces:**
- Consumes: `navApi`, `areaApi` (ruangan, rute, terbit), `bakeWalkable` lewat `worker.ts`, `glbTriangles`,
  `CommandStack`, `splatAxes`, engine PlayCanvas yang sama dengan `SplatViewer.tsx`.
- Produces: komponen `Editor3D({ areaId }: { areaId: string })`.

Revisi 30 Nov: Task 9 dipecah tiga tiket, tiap tiket diverifikasi di browser sungguhan.
- **9a (fondasi, risiko teknis dulu):** `camera_z_median` di `GET /nav-settings`; server pengembangan lokal
  `spike/editor_dev_server.py` (FastAPI dengan `fake localizer` dari pusat kamera, SQLite sementara, mesh dari berkas,
  menyajikan `web/out`; hanya untuk pengembangan dan uji pakai, tidak pernah di production); `Editor3D` minimal
  (memuat pengaturan dan mesh, worker bake otomatis, lapisan walkable, kamera Top/Iso, potong plafon, status bar);
  tab "3D" di halaman area. Potong plafon tanpa shader: indeks segitiga tiap mesh instance disaring di CPU berdasarkan
  ketinggian centroid.
- **9b:** Hierarchy, Inspector, gizmo, menu preset, undo/redo lewat `NavStore`, ditambah (revisi 30 Nov setelah
  membaca kode 9a): aplikasi PlayCanvas dibuat sekali per mesh (hasil bake memperbarui tekstur walkable di tempat,
  bukan membuat ulang aplikasi), kontrol kamera orbit/geser/zoom (`CameraControls` seperti `SplatViewer`) dengan bingkai
  awal ke bounds mesh, picking titik dunia lewat `pc.Picker.getWorldPointAsync` (jatuh ke bidang `floorZ` bila tidak
  mengenai mesh), dan bake ulang otomatis setelah tiap perintah (dipindah dari 9c).
- **9c:** panel Masalah, POI di Hierarchy dan dipindah dengan gizmo (API ruangan), dialog Terbitkan, sumber
  `scan`/`mesh`, i18n lengkap. Revisi 30 Nov setelah membaca kode: (a) `walkable.room_warnings` hanya mengembalikan
  kalimat Inggris tanpa id ruangan, jadi panel Masalah tidak bisa memfokuskan POI dan tidak bisa diterjemahkan;
  tambah `walkable.room_issues(g, rooms) -> list[dict]` (`room_id`, `name`, `kind` `"far"`/`"disconnected"`,
  `distance_m`) sebagai satu pemilik, `room_warnings` diturunkan darinya dengan kalimat yang sama persis, dan
  `POST /walkable/check` menambah `room_issues`; (b) `/navgraph` membuka engine sendiri dari `DATABASE_URL`, jadi
  ringkasan Terbitkan memakai endpoint baru `GET /api/areas/{id}/nav-published` (`{ walkable, published_at }` lewat
  `uploads.DB`); (c) undo pindah POI lewat `moveRoomCmd` di `commands.ts` (tanpa revisi; API ruangan tidak punya
  revisi); (d) bingkai awal Iso dirapatkan ke bounds mesh.

Perilaku yang dikunci spec (bagian 8):
- Saat dibuka: muat `nav-settings`, `mesh.glb` (bila `mesh.available` false, tampilkan pesan "Area ini belum punya mesh"
  dan tidak ada tombol bake), objek, ruangan; bake otomatis; kirim hasil ke `/walkable/check`.
- CELAH yang ditemukan 30 Nov (tutup di awal Task 9): `bakeWalkable` butuh `cameraZ` untuk `estimateFloorZ`, tetapi
  belum ada endpoint yang menyajikan tinggi kamera (`GET /plan` hanya `trajectory` 2D). Tambah `"camera_z_median"` ke
  `GET /nav-settings` (median z pusat kamera G dari `area_api._scene(...)["cams"]`), dengan tes server; editor
  mengirim `cameraZ = [camera_z_median]`.
- Preset menu "+ Objek" di titik klik pada mesh: Tambal lantai (plane, `walkable`, 1 x 1 m di `floorZ`), Penghalang
  (box `obstacle` 1 x 1 x 2 m), Zona larangan (box `no_walk` 2 x 2 x 2 m), Abaikan serpihan (box `ignore` 1 x 1 x 1 m),
  Penutup oklusi (box `none` + `occluder`, label "tahap 2"). Nama otomatis `<preset> <n>`.
- Inspector: posisi, ukuran, yaw sebagai angka; peran navigasi sebagai radio sesuai aturan validasi Task 4; centang
  oklusi. Parameter bake di panel area, hanya radius agen terlihat, sisanya di "Lanjutan".
- Kamera Top (orthographic) dan Iso; slider potong plafon dengan default `floorZ + 2.3`; toggle visibilitas per
  lapisan (mesh, walkable, objek, POI) di Hierarchy.
- Gizmo default Move; Plane terkunci ke `floorZ`; rotasi hanya yaw; snap 0,10 m. Shortcut W, E, R, F, Ctrl+Z, Ctrl+Y,
  Ctrl+D, Delete, masing-masing juga tombol.
- Setiap perubahan lewat `CommandStack` (satu panggilan API), lalu bake ulang dengan debounce 300 ms (atau keputusan
  Task 0), lalu `/walkable/check`; status bar menunjukkan waktu bake dan jumlah perubahan draf.
- Panel Masalah: `warnings` dan pulau selain pulau terbesar dengan luas `>= 0.25` m2 (konstanta `HIDE_ISLAND_M2 = 0.25`
  di `editorLogic.ts`, dari celah histogram Task 0: pulau 12b 0,01 dan 0,10 m2 lalu kosong sampai 0,70 m2); klik
  memfokuskan kamera.
- Bake ulang penuh tiap perubahan dengan debounce 300 ms (Task 0: median bake 12b 114,5 ms di Node).
- Peran dibedakan dengan ikon dan pola, bukan warna saja.
- Terbitkan: dialog ringkasan (sel bertambah/berkurang dibanding `walkable` terbit, peringatan tersisa), lalu
  `PUT /bake` dan `publish-graph`; 409 ditampilkan apa adanya dengan saran muat ulang.
- Bila sumber area masih `scan`, editor menawarkan tombol "Pakai bake mesh" (`PATCH /nav-settings`).

- [ ] **Step 1: Bangun komponen** dengan memisah logika yang bisa dites (pemilihan preset, ringkasan terbit) ke fungsi
  murni di `web/lib/navbake/editorLogic.ts` beserta `editorLogic.test.ts`: `presetObject(kind, point, floorZ, n)`,
  `publishSummary(prevBits, nextBits, n)` -> `{ added, removed }`. Tes dulu, lalu komponen.
- [ ] **Step 2: Jalankan** `cd web && node --test lib/navbake/` dan `npm run build`. Expected: lulus.
- [ ] **Step 3: Verifikasi visual** di dev server dengan API lokal berisi area tes dan `mesh.glb` sintetis atau 12b
  (bila tersedia): buka tab 3D, tambah tiap preset, undo/redo, panel Masalah fokus, terbit. Ambil tangkapan layar untuk
  Bagus. Catat di laporan bila verifikasi hanya parsial.
- [ ] **Step 4: Commit (atas izin Bagus):** `feat(web): editor 3D area dengan bake walkable`

---

### Task 10: Protokol uji pakai

**Files:**
- Create: `docs/uji-pakai-editor-3d.md` (revisi 30 Nov: repo tidak punya folder `docs/field/`; dokumen lapangan
  yang ada, `docs/field-test-runbook.md`, langsung di `docs/`). Ditambah uji coba pilot oleh agen untuk memastikan
  skenario dan tugas bisa diselesaikan, dan kuesioner SUS dengan sumber terjemahan yang terverifikasi.

Isi: 3 sampai 5 peserta (campuran tim Unity dan non-Unity), tugas "sambungkan rute ke POI X" dan "tutup lorong staf",
lembar catat (waktu selesai, jumlah kesalahan, titik bingung, kutipan), kriteria kapan editor 2D boleh dipensiunkan
(diputuskan Bagus setelah hasil). Tanpa nama peserta di repo publik.

- [ ] **Step 1: Tulis dokumen.**
- [ ] **Step 2: Commit (atas izin Bagus):** `docs: protokol uji pakai editor 3D`

---

## Di luar plan ini

- Uji ujung ke ujung di ponsel menunggu v3 diterbitkan sebagai versi aktif (keputusan Bagus). Setelah itu: impor mesh
  12b ke versi v3 dengan Task 3, bake, terbit, navigasi di lantai 10.
- Offset lantai v3: `setup.json` v3 mencatat median z kamera 1,30 m dan lantai -0,246 m, jadi ponsel dipegang sekitar
  1,55 m di atas lantai, bukan 1,3 m yang diasumsikan penyelarasan. Dugaan kuat penyebab, belum diperiksa dampaknya ke
  konten AR. Tiket terpisah.
- Proyek 2 (pipeline mesh otomatis) dan proyek 3 (oklusi di ponsel).
