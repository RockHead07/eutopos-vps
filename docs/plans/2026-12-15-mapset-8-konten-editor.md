# MapSet rencana 8: satu editor gedung (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Semua isi navigasi gedung disunting, diperiksa, dan diterbitkan di satu halaman MapSet, per lantai, tanpa editor per peta.

**Architecture:** Isi draf hidup di satu hook `useMapSetContent` yang menerapkan perubahan lokal lalu mengirimnya berurutan ke `/content/ops`. Area jalan dihitung di Web Worker per lantai dari mesh anggota dan objek MapSet. Viewport dan Hierarki yang ada disaring per lantai. Editor anggota dan kode latarnya dihapus.

**Tech Stack:** TypeScript 5.9, Next.js 16 (static export), React 19, PlayCanvas 2.23.3, `@recast-navigation/core` yang sudah terpasang, `node --test`.

**Spec:** `docs/specs/2026-12-15-mapset-konten-gedung-design.md` bagian 2, 3, 5, 7, 8, dan 9. Kontrak API: `docs/plans/2026-12-15-mapset-7-konten-server.md`.

## Global Constraints

- Semua posisi dan arah di UI dan di API isi adalah M. Tidak ada G di kode isi MapSet, kecuali saat membawa mesh ke M dan saat meminta foto pemindaian.
- Satu penyunting. 409 `stale revision` memuat ulang isi, mengosongkan undo, dan memberi tahu pengguna.
- `/area/` untuk area di luar MapSet terkelola tidak berubah. `/nav/` tidak disentuh.
- Tanpa dependensi baru. Tanpa perubahan di `server/`, `web/lib/navcore/`, `web/lib/navar/`, dan `web/lib/navbake/bake.ts`.
- Tes lama untuk kode yang tetap ada tidak diubah. Tes untuk kode yang dihapus di Task 6 ikut dihapus, dan daftarnya ditulis di laporan.
- Teks UI lewat i18n `id.ts` dan `en.ts`, kunci baru berawalan `editor3d.mapset.`, teks kedua bahasa wajib berbeda.
- Komponen baru di `web/components/mapset/`, paling panjang sekitar 300 baris. `MapSetEditor.tsx` tidak boleh bertambah panjang.
- Komentar berbahasa Indonesia tanpa em dash. Berkas CRLF tetap CRLF. Data uji sintetis. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Beberapa suntingan cepat berturut-turut: terkirim berurutan, tidak saling menabrak `revision` sendiri. Tes di Task 1.
2. Suntingan gagal terkirim (jaringan): tampilan kembali ke keadaan server dan pesan jelas, tidak tampak tersimpan. Tes di Task 1.
3. Hasil hitungan lama tiba setelah objek diubah lagi: dibuang, dan Terbitkan tetap mati sampai hitungan terbaru selesai. Tes di Task 2.
4. Ganti lantai saat menempatkan objek atau menyeret: alat dibatalkan, objek tidak masuk ke lantai yang salah. Task 4 Step 6.
5. Satu peta tanpa mesh atau berpose basi: lantai tetap bisa disunting dan dihitung dari peta lain, dengan peringatan. Tes di Task 2.

---

### Task 1: Isi draf, undo, dan antrean simpan

**Files:**
- Create: `web/lib/mapset/content.ts`, `contentQueue.ts`, `poiFilter.ts`, tes masing-masing, `web/components/mapset/useMapSetContent.ts`
- Modify: `web/lib/api.ts` (`mapsetContentApi` dan tipe sesuai rencana 7)

**Interfaces:**
- Produces:

```ts
export type Content = { revision: number; floors: Floor[]; pois: Poi[]; objects: SetObject[] };
export type Op = { op: "put"; kind: "floor" | "poi" | "object"; id: string; value: Record<string, unknown> }
  | { op: "delete"; kind: "floor" | "poi" | "object"; id: string };
export function applyOps(content: Content, ops: Op[]): Content;              // murni, tidak mengubah masukan
export function inverseOps(before: Content, ops: Op[]): Op[];                // applyOps(applyOps(c, o), inverse) sama dengan c
export function createQueue(send: (revision: number, ops: Op[]) => Promise<{ revision: number }>, start: number): ContentQueue;
export type ContentQueue = { push(ops: Op[]): Promise<void>; pending(): number; reset(revision: number): void };
export function filterPois(pois: Poi[], options: { query: string; categories: string[]; floorId: string | null }): Poi[];
```

- `useMapSetContent(mapSetId)` mengembalikan `{ data, content, edit(ops, label), undo, redo, canUndo, canRedo, saveState: "saved" | "saving" | "error", reload }`.

- [ ] **Step 1: Tulis tes yang gagal.** `inverseOps` untuk tambah, ganti, hapus, dan campuran berurutan pada `id` yang sama. Tiga `push` beruntun mengirim `revision` 5, 6, 7 satu per satu. `push` kedua gagal: yang ketiga tidak dikirim dan ikut ditolak, dan `pending()` menjadi 0. `filterPois` mencocokkan nama dan nama lain tanpa membedakan huruf besar, dan `floorId: null` berarti semua lantai.
- [ ] **Step 2:** `node --test "lib/mapset/*.test.ts"` gagal karena modul belum ada.
- [ ] **Step 3:** Implementasi fungsi murni, lalu hook. Galat selain 409 dan 409 sama-sama memuat ulang isi dari server.
- [ ] **Step 4:** Tes dan `npx tsc --noEmit` lulus.
- [ ] **Step 5: Commit** `feat(mapset): isi draf MapSet dengan undo dan antrean simpan`

### Task 2: Area jalan per lantai

**Files:**
- Create: `web/lib/mapset/floorBake.ts`, `floorBake.test.ts`, `floorWorker.ts`, `web/components/mapset/useFloorBake.ts`

**Interfaces:**
- Consumes: `bakeWalkable`, `glbTriangles`, `applyPose`, `composePose`, `encodeBits`, `cellOn`.
- Produces:

```ts
export type BakeMember = { entryId: number; positionsG: Float32Array; indices: Uint32Array; pose: Pose4;
  floorZ: number | null; cameraZ: number | null };   // keduanya dalam M
export function floorGrid(bounds: { min: Vec3; max: Vec3 }[]): GridGeom | null;   // spec bagian 3, null bila terlalu besar
export async function bakeFloor(members: BakeMember[], objects: SetObject[], params: NavParams):
  Promise<{ grid: NavGrid; floorZ: number; members: { entryId: number; floorZ: number }[]; ms: number } | null>;
```

- **Tinggi lantai tiap peta.** Bila `members[].floor_z` dari `GET /content` terisi, pakai dan kirim balik angka itu persis, jangan ditaksir ulang. Server membandingkannya tepat, beda 1 mm saja sudah 409 `map inputs changed`. Bila null (peta baru atau mesh-nya berganti), taksir dari mesh dengan `cameraZ`, yaitu `camera_z_median` dari `GET /api/areas/{area_id}/nav-settings` ditambah `pose.tz`. `estimateFloorZ` tanpa tinggi kamera selalu gagal dengan `floor not found`. `floorZ` lantai sama dengan milik anggota pertama yang bisa dipakai, menurut urutan `members` dari server.
- `useFloorBake({ floorId, members, objects, params })` mengembalikan `{ result, status: "idle" | "baking" | "ready" | "error", key }`. `key` mengenali masukan (objek, pose, sha mesh), dan `result` hanya dipakai bila kuncinya masih sama.

- [ ] **Step 1: Tulis tes yang gagal** dengan lantai sintetis:
  - Satu peta 12 x 3 m memberi luas 12 x 3 dikurangi radius, toleransi 5%.
  - Dua peta bertumpuk, salah satunya berputar 90 derajat, memberi satu komponen.
  - Satu kotak `obstacle` di daerah bertumpuk menutup selnya di hasil gabungan. Ini tes inti spec bagian 3.
  - Celah 0,7 m di satu peta tertutup oleh satu `walkable`.
  - Anggota dengan `floorZ` terisi mengembalikan angka yang sama persis. Anggota dengan `floorZ` null dan `cameraZ` 1,3 m di atas lantai sintetis mengembalikan tinggi lantai itu, toleransi 1 cm. Keduanya null: peta itu dilewati dengan alasan, peta lain tetap dihitung.
  - Peta kedua tanpa segitiga dilewati, hasil sama dengan satu peta. Tidak ada peta yang bisa dihitung memberi `null`.
  - `floorGrid`: titik asal kelipatan 0,1 dan stabil saat satu peta kecil ditambahkan di tengah. Lantai 150 x 100 m memakai sel 0,2. Lantai 300 x 300 m memberi `null`.
- [ ] **Step 2:** Gagal karena modul belum ada.
- [ ] **Step 3:** Implementasi. Worker menyimpan mesh per sha, jadi mesh dikirim sekali dan suntingan berikutnya hanya mengirim objek dan pose. Permintaan ditunda 300 ms dan hanya yang terbaru dihitung.
- [ ] **Step 4:** Tes dan `tsc` lulus. Catat `ms` untuk kasus dua peta.
- [ ] **Step 5: Commit** `feat(mapset): hitung area jalan satu lantai dari beberapa peta`

### Task 3: Kerangka per lantai dan penyiapan

**Files:**
- Create: `web/components/mapset/FloorSwitcher.tsx`, `SetupPanel.tsx`, `ContentHierarchy.tsx`
- Modify: `MapSetEditor.tsx`, `MapSetViewport.tsx`, `web/app/mapset/page.tsx`, i18n

- [ ] **Step 1:** MapSet belum terkelola menampilkan `SetupPanel`: usulan lantai yang bisa diganti nama, diurutkan, dan dipindah petanya, jumlah POI dan objek yang dipindahkan, dan kalimat "Pengunjung tidak terpengaruh sampai kamu menerbitkan." Setelah berhasil, tampilkan yang digabung, diganti nama, dan dilewati.
- [ ] **Step 2:** `FloorSwitcher` selalu terlihat di viewport: urutan lantai, penanda masalah, tambah, ganti nama, urutkan, hapus. `?floor=` di alamat mengikuti pilihan. Tombol `[` dan `]` berpindah lantai.
- [ ] **Step 3:** Viewport menampilkan mesh, area jalan, POI, dan objek lantai aktif saja. Pilihan "Tampilkan lantai lain" menambah mesh lantai lain tembus pandang tanpa bisa diklik. Mesh lantai yang tidak tampil tidak dimuat.
- [ ] **Step 4:** `ContentHierarchy` menampilkan Peta, Objek, dan POI lantai aktif, dengan kotak cari, penyaring kategori, dan pilihan "Semua lantai". Daftar 500 POI tetap lancar digulir.
- [ ] **Step 5:** Peta tanpa lantai tampil di bagian "Belum ditempatkan" dengan usulan lantai. Bila `floor_z` peta itu null, usulan memakai tinggi kamera dikurangi 1,3 m. Hal yang sama berlaku untuk `setup.unplaced` di `SetupPanel`. Pose, registrasi, versi, dan penghubung tetap bekerja seperti sekarang.
- [ ] **Step 6: Commit** `feat(mapset): editor gedung per lantai`

### Task 4: Sunting POI dan objek

**Files:**
- Create: `web/components/mapset/PoiInspector.tsx`, `ObjectLayer.ts` (entitas objek PlayCanvas)
- Modify: `MapSetEditor.tsx`, `MapSetViewport.tsx`, i18n

- [ ] **Step 1:** "+ POI" dan "+ Objek" (lima preset `presetObject`) menempatkan isi di lantai aktif pada `floorZ` lantai. Klik yang tidak mengenai mesh memakai bidang lantai, supaya tambalan bisa dipasang di celah.
- [ ] **Step 2:** Inspektor objek memakai ulang `Inspector` editor area. `PoiInspector` memuat nama, kategori, nama lain, posisi, dan lantai.
- [ ] **Step 3:** Gizmo pindah, putar (sumbu tegak), dan skala untuk objek, serta pindah mendatar untuk POI, dengan aturan bulat dan batas yang sama dengan `transformPatch` di `Viewport.tsx`.
- [ ] **Step 4:** Salin, tempel, duplikat, hapus, undo, dan redo untuk POI dan objek. Tempel di lantai lain memakai `floorZ` lantai itu. Pintasan sama dengan editor area.
- [ ] **Step 5:** Non-admin bisa memilih dan melihat, tidak bisa mengubah.
- [ ] **Step 6:** Ganti lantai, Escape, atau 409 membatalkan alat, seretan, dan formulir POI baru.
- [ ] **Step 7: Commit** `feat(mapset): sunting POI dan objek satu gedung`

### Task 5: Periksa, uji rute, terbitkan

**Files:**
- Create: `web/components/mapset/PublishContentDialog.tsx`, `PublicationHistory.tsx`
- Modify: `MapSetEditor.tsx`, `MapSetRoutePanel.tsx`, `web/lib/mapset/problems.ts`, `routeTest.ts`, i18n

- [ ] **Step 1:** Panel Masalah dari `/content/check` dengan grid draf, dikelompokkan per lantai. Memilih masalah memindahkan lantai dan kamera. Lantai yang belum pernah dibuka di sesi ini dihitung di latar, satu per satu.
- [ ] **Step 2:** Uji rute memakai grid dan POI draf lantai aktif dengan `planRoute`. Tujuan di lantai lain menjelaskan bahwa pindah lantai memakai tombol di HP.
- [ ] **Step 3:** Terbitkan hanya aktif bila tersimpan, semua lantai berstatus `ready`, dan tidak ada pose draf. Dialog merangkum per lantai: luas bertambah dan berkurang, POI tambah, ubah, hapus, dan daftar peringatan. `blocking` mematikan tombol dengan alasannya. Lantai yang semua petanya sedang tidak bisa dipakai (misalnya berpose basi) juga menghasilkan `no_walkable` dan menahan seluruh gedung, jadi pesannya menyebut dua jalan keluar: perbaiki pose peta itu, atau lepaskan petanya dari lantai.
- [ ] **Step 4:** 409 `map inputs changed` memuat ulang masukan, menghitung ulang, lalu meminta konfirmasi lagi.
- [ ] **Step 5:** Riwayat terbitan dengan tombol Pulihkan, dan penanda bila yang dilayani bukan yang terbaru.
- [ ] **Step 6: Commit** `feat(mapset): terbitkan satu gedung dari draf`

### Task 6: Satu pintu dan pembersihan

**Files:**
- Modify: `web/app/area/page.tsx`, `web/app/mapset/page.tsx`, `web/app/maps/page.tsx`, `web/app/calibration/page.tsx`, `web/components/editor3d/Editor3D.tsx`, `Viewport.tsx`, `Hierarchy.tsx`, `ProblemsPanel.tsx`, `RoutePanel.tsx`, `MapSetInspector.tsx`
- Delete: `MapSetMemberEditor.tsx`, `PublishRoomsDialog.tsx`, `web/lib/mapset/context.ts`, `rooms.ts`, dan tesnya, beserta properti `context` dan `backdrop` di editor area

- [ ] **Step 1:** `/area/?id=` milik anggota MapSet terkelola dan `/mapset/?id=&edit=` diganti ke `/mapset/?id=&floor=`. Tautan di halaman Peta dan Kalibrasi menuju tempat yang sama.
- [ ] **Step 2:** Menu peta terpilih: Kalibrasi, Foto pemindaian (klik titik M, dibawa ke G peta itu), dan "Keluar dari mode gedung" di menu MapSet dengan konfirmasi berisi jumlah isi yang dihapus.
- [ ] **Step 3:** MapSet yang belum terkelola hanya menawarkan Penyiapan. POI dan objek per peta tidak lagi disunting dari susunan peta.
- [ ] **Step 4:** Hapus kode di atas. `rg "MapSetMemberEditor|backdrop|leakyObstacles|carryItem|PublishRoomsDialog"` di `web/` kosong.
- [ ] **Step 5: Commit** `refactor(mapset): satu editor untuk seluruh gedung`

### Task 7: Pemeriksaan browser dan penutup

- [ ] **Step 1:** Jalankan tabel ini di server coba (perintah di tiket), dengan satu tangkapan layar per baris:

| # | Langkah | Yang harus terlihat |
| --- | --- | --- |
| 1 | Buka MapSet yang belum disiapkan | Usulan dua lantai: Koridor A dan B bersama, Lantai Atas sendiri. 5 POI dipindahkan |
| 2 | Siapkan, lalu buka `/area/?id=koridor-b` | Langsung berpindah ke MapSet di lantai bawah |
| 3 | Masalah lantai bawah | Pulau di sisi Gudang dan tujuan Gudang terputus |
| 4 | Tambal celah (M sekitar x 10,5, y 8,35), tanpa menerbitkan | Masalah hilang, uji rute draf dari Lift ke Gudang berhasil |
| 5 | Pasang satu Penghalang di daerah bertumpuk (M sekitar x 10,5, y 1,5) | Area jalan terpotong di titik itu tanpa memasang dua kali |
| 6 | Undo lima kali, redo lima kali | Isi dan area jalan mengikuti, tanpa galat |
| 7 | Pindah ke Lantai Atas, tambah POI berkategori dan bernama lain, cari dengan nama lainnya di "Semua lantai" | Ditemukan, dan memilihnya memindahkan lantai |
| 8 | Terbitkan | Ringkasan dua lantai, lalu tersimpan sebagai terbitan pertama |
| 9 | Hapus satu POI, terbitkan, lalu Pulihkan terbitan pertama | Riwayat menandai yang dilayani. Draf tetap tanpa POI itu |
| 10 | Geser pose Koridor B 0,5 m dan simpan | POI tidak bergeser, area jalan dihitung ulang |
| 11 | Buka dua tab, sunting di keduanya | Tab kedua memberi tahu dan memuat ulang, tidak ada yang tertimpa |
| 12 | Cari tautan ke editor per peta untuk anggota | Tidak ada |

- [ ] **Step 2:** Seluruh tes web, `tsc`, build, dan seluruh tes server lulus.
- [ ] **Step 3: Commit** `docs(mapset): panduan editor gedung` bila `deploy/README.md` perlu disesuaikan.
