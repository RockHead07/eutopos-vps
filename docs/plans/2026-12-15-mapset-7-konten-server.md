# MapSet rencana 7: isi navigasi milik MapSet, sisi server (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Server menyimpan, memeriksa, menerbitkan, dan melayani lantai, POI, objek, dan area jalan sebagai milik MapSet.

**Architecture:** Modul baru `mapset_content.py` memuat validasi dan aturan murni, `mapset_content_api.py` memuat rute HTTP tipis. Publikasi adalah satu dokumen JSON lengkap, dan `/v2/nav` membacanya bila ada. MapSet tanpa lantai tidak menyentuh jalur baru sama sekali.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, Alembic, NumPy, pytest. SQLite di tes, PostgreSQL di produksi.

**Spec:** `docs/specs/2026-12-15-mapset-konten-gedung-design.md` bagian 2 sampai 6 dan 8.

## Global Constraints

- MapSet tanpa lantai: semua endpoint yang ada menjawab persis seperti sekarang. Fixture `tests/fixtures/nav_v2_response.json` tidak berubah.
- Kerangka isi MapSet adalah M. `Pose4` memetakan G anggota ke M.
- Migrasi `0013` hanya menambah tabel dan kolom. Tidak mengubah atau menghapus data lama.
- `SAME_FLOOR_M` 1,0 m. `CELL_M` 0,10, `COARSE_CELL_M` 0,20, `MAX_CELLS` 1.000.000, dari `server/walkable.py`.
- Penggabungan POI kembar saat pemindahan: nama sama tanpa membedakan huruf besar, selantai, dan berjarak paling besar 1,0 m.
- Disimpan 20 publikasi terakhir per MapSet.
- Semua tulisan: admin, `application/json`, dan `revision` yang cocok. 409 `stale revision` bila tidak.
- Tes lama tidak diubah. Tanpa dependensi baru. Tanpa perubahan di `web/`.
- Komentar berbahasa Indonesia tanpa em dash. Berkas CRLF tetap CRLF. Data uji sintetis. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Pose atau mesh berganti di antara hitungan browser dan tombol Terbitkan: terbit ditolak, terbitan lama tetap dilayani. Tes di Task 4.
2. Dua tulisan dengan `revision` sama: satu berhasil, satu 409, tanpa perubahan separuh. Tes di Task 3.
3. Satu perubahan tidak sah di tengah daftar `ops`: seluruh daftar dibatalkan dan `revision` tetap. Tes di Task 3.
4. Anggota dikeluarkan setelah terbit: `/v2/nav` tetap 200 dan area jalan terbitan tetap utuh. Tes di Task 5.
5. Isi lama rusak saat pemindahan (koordinat tidak berhingga, nama kembar berjauhan): pemindahan tetap selesai dan melaporkannya. Tes di Task 2.

---

### Task 1: Skema dan validasi

**Files:**
- Create: `server/migrations/versions/0013_map_set_content.py`, `server/mapset_content.py`
- Modify: `server/db.py`
- Test: `tests/test_mapset_content.py`, `tests/test_mapset_db.py` (tambah)

**Interfaces:**
- Produces di `db.py`: `MapSetFloor`, `MapSetPoi`, `MapSetObject`, `MapSetPublication`, `MapSet.content_revision: int = 0`, `MapSetEntry.floor_id: str | None`. Kolom sesuai spec bagian 4. Objek memakai nama kolom `NavObject` (`cx`, `cy`, `cz`, `sx`, `sy`, `sz`, `yaw_deg`).
- Produces di `mapset_content.py`:

```python
CATEGORIES: frozenset[str]  # 12 nilai di spec bagian 4
KEEP_PUBLICATIONS = 20


def clean_id(value) -> str: ...  # uuid kanonik huruf kecil, selain itu ValueError
def clean_floor(
    value: dict,
) -> dict: ...  # name 1..80, order_index int, floor_z berhingga atau None
def clean_poi(value: dict) -> dict: ...  # floor_id, name, category (bawaan "other"), aliases, x, y
def clean_object(value: dict) -> dict: ...  # floor_id ditambah aturan _validate_object_fields
def decode_floor_grid(payload) -> walkable.Grid: ...  # ValueError bila tidak sah
```

- [ ] **Step 1: Tulis tes yang gagal.**
  - `clean_poi`: nama dipangkas, 81 karakter ditolak, kategori di luar daftar ditolak, 11 nama lain ditolak, nama lain kembar dan kosong dibuang, `x` tidak berhingga ditolak termasuk `10**400`.
  - `clean_object`: aturan yang sama dengan API objek area. Pakai ulang fungsi validasinya, jangan ditulis ulang.
  - `decode_floor_grid`: menerima hasil `walkable.encode`. Menolak `cell_m` selain 0,1 dan 0,2, ukuran nol, lebih dari `MAX_CELLS`, `origin` kurang dari dua angka, panjang `bits` salah, dan bit sisa di byte terakhir yang tidak nol.
  - Migrasi: naik dari `0012` dengan satu MapSet berisi dua anggota mempertahankan semua baris, `content_revision` 0, `floor_id` null. Dua publikasi aktif untuk satu MapSet ditolak database.
- [ ] **Step 2:** `uv run pytest tests/test_mapset_content.py tests/test_mapset_db.py -q` gagal karena modul dan kolom belum ada.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Tes lulus.
- [ ] **Step 5: Commit** `feat(mapset): skema isi navigasi milik MapSet`

### Task 2: Baca isi dan siapkan dari data lama

**Files:**
- Create: `server/mapset_content_api.py`, `tests/test_mapset_content_api.py`
- Modify: `server/app.py` (pasang router), `server/mapset_content.py`

**Interfaces:**
- Consumes: `mapset_serving.plan_group`, `mapset_grid.group_floors`, `Pose4.apply`, `area_api.version_mesh`, `area_api.mesh_sha`.
- Produces:

```python
def is_managed(s: Session, map_set_id: int) -> bool: ...  # punya minimal satu lantai
def import_entry(s, entry, pose: Pose4, floor: MapSetFloor, user: str) -> dict: ...


# {"pois": int, "objects": int, "merged": [nama], "renamed": [{"from","to"}], "skipped": [{"name","reason"}]}
```

- `GET /api/map-sets/{id}/content`:

```json
{"managed": true, "revision": 3, "params": {"agent_radius_m": 0.2}, "floors": [], "pois": [], "objects": [],
 "members": [{"entry_id": 1, "area_id": "a", "label": "A", "floor_id": "…", "pose": {}, "pose_id": 1, "version_id": 1,
              "mesh_sha256": "…", "floor_z": 0.0, "usable": true, "reason": null}],
 "publications": [{"id": 5, "content_revision": 2, "active": true, "published_by": "…", "published_at": "…"}],
 "setup": null}
```

`params` adalah lima parameter bawaan `AreaNav`. `floor_z` anggota dalam M, null bila belum pernah dihitung. Objek memakai bentuk `center`, `size`, `yaw_deg` seperti `_obj_dict`. Bila belum terkelola, `setup` berisi `{"floors": [{"name", "entry_ids", "floor_z"}], "unplaced": [entry_id], "counts": {"pois", "objects"}, "published": {"floors", "pois", "objects"}}`.

- `POST /content/setup` dengan `{"revision": 0, "floors": [{"id", "name", "order_index", "entry_ids"}]}` mengembalikan isi lengkap ditambah `"import"`, hasil `import_entry` per anggota.

- [ ] **Step 1: Tulis tes yang gagal.** Fixture dua anggota selantai (satu berputar 90 derajat, `tx` 4) dan satu di lantai lain:
  - `GET` sebelum disiapkan: `managed` salah, `setup` mengusulkan dua lantai terendah dulu, anggota tanpa bake masuk `unplaced`, dan tidak ada yang tertulis di database.
  - `setup` memindahkan ruangan dan objek ke titik M yang sama: ruangan `(3.55, 0.45)` milik anggota berputar menjadi `(3.55, 3.55)`, yaw objek bertambah 90, dinormalkan ke -180 sampai 180.
  - POI "Lift" di dua anggota berjarak 0,6 m menjadi satu. Berjarak 5 m: keduanya ada, yang kedua menjadi "Lift 2" dan tercatat di `renamed`.
  - Ruangan dengan koordinat tidak berhingga tercatat di `skipped`, sisanya tetap pindah.
  - Baris lama di `room`, `nav_object`, dan `published_graph` tidak berubah.
  - `setup` kedua 409 `content already set up`. `entry_ids` kembar atau milik MapSet lain 422. Non-admin 403. Anggota berpose basi boleh dipasang ke lantai, isinya tidak dipindahkan dan tercatat di `skipped`.
- [ ] **Step 2:** Jalankan, gagal dengan 404.
- [ ] **Step 3:** Implementasi dalam satu transaksi.
- [ ] **Step 4:** Tes lulus.
- [ ] **Step 5: Commit** `feat(mapset): siapkan isi MapSet dari data per peta`

### Task 3: Perubahan atomik

**Files:**
- Modify: `server/mapset_content.py`, `server/mapset_content_api.py`
- Test: `tests/test_mapset_content_api.py`

**Interfaces:**
- `POST /content/ops`: `{"revision": 3, "ops": [...]}`, 1 sampai 200 perubahan, mengembalikan `{"revision": 4}`. Bentuk tiap perubahan:

```json
{"op": "put", "kind": "poi", "id": "…", "value": {}}
{"op": "delete", "kind": "object", "id": "…"}
{"op": "assign", "entry_id": 3, "floor_id": "…", "import_content": true}
```

- `put` membuat atau mengganti seluruh nilai. `assign` dengan `floor_id: null` melepas peta dari lantai. `import_content` hanya berlaku bila `floor_id` sebelumnya null.

- [ ] **Step 1: Tulis tes yang gagal.**
  - `put` baru, `put` pengganti, `delete`, lalu `put` lagi dengan `id` yang sama berhasil. Satu permintaan menaikkan `revision` tepat satu.
  - Daftar berisi POI sah lalu POI berkategori salah: 422 menyebut indeks perubahan, POI pertama tidak tersimpan, `revision` tetap.
  - `revision` lama: 409 `stale revision`. Dua sesi database dengan `revision` yang sama: tepat satu berhasil.
  - Nama POI kembar selantai 409, di lantai lain boleh. Menukar nama dua POI dalam satu permintaan berhasil.
  - Menghapus lantai yang masih berisi POI, objek, atau anggota 409. Lantai terakhir 409. `id` milik MapSet lain 404. MapSet belum terkelola 409.
- [ ] **Step 2:** Jalankan, gagal.
- [ ] **Step 3:** Implementasi. Kunci `revision` dengan UPDATE bersyarat seperti `install_pose`. Keunikan nama diperiksa setelah semua perubahan diterapkan.
- [ ] **Step 4:** Tes lulus.
- [ ] **Step 5: Commit** `feat(mapset): suntingan isi MapSet yang atomik`

### Task 4: Periksa, terbitkan, pulihkan

**Files:**
- Modify: `server/mapset_content.py`, `server/mapset_content_api.py`
- Test: `tests/test_mapset_content_api.py`

**Interfaces:**
- Badan `check` dan `publish`:

```json
{"revision": 4, "floors": [{"floor_id": "…", "floor_z": 0.0, "grid": {},
  "members": [{"entry_id": 1, "version_id": 1, "pose_id": 1, "mesh_sha256": "…", "floor_z": 0.0}]}]}
```

`floor_z` keduanya dalam M.

- Produces:

```python
def content_issues(
    floors, pois, members
) -> tuple[list[dict], list[dict]]: ...  # (blocking, warnings)
def publication_payload(floors, pois, objects) -> dict: ...
```

`payload`: `{"floors": [{"id", "name", "order_index", "floor_z", "walkable": {grid ditambah "targets"}, "issues", "ignores"}], "members": {"<entry_id>": {"floor_id", "floor_z"}}}`. `ignores` adalah kotak `ignore` dalam M.

- `check` mengembalikan `{"blocking", "warnings"}`. `publish` mengembalikan `{"publication", "warnings"}`, atau 409 `{"detail": "content cannot be published", "blocking": [...]}`. `revert` menerima `{"publication_id"}`. `DELETE /content` mengembalikan 204.

- [ ] **Step 1: Tulis tes yang gagal.**
  - Terbit pertama menyimpan dan mengaktifkan. Terbit kedua mengganti yang aktif. Terbit ke-21 membuang yang tertua, tidak pernah yang aktif.
  - `version_id`, `pose_id`, atau `mesh_sha256` yang tidak cocok 409 `map inputs changed`. Anggota terpakai yang tidak disertakan juga 409. Keduanya tidak mengubah publikasi aktif.
  - Grid tidak sah 422. Lantai beranggota tanpa sel yang bisa dilalui masuk `blocking` dengan `kind: "no_walkable"`. Lantai tanpa anggota masuk `warnings` `empty_floor` dan boleh tanpa grid.
  - Peringatan: `island`, `target_far`, `target_disconnected` (pakai `mapset_grid.floor_issues`), `member_skipped` beserta alasannya, `member_unplaced`. Terbit tetap berhasil.
  - `check` tidak menulis. `revert` ke terbitan lama mengaktifkannya dan tidak mengubah `revision` atau draf. `revert` ke terbitan MapSet lain 404.
  - `DELETE` menghapus lantai, POI, objek, dan publikasi, mengosongkan `floor_id`, dan mempertahankan isi per area. Non-admin 403.
- [ ] **Step 2:** Jalankan, gagal.
- [ ] **Step 3:** Implementasi. Masukan diperiksa ulang di dalam transaksi terbit.
- [ ] **Step 4:** Tes lulus.
- [ ] **Step 5: Commit** `feat(mapset): terbitkan dan pulihkan isi MapSet`

### Task 5: Layani pengunjung dari publikasi

**Files:**
- Modify: `server/mapset_nav.py`, `server/occluder.py`, `docs/contract.md`
- Test: `tests/test_mapset_nav.py` (tambah), `tests/fixtures/nav_v2_managed_response.json` (baru)

**Interfaces:**
- Produces: `def active_publication(s: Session, slug_or_id) -> MapSetPublication | None`, dan `occluder.occluder_in_set(s, path, pose: Pose4, floor_z_m: float, ignores: list[dict])` yang memakai cache yang sama dengan `occluder_for_mesh`.

- [ ] **Step 1: Tulis tes yang gagal.**
  - Sudah disiapkan tetapi belum terbit: badan dan ETag `/v2/nav` sama persis dengan sebelum disiapkan.
  - Sesudah terbit: lantai berurut `order_index`, `floor_id` uuid, `label` nama lantai, grid dan `targets` dari publikasi, `area_id` tiap tujuan `null`, `members[].floor_id` dan `floor_z` dari publikasi. Bandingkan dengan fixture baru.
  - Suntingan setelah terbit tidak mengubah `/v2/nav`. `revert` mengubah isi dan ETag-nya.
  - Anggota yang dikeluarkan setelah terbit: 200, grid sama, `members` tanpa anggota itu.
  - Kotak `ignore` di M yang meliputi mesh anggota berputar membuang segitiga yang benar di `/v2/occluder.bin` anggota itu, dan menyunting draf tidak mengubahnya.
  - `/navgraph` dan `/occluder.bin` v1 sama persis sebelum dan sesudah terbit.
- [ ] **Step 2:** Jalankan, gagal.
- [ ] **Step 3:** Implementasi, lalu perbarui bagian MapSet v2 di `docs/contract.md`.
- [ ] **Step 4:** Tes lulus.
- [ ] **Step 5: Commit** `feat(mapset): /v2/nav melayani terbitan MapSet`

### Task 6: Satu sumber dan siklus hidup

**Files:**
- Modify: `server/area_api.py`, `server/nav_api.py`, `server/mapset_api.py`, `deploy/README.md`
- Test: `tests/test_mapset_guards.py` (tambah)

**Interfaces:**
- Produces: `def require_unmanaged(s: Session, area_id: str) -> None` di `mapset_content.py`, 409 `content is managed by the map set` bila anggota area itu punya `floor_id`.

- [ ] **Step 1: Tulis tes yang gagal.** Setelah `setup`, sembilan tulisan ini 409: tambah, ubah, hapus ruangan. Tambah, ubah, hapus objek. `PATCH nav-settings`, `PUT bake`, `publish-graph`. Semua bacaannya tetap 200. Area di luar MapSet dan anggota tanpa lantai tidak terpengaruh. Setelah `DELETE /content`, semuanya bisa ditulis lagi. Menghapus anggota atau MapSet terkelola tidak meninggalkan baris isi yatim, dan `DELETE` MapSet menghapus publikasinya.
- [ ] **Step 2:** Jalankan, gagal.
- [ ] **Step 3:** Implementasi. `GET /api/map-sets/{id}` dan `GET /api/areas/{id}/map-set` mendapat `managed` dan `floor_id`.
- [ ] **Step 4:** Seluruh suite, `uv run ruff check .`, dan `uv run ruff format --check .` lulus.
- [ ] **Step 5:** Tambahkan ke `deploy/README.md`: menyiapkan isi MapSet tidak mengubah layanan sampai terbit pertama, dan cara kembali ke cara lama.
- [ ] **Step 6: Commit** `feat(mapset): kunci isi per peta untuk MapSet terkelola`
