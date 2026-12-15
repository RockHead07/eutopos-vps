# MapSet rencana 5: editor satu pintu (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dari satu halaman MapSet, admin menyunting ruangan dan area jalan tiap anggota sambil melihat peta tetangganya, lalu menguji rute yang melintasi peta.

**Architecture:** `Editor3D` yang ada dipakai ulang di `/mapset/?id=&edit=` dengan satu properti opsional `context` berisi anggota lain dalam kerangka G anggota aktif. Server menambah satu endpoint baca, `GET /api/map-sets/{id}/nav`, yang memakai ulang perhitungan `/v2/nav`. Uji rute berjalan di browser dengan `modelFromNavV2` dan `planRoute` milik `/nav/`. Semua keputusan ada di fungsi murni `web/lib/mapset/`.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, pytest. TypeScript 5.9, Next.js 16 (static export), React 19, PlayCanvas 2.23.3, `node --test`.

**Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` bagian 5, 9.1, 11, dan 18 (baris 14 sampai 16).

## Global Constraints

- Tanpa `context`, `Editor3D`, `Viewport`, dan halaman `/area/` berperilaku persis seperti sekarang.
- Isi dan ETag `/v2/nav`, `/v2/occluder.bin`, `/navgraph`, dan `/occluder.bin` tidak berubah untuk data yang sah.
- Semua suntingan disimpan di G anggota aktif lewat API area yang ada. Tidak ada endpoint tulis baru.
- Pose: `applied` dari `MapSetEntry`. `Pose4` memetakan G anggota ke M. M adalah G milik induk.
- Anggota selantai: selisih `floor_z` di kerangka yang sama paling besar 1,0 m (sama dengan `SAME_FLOOR_M`).
- Tes lama tidak diubah. Menambah tes di berkas yang sama boleh.
- Tanpa dependensi baru, tanpa migrasi, tanpa perubahan di `web/lib/navcore/` dan `web/lib/navar/`.
- Impor di `web/lib/` yang dijalankan `node --test` memakai jalur relatif berakhiran `.ts`.
- Teks UI lewat i18n (`id.ts` dan `en.ts`), kunci berawalan `editor3d.mapset.`. Tes lama mewajibkan teks kedua bahasa berbeda.
- Semua warna dan komponen mengikuti `editor.css`, `components/editor3d/ui/`, dan `Button` yang ada.
- Komentar berbahasa Indonesia tanpa em dash. Berkas CRLF tetap CRLF.
- Repo publik: data uji hanya sintetis. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Admin menyunting, belum menerbitkan, lalu menguji rute gabungan dan mengira suntingannya gagal: harus ada pemberitahuan "belum terbit". Tes di Task 2, tampilan di Task 5.
2. Penghalang dipasang di satu peta, tetapi peta tetangga menyatakan sel itu bisa dilalui: harus ada peringatan. Tes di Task 2, tampilan di Task 5.
3. Pose digeser tetapi belum disimpan, lalu rute diuji: mesh di layar dan grid berbeda tempat. Uji rute harus diblokir. Tes di Task 2, tampilan di Task 3.
4. Objek disalin dari anggota yang terputar: posisi DAN arahnya harus ikut pose. Tes di Task 2.
5. Anggota berpose basi, tanpa bake, atau di lantai lain: mode sunting tetap terbuka, latarnya kosong dengan alasan. Tes di Task 2, tampilan di Task 5.

---

### Task 1: Server, pratinjau gabungan dan pembacaan grid yang tahan rusak

**Files:**
- Modify: `server/mapset_nav.py`, `server/mapset_serving.py`, `server/mapset_api.py`
- Test: `tests/test_mapset_nav.py`, `tests/test_mapset_api.py`

**Interfaces:**
- Produces:

```python
# mapset_serving.py
def plan_group(s: Session, group: MapSet) -> SetPlan: ...  # isi plan_set setelah MapSet ditemukan
def plans_revision(
    slug: str, plans: Iterable[MemberPlan]
) -> str: ...  # rumus _revision yang sekarang, menggantikannya
# mapset_nav.py
def nav_payload(
    s: Session, slug: str, set_revision: str, plans: Sequence[MemberPlan]
) -> dict: ...  # termasuk "revision"
def load_members(s: Session, plans: Sequence[MemberPlan]) -> tuple[list[NavMember], list[dict]]: ...
```

- `GET /api/map-sets/{group_id}/nav` (semua pengguna yang masuk, fungsi bernama `get_map_set_nav`): `nav_payload` ditambah `"skipped": [{"area_id", "label", "reason"}]`. 404 `map set not found`. Tetap bekerja tanpa `EUTOPOS_MAPSET` dan saat tidak ada localizer termuat.

- [ ] **Step 1: Tulis tes yang gagal.** Di `tests/test_mapset_nav.py`, parametrize `test_unreadable_grid_metadata_is_reported` atas grid terbit anggota yang diubah satu bidangnya: `origin: []`, `origin: [1.0]`, `origin: [10**400, 0]`, `cell_m: 10**400`, `width: 10**400`. Harapan: status 200, `{"kind": "invalid_walkable", "area_id": "member"}` ada di `issues`, dan lantai induk tetap punya `walkable`.
- [ ] **Step 2: Tulis tes pratinjau** (pakai fixture `nav_env` dan `client`):

```python
def test_preview_matches_served_nav(nav_env):
    # bandingkan semua kunci /v2/nav dengan pratinjau, lalu skipped == []
def test_preview_works_when_mapset_mode_is_off(nav_env, monkeypatch):
    # delenv EUTOPOS_MAPSET: /v2/nav 404, pratinjau 200 dengan isi yang sama
def test_preview_uses_saved_pose_immediately(nav_env):
    # _set_pose tanpa maps.refresh(): tujuan R2 di pratinjau sudah pindah, di /v2/nav belum
def test_preview_lists_skipped_member(nav_env):
    # pose anggota dibuat basi (version_changed): skipped memuat alasan itu, area_ids hanya induk
def test_preview_unknown_map_set_is_404(nav_env): ...
```

- [ ] **Step 3: Jalankan, lihat gagal.** `uv run pytest tests/test_mapset_nav.py -q`. Harapan: kasus `origin` pendek gagal dengan `IndexError`, angka raksasa dengan `OverflowError`, pratinjau 404.
- [ ] **Step 4: Implementasi.** `load_members` menangkap juga `LookupError` dan `OverflowError`. `_finite_number` mengembalikan `False` untuk bilangan bulat yang terlalu besar. Pindahkan badan `get_nav` ke `nav_payload` tanpa mengubah urutan kunci dan hash `revision`.
- [ ] **Step 5: Jalankan seluruh suite** dan `uv run ruff check .` serta `uv run ruff format --check .`. Harapan: lulus semua, `test_nav_fixture_matches_server_response` tidak berubah.
- [ ] **Step 6: Commit** `feat(mapset): pratinjau area jalan gabungan untuk editor`

### Task 2: Fungsi murni editor

**Files:**
- Create: `web/lib/mapset/context.ts`, `web/lib/mapset/routeTest.ts`, `web/lib/mapset/problems.ts`, dan `.test.ts` masing-masing
- Modify: `web/lib/api.ts` (`mapsetApi.nav(id)` mengembalikan `MapSetNav = { skipped: { area_id: string; label: string; reason: string }[] } & Record<string, unknown>`; `MapSetAssets.walkable` menjadi `(MapSetGrid & { targets?: { id: string; name: string; x: number; y: number }[] }) | null`)

**Interfaces:**
- Consumes: `composePose`, `inversePose`, `applyPose`, `wrapYaw` (`pose.ts`), `modelFromNavV2`, `NavModel` (`navcore/navModel.ts`), `planRoute` (`navcore/route.ts`), `publishSummary` (`navbake/editorLogic.ts`), `cellOn` (`walkable.ts`).
- Produces:

```ts
// context.ts
export const SAME_FLOOR_M = 1.0;
export const LEAK_MIN_M2 = 0.1;
export function relativePose(active: Pose4, other: Pose4): Pose4;            // G anggota lain -> G aktif
export function poseUsable(entry: Pick<MapSetEntry, "applied" | "freshness">): boolean;  // applied ada, freshness ok | reference_changed
export function sameFloor(activeFloorZ: number | null, otherFloorZ: number | null, toActive: Pose4): boolean;
export function carryItem(item: ClipboardItem, toActive: Pose4): ClipboardItem;
export type PublishedGrid = { grid: MapSetGrid; bits: Uint8Array };
export function leakyObstacles(objects: ReadonlyMap<string, NavObjectData>, floorZ: number, agentHeightM: number,
  others: { label: string; toActive: Pose4; walkable: PublishedGrid }[]): { key: string; name: string; label: string; areaM2: number }[];
export function unpublished(grid: NavGrid, rooms: Room[], published: MapSetAssets["walkable"]): boolean;
// routeTest.ts
export type RouteTest = { status: "ok"; points: XY[]; lengthM: number; floorZ: number }
  | { status: "unreachable" | "no_floor" | "other_floor" | "unsaved_pose" };
export function routeFloor(model: NavModel, areaId: string): NavFloor | null;
export function testRoute(model: NavModel, start: { areaId: string; point: Vec3 }, targetKey: string, hasDrafts: boolean): RouteTest;
// problems.ts
export type MapSetProblem = { key: string; level: "error" | "warning"; text: TranslationKey; vars: Record<string, string | number>;
  focus: Vec3 | null; entryIds: number[] };
export function mapSetProblems(nav: MapSetNav, model: NavModel, entries: MapSetEntry[]): MapSetProblem[];
```

- [ ] **Step 1: Tulis tes yang gagal.** Nilai minimum yang dipaku:
  - `relativePose`: aktif `{tx:12, ty:0, tz:0.05, yaw_deg:90}` dan lain `IDENTITY`. Titik M `(10.5, 6, 0)` menjadi `(6, 1.5, -0.05)` di G aktif, toleransi 1e-9. Bolak-balik dengan pose acak memulihkan titik dalam 1e-9.
  - `sameFloor`: selisih tepat 1,0 m benar, 1,01 m salah, `null` di salah satu sisi salah.
  - `carryItem`: objek di `(6, 1.5)` dengan `yaw_deg: 10` dibawa dari anggota berpose di atas ke induk menjadi `(10.5, 6)` dengan `yaw_deg: 100`. `center[2]` dan `floor_z` TIDAK berubah, karena `pasteObject` sudah menyesuaikan tinggi lewat `floor_z`. Ruangan ikut pindah. Item `link` dan `pose` kembali apa adanya.
  - `leakyObstacles`: kotak `obstacle` 1 x 1 m di atas sel tetangga yang bisa dilalui memberi `areaM2` 1,0 dengan toleransi 0,15. Tetangga tanpa sel di situ memberi daftar kosong. Kotak terputar 45 derajat memakai tapaknya, bukan kotak pembatasnya. Kotak yang dasarnya di atas `floorZ + agentHeightM` dan peran selain `obstacle` serta `no_walk` diabaikan. Di bawah 0,1 m2 diabaikan.
  - `unpublished`: grid dan ruangan sama dengan `targets` memberi `false`. Satu sel berubah, ruangan diganti nama, ruangan bertambah, dan `published === null` memberi `true`. `id` tujuan adalah `R<id ruangan>`.
  - `testRoute`: dua anggota yang bertumpang tindih memberi `ok` dengan jalur melewati sambungan. Titik awal di anggota tanpa lantai memberi `no_floor`, tujuan lantai lain `other_floor`, komponen terputus `unreachable`, `hasDrafts` selalu `unsaved_pose`.
  - `mapSetProblems`: urutannya `skipped`, masalah tingkat atas, lalu masalah per lantai. `island` memberi `focus` di `[x, y, floorZ]` dan `entryIds` dari `area_ids`. `target_disconnected` bertingkat `error` dan `focus` di titik tujuannya. `kind` yang tidak dikenal menjadi teks umum, tidak dilempar sebagai galat.
- [ ] **Step 2:** `node --test "lib/mapset/*.test.ts"` gagal karena modul belum ada.
- [ ] **Step 3: Implementasi.** `leakyObstacles` mengambil contoh di tapak objek dengan langkah `cell_m` tetangga, bukan menyisir seluruh grid.
- [ ] **Step 4:** tes `lib/mapset` dan `npx tsc --noEmit` lulus.
- [ ] **Step 5: Commit** `feat(mapset): logika sunting anggota dan uji rute gabungan`

### Task 3: Susunan peta, uji rute dan masalah gabungan

**Files:**
- Create: `web/components/mapset/useMemberAssets.ts`, `web/components/mapset/MapSetRoutePanel.tsx`
- Modify: `web/components/mapset/MapSetEditor.tsx`, `MapSetViewport.tsx`, `web/lib/i18n/id.ts`, `en.ts`

**Interfaces:**
- Produces: `useMemberAssets(entries: { id: number; versionId: number | null }[]): Record<number, AreaAssets>`, pemindahan efek pemuat aset dari `MapSetEditor.tsx` tanpa perubahan perilaku (cache per sha, putaran 30 detik, batal saat dilepas). Tipe `AreaAssets` ikut pindah.

- [ ] **Step 1:** Pindahkan pemuat aset ke `useMemberAssets`. Buka halaman susunan peta dan pastikan mesh, area jalan, dan ruangan ketiga anggota tampil seperti sebelumnya.
- [ ] **Step 2:** Muat pratinjau dengan `usePoll(() => mapsetApi.nav(id), 30000, [id])`, segarkan setelah setiap `write` yang berhasil dan saat alat uji rute dibuka. Pratinjau yang gagal tampil sebagai pesan di panel uji rute dan tidak menutup editor.
- [ ] **Step 3:** Tambah alat `"route"` ke `MapSetTool`, dengan tombol "Uji rute" yang tampil untuk semua pengguna, di luar blok `canEdit`. Di `MapSetViewport`, `onPick` melayani `route` tanpa syarat `canEdit`. Garis rute dan penanda titik awal digambar di `floorZ + 0.05` memakai pola `drawLine` di `Viewport.tsx`. Escape dan menekan tombol sekali lagi menutup alat dan menghapus rute.
- [ ] **Step 4:** `MapSetRoutePanel`: petunjuk klik titik awal, pilihan tujuan dari lantai titik awal (`NavTarget.label`), tombol Uji, hasil panjang dan jumlah belokan, atau alasan gagal per status `RouteTest`. Selalu tampilkan catatan "Memakai area jalan yang sudah terbit dan pose yang sudah disimpan."
- [ ] **Step 5:** Panel Masalah menggabungkan `mapSetProblems` dengan masalah penghubung dan pose yang sudah ada. Tiap baris punya tombol Fokus bila `focus` ada (kamera ke titik itu lewat `scene`), dan tombol "Sunting {label}" untuk tiap `entryIds` bila pengguna admin. Alasan yang sama dari `skipped` dan `entryStatus` tidak tampil dua kali untuk satu anggota.
- [ ] **Step 6: Commit** `feat(mapset): uji rute dan masalah gabungan di susunan peta`

### Task 4: Latar anggota lain di `Viewport` area

**Files:**
- Modify: `web/components/editor3d/Viewport.tsx`, `Hierarchy.tsx`

**Interfaces:**
- Produces:

```ts
export type Backdrop = { entryId: number; label: string; color: string; toActive: Pose4; mesh: ArrayBuffer | null;
  walkable: PublishedGrid | null; rooms: { name: string; x: number; y: number }[] };
// Viewport: properti opsional backdrop?: Backdrop[]
// Hierarchy: properti opsional showBackdropLayers?: boolean
```

- [ ] **Step 1:** Tiap `Backdrop` menjadi satu entitas dengan pose `poseToPlayCanvas(toActive)`. Mesh memakai satu material tembus pandang warna anggota (tanpa cahaya, opasitas 0,25, `depthWrite = false`), sehingga tidak pernah menutupi mesh, area jalan, atau objek anggota aktif. Semua `MeshInstance` latar `pick = false`.
- [ ] **Step 2:** Area jalan latar digambar di ketinggian lantai anggota AKTIF `+ 0.01` (di bawah area jalan aktif yang di `+ 0.02`), memakai warna anggota. Titik ruangan berupa bola kecil warna anggota.
- [ ] **Step 3:** `cutCeiling` juga berlaku pada mesh latar. Kunci lapisan baru `backdrop-mesh` dan `backdrop-walkable` di himpunan `hidden` yang ada, tampil di Hierarki dan menu Lapisan hanya bila ada latar.
- [ ] **Step 4:** Perubahan `backdrop` tidak membuat ulang aplikasi PlayCanvas dan tidak memindahkan kamera. Mesh latar dimuat ulang hanya bila `ArrayBuffer`-nya berganti. Semua sumber daya latar dihancurkan saat dilepas, termasuk bila dilepas di tengah pemuatan.
- [ ] **Step 5:** `/area/?id=koridor-b` tanpa latar: tampilan dan pilihan klik sama seperti sebelumnya.
- [ ] **Step 6: Commit** digabung dengan Task 5.

### Task 5: Mode sunting anggota

**Files:**
- Create: `web/components/mapset/MapSetMemberEditor.tsx`
- Modify: `web/app/mapset/page.tsx`, `web/components/editor3d/Editor3D.tsx`, `RoutePanel.tsx`, `web/components/mapset/MapSetEditor.tsx`, `MapSetInspector.tsx`, `web/lib/i18n/id.ts`, `en.ts`

**Interfaces:**
- Consumes: semua dari Task 2 sampai 4.
- Produces: `Editor3D` mendapat `context?: { mapSetId: number; backdrop: Backdrop[]; notice: ReactNode; toActive: ReadonlyMap<string, Pose4> }`. `toActive` memetakan `area_id` anggota lain berpose sah ke pose relatifnya.

- [ ] **Step 1: Rute halaman.** `edit` divalidasi seperti `id`. Kunci komponen `${id}:${edit}`, supaya pindah anggota memulai editor baru. Kembali dari mode sunting menuju `/mapset/?id=<id>`. `edit` yang bukan anggota menampilkan pesan dan tautan ke susunan peta.
- [ ] **Step 2: Masuk.** Tombol "Sunting isi peta" di `MapSetInspector` untuk anggota terpilih, induk juga, bagi admin. Bila ada pose yang belum disimpan di anggota mana pun, minta konfirmasi dengan teks `editor3d.mapset.discardDraft` sebelum pindah.
- [ ] **Step 3: `MapSetMemberEditor`** memuat detail (30 detik) dan aset anggota lain, menghitung latar dengan `poseUsable` dan `sameFloor`, lalu merender `Editor3D`. Lantai anggota aktif diambil dari aset entri itu. `servedVersion` dari `published_version`, `calibrationHref` seperti di halaman area. `notice` menggantikan `mapSetBanner`: pemilih anggota, nama MapSet, tautan "Susunan peta", dan alasan bila latar kosong (pose perlu ditinjau, belum ada area jalan, atau tidak ada anggota selantai).
- [ ] **Step 4: Belum terbit.** Bila `context` ada, sumber `mesh`, dan `unpublished(...)` benar, tampilkan chip peringatan di bilah status: "Belum terbit: uji rute gabungan belum memakai perubahan ini." Data terbit dimuat lewat `mapsetApi.assets(entryId)` (yang memuat `targets`) saat editor dibuka dan setelah terbit. Chip tidak tampil selagi bake berjalan.
- [ ] **Step 5: Penghalang bocor.** Hasil `leakyObstacles` masuk ke tab Masalah anggota: "{name} belum menutup {area} m² di {label}. Salin penghalang ini ke peta itu." dengan Fokus yang memilih objeknya. Jumlah di judul tab ikut bertambah.
- [ ] **Step 6: Tempel.** Sebelum `pasteObject` atau `pasteRoom`, item dari `area_id` yang ada di `context.toActive` dilewatkan ke `carryItem`. Area di luar MapSet berperilaku seperti sekarang.
- [ ] **Step 7: Uji rute anggota.** `RoutePanel` menampilkan satu kalimat bila `context` ada: uji ini hanya memakai peta ini, uji lintas peta ada di susunan peta.
- [ ] **Step 8: Periksa di browser** dengan server coba (perintah di tiket):

| # | Langkah | Yang harus terlihat |
| --- | --- | --- |
| 1 | Susunan peta, tab Masalah | Pulau 6,7 m² di Koridor B, dan "Gudang" terputus, keduanya dengan "Sunting Koridor B" |
| 2 | Uji rute dari Koridor A ke "Tangga" | Jalur melewati sambungan, panjang tampil |
| 3 | Uji rute dari Koridor A ke "Gudang" | Pesan tidak terjangkau |
| 4 | "Sunting Koridor B" | Koridor A tampil tembus pandang di ujung yang bertumpang tindih. "Lantai Atas" tidak tampil |
| 5 | Di Koridor B, Terbitkan tanpa perubahan, lalu pasang "Tambal lantai" yang menutup celah di x 8,0 sampai 8,7 | Chip "Belum terbit" tampil sejak awal (data contoh tidak diterbitkan oleh editor), hilang setelah terbit, lalu muncul lagi setelah tambalan dipasang |
| 6 | Terbitkan lagi, lalu kembali ke susunan peta | Chip hilang, Masalah kosong, rute ke "Gudang" berhasil |
| 7 | Pasang "Penghalang" di Koridor B pada x 0 sampai 3, daerah yang bertumpang tindih dengan Koridor A | Peringatan penghalang bocor menyebut Koridor A |
| 8 | Salin kotak itu, pindah ke Koridor A, tempel | Kotak jatuh di tempat fisik yang sama dan peringatannya hilang setelah Koridor A diterbitkan |
| 9 | Ubah angka pose Koridor B tanpa menyimpan, lalu uji rute | Diblokir dengan alasan pose belum disimpan |
| 10 | Sunting "Lantai Atas" | Editor terbuka, latar kosong dengan alasan |
| 11 | `/area/?id=koridor-b` | Sama seperti sebelum perubahan, tanpa lapisan latar |

- [ ] **Step 9: Commit** `feat(mapset): sunting isi tiap peta dari editor MapSet`

### Task 6: Pemeriksaan akhir

- [ ] **Step 1:** Seluruh tes server, `ruff`, tes web, `tsc`, dan build dijalankan ulang. Semuanya lulus.
- [ ] **Step 2:** Di `deploy/README.md` bagian MapSet, tambahkan dua kalimat: area jalan tiap anggota disunting dari editor MapSet, dan masalah gabungan bisa diperiksa di sana sebelum mode MapSet dinyalakan.
- [ ] **Step 3: Commit** `docs(mapset): editor satu pintu`
