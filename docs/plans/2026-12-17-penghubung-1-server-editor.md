# Penghubung lantai 1 dari 3: server dan editor (rencana implementasi)

**Status:** dieksekusi, merged sebagai PR #160 (2026-12-17) dan ter-deploy. Migrasi `0014` berhasil di PostgreSQL PC lab. Dua bug gambar tangga hanya terlihat saat diperiksa di browser.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin memasang tangga dan lift sebagai objek di editor MapSet, ikut draf, undo, dan Terbitkan. Pengunjung belum melihat perubahan.

**Architecture:** Jenis isi baru `connector` di kerangka M, disimpan dan diterbitkan lewat jalur yang sama dengan `poi` dan `object`. Alat penghubung lama (`nav_link`) dihapus dari API dan editor.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, Alembic, pytest. Next.js static export, TypeScript, PlayCanvas, `node --test`. Tanpa dependensi baru.

**Spec:** `docs/specs/2026-12-17-penghubung-lantai-design.md` bagian 4 sampai 6. Bila bertentangan dengan rencana ini, spec yang menang.

## Global Constraints

- Titik henti: `floor_id` terisi, `z: null`. Titik bordes: `floor_id: null`, `z` dalam meter M. Paling sedikit 2 dan paling banyak 20 titik.
- `stairs`: titik pertama dan terakhir titik henti di dua lantai berbeda, sisanya bordes. `elevator`: semua titik henti, lantainya berbeda-beda.
- Migrasi `0014` hanya menambah. `contract_version` tetap 2. Publikasi lama tetap terbaca.
- `stair_guidance` tidak ikut draf, publikasi, atau pemulihan. Bawaannya `text`. Sakelarnya belum ada di editor pada tahap ini.
- Tabel `nav_link` dan model `NavLink` dibiarkan, termasuk penghapusan barisnya saat MapSet atau anggota dihapus.
- Repo publik: tanpa data gedung. Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Penghubung ke lantai yang belum punya peta: terbitan tetap berhasil, penghubungnya tidak ikut, dan admin diberi tahu. Task 1.
2. Menghapus lantai yang dipakai penghubung, termasuk sebagai lantai tengah lift: ditolak. Task 1.
3. Mulut tangga atas tepat di atas mulut bawah (tangga berbentuk U): bordes bawaan tidak berimpit. Task 2.
4. Undo setelah menggeser, menambah, atau menghapus titik: bentuk lama kembali persis. Task 2.
5. Isi papan klip lama berjenis `link`: dianggap kosong, bukan galat. Task 3.

## Peta berkas

| Berkas | Tanggung jawab |
| --- | --- |
| `server/migrations/versions/0014_map_set_connector.py` (baru), `server/db.py` | Tabel `map_set_connector`, kolom `map_set.stair_guidance` |
| `server/mapset_content.py`, `server/mapset_content_api.py`, `server/mapset_nav.py` | Validasi, draf, peringatan, publikasi, `/v2/nav`, sakelar |
| `web/lib/mapset/connector.ts` (baru) | Fungsi murni: bentuk bawaan, ruas, geser, tambah, hapus titik |
| `web/components/mapset/ConnectorInspector.tsx` (baru), `MapSetViewport.tsx`, `MapSetEditor.tsx`, `ContentHierarchy.tsx` | Alat, gambar 3D, panel |
| `web/lib/mapset/links.ts`, `LinkInspector.tsx`, `web/lib/editorClipboard.ts`, `server/mapset_api.py` | Penghapusan alat lama |

---

### Task 0: Pijakan

- [ ] **Step 1:** Commit empat dokumen apa adanya: spec yang berubah dan tiga rencana `docs/plans/2026-12-17-penghubung-*.md`. Pesan: `docs(mapset): rencana penghubung lantai`.

---

### Task 1: Penghubung di server

**Files:**
- Create: `server/migrations/versions/0014_map_set_connector.py`, `tests/test_mapset_connectors.py`
- Modify: `server/db.py`, `server/mapset_content.py`, `server/mapset_content_api.py`, `server/mapset_nav.py`, `docs/contract.md`, `tests/fixtures/nav_v2_response.json`, `tests/fixtures/nav_v2_managed_response.json`

**Interfaces (Produces):**

```python
# server/db.py
class MapSetConnector(SQLModel, table=True):  # __tablename__ = "map_set_connector"
    id: str  # uuid, primary key
    map_set_id: int  # FK map_set.id, ondelete CASCADE
    name: str
    kind: str
    points: list[dict]  # JSON


# MapSet.stair_guidance: str, server_default 'text'

# server/mapset_content.py
CONNECTOR_SNAP_M = 0.5
SLOPE_DEG = (15.0, 45.0)


def clean_connector(value: dict) -> dict: ...  # {name, kind, points}


def connector_issues(floors, connectors, members) -> tuple[list[dict], list[dict]]:
    """(terbit, peringatan). `terbit` memuat z titik henti yang sudah terisi."""
```

Bentuk di `GET /content`, `POST /ops`, publikasi, dan `GET /v2/nav`:

```json
{"id": "<uuid>", "name": "Tangga 1", "kind": "stairs", "points": [
  {"floor_id": "<A>", "x": 1.0, "y": 0.5, "z": null}, {"floor_id": null, "x": 1.0, "y": 4.0, "z": 2.0},
  {"floor_id": null, "x": 2.5, "y": 4.0, "z": 2.0}, {"floor_id": "<B>", "x": 2.5, "y": 0.5, "z": null}]}
```

Di publikasi dan `/v2/nav`, `z` titik henti berisi `floor_z` lantainya. Di draf selalu `null`.

- [ ] **Step 1: Tes yang gagal** di `tests/test_mapset_connectors.py`, memakai `building`, `setup`, `ops`, `draft`, dan `publish` dari `tests/test_mapset_content_api.py`. Pada fixture itu lantai A di 0 m dan B di 4 m.

| Tes | Yang diperiksa |
| --- | --- |
| `test_clean_connector_rules` | Contoh di atas diterima, nama dipangkas. Ditolak (`ValueError`): 1 titik, 21 titik, `kind` lain, tangga dengan kedua ujung di lantai sama, tangga dengan titik henti di tengah, ujung tangga tanpa lantai, lift dengan bordes, lift dengan lantai berulang, titik henti dengan `z` angka, bordes dengan `z` `null`, NaN, `bool`, dan dua titik berurutan yang sama persis |
| `test_connector_draft_round_trip` | `put` lalu `GET /content` memuatnya, `revision` naik 1, `delete` menghapusnya. `floor_id` milik MapSet lain atau tidak ada: 404, tidak tersimpan |
| `test_floor_used_by_connector_cannot_be_deleted` | 409 `floor still in use`, juga untuk lantai tengah pada lift tiga lantai. Setelah penghubung dihapus, lantai kosong bisa dihapus |
| `test_publish_resolves_stop_heights` | Publikasi memuat `z` 0 dan 4 pada titik henti, bordes 2. Draf tetap `null`. `GET /v2/nav` memuat penghubung yang sama |
| `test_old_publication_reads_as_empty` | Hapus kunci `connectors` dari `payload` tersimpan: `/v2/nav` memberi `connectors: []` |
| `test_connector_warnings` | Lihat tabel di bawah. Tidak satu pun masuk `blocking` |
| `test_unusable_connectors_are_not_published` | `connector_floor_empty` dan `connector_height_order` tidak ada di publikasi, dua jenis lain tetap ada |
| `test_stair_guidance_is_live` | `PUT` `arrows`, `revision` isi tidak berubah, `/v2/nav` memberi `arrows` dan `ETag` baru. Pulihkan publikasi lama: tetap `arrows`. `DELETE /content` mengembalikannya ke `text` |
| `test_stair_guidance_rules` | Bukan admin 403, nilai lain 422, MapSet tak terkelola 409 |
| `test_clear_and_delete_remove_connectors` | `DELETE /content` dan `DELETE /api/map-sets/{id}` tidak meninggalkan baris `map_set_connector` |

| Peringatan | Keadaan pada tes | Isi selain `kind`, `connector_id`, `name` |
| --- | --- | --- |
| `connector_floor_empty` | Salah satu lantai tanpa anggota yang dapat dipakai atau tanpa `floor_z` | `floor_id`, `x`, `y` titik henti itu |
| `connector_height_order` | Bordes di 4,02 m pada tangga 0 ke 4 m. Di 4,0 m tidak ada peringatan | `floor_id` titik henti pertama, `x`, `y` bordes |
| `connector_off_walkable` | Titik henti 0,6 m dari sel jalan terdekat. Di 0,4 m tidak ada | `floor_id`, `x`, `y` titik henti |
| `connector_slope` | Ruas 14 dan 46 derajat. Ruas 15 dan 45 derajat serta ruas datar tidak. Ruas dianggap datar bila beda tingginya 0,01 m atau kurang | `floor_id` titik henti pertama, `x`, `y` awal ruas, `slope_deg` satu desimal |

Satu penghubung dengan `connector_floor_empty` tidak diperiksa untuk jenis lain. Lift tidak diperiksa kemiringannya. Jarak ke sel jalan diukur ke tepi sel, sama dengan `onWalkable` di `web/lib/mapset/links.ts`. Perbandingan sudut memakai toleransi 0,05 derajat.

- [ ] **Step 2:** `uv run pytest tests/test_mapset_connectors.py -q`. Expected: gagal impor `clean_connector`.
- [ ] **Step 3: Implementasi.**
  - Pemeriksaan lantai terpakai membaca `points` di Python. Jangan memakai operator JSON basis data, karena SQLite dan PostgreSQL berbeda.
  - `GET /content` menambah `connectors` dan `stair_guidance`.
  - `PUT /api/map-sets/{group_id}/stair-guidance` dengan badan `{"mode": "text" | "arrows"}` menjawab `{"stair_guidance": mode}`.
  - `nav_payload` menambah `connectors` dan `stair_guidance` ke badan yang di-hash. MapSet tanpa publikasi: `[]` dan `"text"`.
  - `clear_content` menghapus penghubung sebelum lantai dan mengembalikan `stair_guidance` ke `text`.
- [ ] **Step 4:** Tambahkan dua kunci baru (`"connectors": []`, `"stair_guidance": "text"`) ke kedua fixture respons `/v2/nav`, dan sesuaikan `revision`-nya. Kunci lain tidak berubah.

| Fixture | `revision` baru |
| --- | --- |
| `tests/fixtures/nav_v2_response.json` | `278d012800c4` |
| `tests/fixtures/nav_v2_managed_response.json` | `9f501c2989a4` |

- [ ] **Step 4b:** Perbarui `docs/contract.md`: `connectors` dan `stair_guidance` di `GET /v2/nav` (bentuk, arti `floor_id: null`, dan bahwa `stair_guidance` tidak ikut publikasi), serta yang terlewat dari pekerjaan sebelumnya di `/v2/localize` dan `/v2/localize-multi`: `area_ids`, `compare_floors`, `reason: "other_floor"`, `other_area_id` (hanya ada bila `area_ids` dikirim), dan 409 `floor is not served`.
- [ ] **Step 5:** Suite penuh, termasuk `tests/test_db.py` yang membandingkan migrasi dengan model. Expected: semua lulus.
- [ ] **Step 6:** Commit `feat(mapset): penghubung lantai di draf, terbitan, dan /v2/nav`.

---

### Task 2: Aturan bentuk di klien

**Files:**
- Create: `web/lib/mapset/connector.ts`, `web/lib/mapset/connector.test.ts`
- Modify: `web/lib/mapset/content.ts`, `web/lib/mapset/content.test.ts`, `web/lib/mapset/problems.ts`, `web/lib/mapset/problems.test.ts`, `web/lib/api.ts`

**Interfaces (Produces):**

```ts
// web/lib/mapset/connector.ts
export type ConnectorPoint = { floor_id: string | null; x: number; y: number; z: number | null };
export type Connector = { id: string; name: string; kind: "stairs" | "elevator"; points: ConnectorPoint[] };
export type Heights = ReadonlyMap<string, number>;               // tinggi lantai M per floor_id
export type Segment = { from: number; riseM: number; runM: number; lengthM: number; slopeDeg: number };

export function newConnector(id: string, name: string, kind: Connector["kind"], a: ConnectorPoint, b: ConnectorPoint, heights: Heights): Connector;
export function resolvePoints(c: Connector, heights: Heights): Vec3[] | null;   // null bila satu lantai belum punya tinggi
export function segments(c: Connector, heights: Heights): Segment[];
export function movePoint(c: Connector, index: number, to: Vec3): Connector;    // titik henti mengabaikan z
export function addPoint(c: Connector, after: number, heights: Heights): Connector;  // bordes di tengah ruas
export function removePoint(c: Connector, index: number): Connector | null;     // null: tidak boleh
export function setKind(c: Connector, kind: Connector["kind"], heights: Heights): Connector;
export function addStop(c: Connector, floorId: string): Connector;              // lift: x, y titik henti pertama
export function touches(c: Connector, floorId: string): boolean;
```

`Content` mendapat `connectors: Connector[]`, dan `Kind` mendapat `"connector"`.

- [ ] **Step 1: Tes yang gagal.**

```ts
const heights = new Map([["A", 0], ["B", 4], ["C", 8]]);
const stop = (floor_id: string, x: number, y: number) => ({ floor_id, x, y, z: null });
const stairs = () => newConnector("s", "Tangga 1", "stairs", stop("A", 0, 0), stop("B", 10, 0), heights);

test("new stairs get two landings at half height", () => {
  assert.deepEqual(stairs().points, [stop("A", 0, 0), { floor_id: null, x: 3.5, y: 0, z: 2 }, { floor_id: null, x: 6.5, y: 0, z: 2 }, stop("B", 10, 0)]);
});

test("landings never coincide when both mouths are stacked", () => {
  const c = newConnector("s", "T", "stairs", stop("A", 5, 5), stop("B", 5.2, 5), heights);
  assert.deepEqual(c.points.slice(1, 3).map(p => [p.x, p.y]), [[4.6, 5], [5.6, 5]]);
});

test("segments report rise, run and slope", () => {
  const [up, flat] = segments(stairs(), heights);
  assert.deepEqual([up.riseM, up.runM, flat.riseM, flat.runM], [2, 3.5, 0, 3]);
  assert.ok(Math.abs(up.slopeDeg - 29.74) < 0.01);
  assert.equal(segments(stairs(), new Map([["A", 0]])).length, 0);
});

test("stops only move sideways and cannot be removed", () => {
  const c = stairs();
  assert.deepEqual(movePoint(c, 0, [1, 2, 9]).points[0], stop("A", 1, 2));
  const moved = movePoint(c, 1, [1, 2, 1.5]).points;
  assert.deepEqual(moved[1], { floor_id: null, x: 1, y: 2, z: 1.5 });
  assert.deepEqual(moved[2], { floor_id: null, x: 6.5, y: 0, z: 1.5 }); // bordes tetap datar
  assert.equal(removePoint(c, 0), null);
  assert.equal(removePoint(c, 1)!.points.length, 3);
});

test("elevators hold stops only", () => {
  const lift = setKind(stairs(), "elevator", heights);
  assert.deepEqual(lift.points, [stop("A", 0, 0), stop("B", 10, 0)]);
  const three = addStop(lift, "C");
  assert.deepEqual(three.points[2], stop("C", 0, 0));
  assert.equal(addStop(three, "C"), three);
  assert.equal(removePoint(three, 2)!.points.length, 2);
  assert.equal(removePoint(lift, 1), null);
  assert.deepEqual(setKind(three, "stairs", heights).points.map(p => p.floor_id), ["A", null, null, "C"]);
});
```

Aturan bordes bawaan: pada 35% dan 65% garis lurus antar titik henti. Bila jarak mendatarnya kurang dari 1 m, titik tengah digeser 0,5 m ke kiri dan kanan pada sumbu x. Tinggi lantai yang belum diketahui dianggap 0 hanya untuk bentuk bawaan ini.

Titik bordes yang tingginya sama dengan bordes di sebelahnya (selisih 0,01 m atau kurang) membawa tinggi tetangganya ikut berubah saat digeser. Tahap 3 bergantung pada bordes yang datar, dan menyamakan dua angka dengan tangan mudah terlewat. `addPoint` pada ruas miring menghasilkan satu bordes di tengah garisnya.

Tambahkan juga: `applyOps` dan `inverseOps` mengembalikan bentuk penghubung persis setelah `movePoint`, `addPoint`, dan hapus (di `content.test.ts`), dan `connectorChanges(data, nav)` memberi `{ added, changed, removed }` dengan membandingkan `name`, `kind`, dan `points` tanpa `z` titik henti (di `problems.test.ts`).

- [ ] **Step 2:** `node --test "lib/**/*.test.ts"` dari `web/`. Expected: gagal, modul belum ada.
- [ ] **Step 3: Implementasi**, lalu jalankan lagi bersama `npx tsc --noEmit`. Expected: semua lulus. Data contoh `before` di `content.test.ts` bertipe `Content`, jadi mendapat `connectors: []`. Pernyataan tesnya tidak berubah.
- [ ] **Step 4:** Commit `feat(mapset): aturan bentuk penghubung di klien`.

---

### Task 3: Alat di editor, dan alat lama dihapus

**Files:**
- Create: `web/components/mapset/ConnectorInspector.tsx`
- Modify: `MapSetEditor.tsx`, `MapSetViewport.tsx`, `MapSetHierarchy.tsx`, `ContentHierarchy.tsx`, `PublishContentDialog.tsx` di `web/components/mapset/`, `web/lib/editorClipboard.ts`, `web/lib/api.ts`, `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`, `server/mapset_api.py`
- Delete: `web/components/mapset/LinkInspector.tsx`, `web/lib/mapset/links.ts`, `web/lib/mapset/links.test.ts`, `tests/test_mapset_links.py`

`MapSetBottom` pindah dari `LinkInspector.tsx` ke berkasnya sendiri.

- [ ] **Step 1: Hapus alat lama.** Endpoint `/links` dan `/map-set-links`, tipe `NavLinkData` dan `LinkEndpoint`, `pasteLink`, `withRecentLink`, jenis `link` di papan klip, dan teks yang tidak lagi dipakai. Tes lama yang boleh dihapus hanya: dua berkas di atas, dan bagian `link` di `web/lib/editorClipboard.test.ts`. Di berkas itu `items.link` dipakai di tiga tempat: tes khusus `pasteLink` dan `withRecentLink` dihapus utuh, sedangkan pada tes campuran (`read returns null ...`, `write then read ...`, dan dua tes `cut item ...`) hanya baris `link`-nya yang dihapus. Tambahkan satu tes: `readClipboard` memberi `null` untuk isi lama berjenis `link`.
- [ ] **Step 2: Alat Tangga atau lift.** Tombol di tempat Tambah penghubung, dengan pilihan jenis di baris status, bawaan tangga. Klik area jalan di lantai aktif, pilih lantai kedua, klik area jalan di sana, lalu penghubung baru terpilih dan alat kembali ke Pilih. Penghubung disimpan lewat `draft.edit([put("connector", c)], c.name)`, jadi undo dan redo berlaku. Escape membatalkan. Nama bawaan `Tangga {n}` atau `Lift {n}`.
- [ ] **Step 3: Gambar 3D.** Bola 0,3 m di tiap titik dan silinder 0,12 m di antaranya. Penghubung tampil bila menyentuh lantai aktif atau sedang terpilih. Klik pada silinder memilih penghubung, klik pada bola memilih titiknya. Titik bordes memakai alat geser tiga sumbu, titik henti hanya mendatar, dengan lompatan 0,05 m. Satu geseran adalah satu langkah undo.
- [ ] **Step 4: Lantai bertumpuk.** Saat alat dipakai setelah klik pertama, atau saat satu penghubung terpilih, anggota di semua lantai yang disentuhnya tampil sebagai lantai bayangan. Nilai kotak "Tampilkan lantai lain" tidak diubah, jadi tampilan kembali sendiri setelah pilihan dilepas.
- [ ] **Step 5: Panel dan daftar.** `ConnectorInspector` memuat nama, jenis, pasangan lantai, beda tinggi, dan daftar ruas seperti gambar di spec bagian 6, tombol Tambah titik, Hapus titik, Tambah lantai (lift), dan Hapus penghubung. Hierarki mendapat kelompok Penghubung untuk lantai aktif. Daftar Masalah dan dialog terbit mengenal empat peringatan baru dengan tombol fokus, dan dialog terbit menampilkan jumlah penghubung baru, berubah, dan dihapus.

| Kunci `editor3d.mapset.` | id | en |
| --- | --- | --- |
| `addConnector` | Tangga atau lift | Stairs or elevator |
| `connectors` | Penghubung ({n}) | Connectors ({n}) |
| `connectorFirst` | Klik area jalan di mulut {kind}. | Click the walkable area at the {kind} entrance. |
| `connectorSecond` | Pilih lantai tujuan, lalu klik area jalan di sana. | Choose the other floor, then click its walkable area. |
| `connectorHeight` | Beda tinggi {m} m. Bandingkan dengan meteran. | Height difference {m} m. Compare it with a tape measure. |
| `connectorSegment` | Ruas {n}: naik {rise} m, kemiringan {deg} derajat | Flight {n}: rises {rise} m, slope {deg} degrees |
| `connectorLanding` | Bordes: datar {run} m | Landing: flat {run} m |
| `connectorAddPoint` | Tambah titik | Add point |
| `connectorRemovePoint` | Hapus titik | Remove point |
| `connectorAddStop` | Tambah lantai | Add floor |
| `connectorRemove` | Hapus penghubung | Delete connector |
| `connectorDelta` | Penghubung: {added} baru, {changed} berubah, {removed} dihapus | Connectors: {added} new, {changed} changed, {removed} removed |
| `issueConnectorEmpty` | {name}: salah satu lantainya belum punya peta, jadi tidak ikut terbit. | {name}: one of its floors has no map yet, so it will not be published. |
| `issueConnectorHeight` | {name}: bordes di luar tinggi kedua lantainya, jadi tidak ikut terbit. | {name}: a landing is outside the height of its two floors, so it will not be published. |
| `issueConnectorOff` | {name}: titik di {floor} lebih dari 0,5 m dari area jalan. | {name}: the stop on {floor} is more than 0.5 m from the walkable area. |
| `issueConnectorSlope` | {name}: kemiringan {deg} derajat, di luar 15 sampai 45. | {name}: slope is {deg} degrees, outside 15 to 45. |

- [ ] **Step 6:** Tes web, `npx tsc --noEmit`, `npm run build`, dan suite server. `git grep -nE "pasteLink|NavLinkData|map-set-links|LinkInspector" -- server web tests spike` kosong. Dokumen lama tidak diperiksa karena mencatat riwayat. Expected: semua lulus.
- [ ] **Step 7: Lihat di browser** dengan server coba editor di tiket, lebar desktop. Simpan satu tangkapan layar untuk tiap keadaan: tangga baru dengan dua lantai bertumpuk, setelah satu bordes digeser, panel dengan daftar ruas, lift tiga titik bila lantainya cukup (bila tidak, dua), dan dialog terbit dengan satu peringatan. Periksa juga: undo dan redo lima kali, dan bentuk tetap sama setelah halaman dimuat ulang.
- [ ] **Step 8:** Commit `feat(mapset): alat tangga dan lift di editor`.

---

### Task 4: Pemeriksaan akhir

- [ ] **Step 1:** Suite server penuh tanpa `web/out`, lalu dengan `web/out` hasil build.
- [ ] **Step 2:** `uv run ruff check .`, `uv run ruff format --check .`, tes web, `npx tsc --noEmit`.
- [ ] **Step 3:** `uv run alembic -c server/alembic.ini upgrade head` pada SQLite sementara, lalu `downgrade 0013` dan `upgrade head` lagi. Expected: tanpa galat.
- [ ] **Step 4:** `git diff --stat a660b65..HEAD` hanya memuat berkas yang disebut di rencana ini.

**Tidak bisa dibuktikan di laptop:** migrasi di PostgreSQL lab dan kenyamanan menggeser titik di peta nyata. Keduanya diperiksa setelah deploy.
