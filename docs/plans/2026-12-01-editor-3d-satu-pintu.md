# Editor area hanya 3D: rencana implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Membuat, mengganti nama, menghapus POI, uji rute, dan foto scan bisa dikerjakan di editor 3D, lalu tab 2D
dihapus setelah uji pakai Bagus.

**Architecture:** Fitur dipindah ke `web/components/editor3d/` memakai endpoint area yang sudah ada (tanpa perubahan
server). Perintah ruangan masuk `CommandStack` dengan referensi id yang bertahan saat hapus lalu undo. Satu "alat
klik" di Editor3D menentukan arti klik di viewport (objek, POI, titik mulai rute, foto). Logika simulasi jalan
dipindah dari halaman 2D ke `web/lib/` dan dipakai keduanya.

**Tech Stack:** Next.js 16.3.8, React, PlayCanvas 2.23.3, TypeScript, `node --test` (Node 26, type stripping).

**Spec:** `docs/specs/2026-11-30-editor-3d-satu-pintu-design.md` (PR #122).

## Global Constraints

- Worktree `D:/wt/editor-3d-only`. Tiap irisan satu cabang dan satu PR, bertumpuk: irisan 1 (Task 1-2) dari
  `docs/editor-3d-only`, irisan berikutnya dari cabang irisan sebelumnya. Commit, push, dan PR hanya atas perintah
  Bagus, tanpa atribusi AI. Tidak merge.
- Tanpa perubahan server dan tanpa dependensi npm baru. Endpoint yang dipakai: `areaApi.addRoom`, `editRoom`,
  `deleteRoom`, `route`, dan `photoUrl` di `web/lib/api.ts`.
- Area wajib punya mesh (spec keputusan 1); tanpa mesh, perilaku sekarang ("Area ini belum punya mesh") tetap sampai
  Task 6.
- Nama POI: dipangkas, 1 sampai 80 karakter (sama dengan `Name` di `server/area_api.py`), unik per area (server 409).
- Uji rute dan foto scan boleh untuk non-admin; membuat, mengganti nama, menghapus, dan memindah POI hanya admin.
- Konstanta simulasi sama dengan aplikasi ponsel: `ARRIVE_M = 1.0`, `WALK_MPS = 1.0`.
- Garis rute digambar 0,05 m di atas `floorZ`.
- Teks UI lewat i18n id dan en; pakai kunci `area.*` yang sudah ada bila maknanya sama (`area.cameraFacing`,
  `area.scanPhotoAlt`, `area.noScanPhotoYet`, `area.toastArrived`).
- Cek tiap task: `cd web; node --test lib/` dan `npm run build`. Tanpa em dash. Repo publik: tanpa data pribadi.
- **Cek browser HANYA di server dev lokal** (`python -m spike.editor_dev_server`, langkah persiapan dan "Mulai satu
  sesi" di `docs/uji-pakai-editor-3d.md`, `http://127.0.0.1:8765/area/?id=floor10-dev`). JANGAN membuka dashboard
  produksi atau PC lab: membuat dan menghapus POI di sana mengubah data area yang dilayani. Batas server dev: pengguna
  selalu admin, dan foto scan selalu 404 (tidak ada `thumbs`). Uji rute lokal butuh bake tersimpan: tekan Terbitkan
  sekali di editor dev sebelum uji rute. Cek non-admin dan foto yang benar-benar muncul pindah ke Task 7 (Bagus, PC lab).

## Review Focus

1. **Nama POI ganda**: 409 server tidak boleh dibaca sebagai konflik revisi (`run()` menyetel `stale` untuk 409); nama
   dicek dulu di klien dan ditolak dengan pesan. Tes `roomNameTaken ...` (Task 1), cek browser (Task 2).
2. **Hapus POI, undo, lalu undo pemindahan sebelumnya**: perintah lama harus memakai id baru hasil buat ulang. Tes
   `delete room then undo then undo earlier move uses new id` (Task 1).
3. **Uji rute saat draf bake basi**: 409 `bake is stale` dari `/route` ditampilkan sebagai pesan, bukan memicu
   banner muat ulang. Rute dipanggil di luar `run()` (Task 4, cek browser).
4. **Klik di luar mesh dengan alat POI atau rute**: tidak membuat POI atau titik mulai di koordinat tak hingga;
   `Viewport` sudah mengabaikan sinar yang tidak mengenai bidang lantai. Cek browser (Task 2, Task 4).
6. **POI baru langsung terpilih**: `run()` memeriksa pilihan dengan `rooms` dari closure render lama, jadi POI yang
   baru dibuat (atau dibuat ulang lewat undo) tidak ditemukan dan pilihan jadi kosong. Cek browser (Task 2).
5. **Foto diklik berulang**: object URL lama dicabut; galat 404 menampilkan `area.noScanPhotoYet`. Cek browser
   (Task 5).

---

### Task 1: Perintah POI dengan id yang bertahan

**Files:**
- Modify: `web/lib/navbake/commands.ts` (ganti `moveRoomCmd`), `web/lib/navbake/editorLogic.ts`
- Test: `web/lib/navbake/commands.test.ts`, `web/lib/navbake/editorLogic.test.ts`

**Interfaces:**
- Produces (`commands.ts`):
  - `type RoomRef = { id: number }`: objek bersama semua perintah untuk satu POI; `id` diperbarui saat POI dibuat
    ulang.
  - `type RoomsApi = Pick<typeof areaApi, "addRoom" | "editRoom" | "deleteRoom">` (tipe struktural, tanpa impor
    runtime `areaApi`).
  - `type RoomSink = { upsert(room: Room, previousId?: number): void; remove(roomId: number): void }`.
  - `addRoomCmd(api: RoomsApi, areaId: string, ref: RoomRef, input: Omit<Room, "id">, sink: RoomSink): Command`
  - `renameRoomCmd(api, areaId, ref, before: string, after: string, sink): Command`
  - `deleteRoomCmd(api, areaId, ref, snapshot: Room, sink): Command` (revert membuat ulang dengan nama dan posisi
    `snapshot`, lalu `ref.id = baru` dan `sink.upsert(room, idLama)`)
  - `moveRoomCmd(api, areaId, ref, before: XY, after: XY, sink): Command` (tanda tangan lama dengan `roomId: number`
    dan `onChange` dihapus; satu-satunya pemanggil adalah `Editor3D`)
- Produces (`editorLogic.ts`): `validRoomName(name: string): boolean` (pangkas, 1 sampai 80 karakter Unicode),
  `roomNameTaken(rooms: Room[], name: string, exceptId?: number): boolean` (bandingkan setelah dipangkas, peka
  huruf besar kecil seperti server).

- [ ] **Step 1:** Tes di `commands.test.ts`: ganti tes `move room ...` ke tanda tangan baru;
  `add room then undo then redo recreates under same ref` (redo memberi id baru, `ref.id` ikut, `sink.upsert`
  dipanggil dengan id lama); `rename room applies and reverts name`;
  `delete room then undo then undo earlier move uses new id` (pindah id 7, hapus, undo hapus -> server memberi id 9,
  undo pindah memanggil `editRoom("floor10", 9, {x, y})`); `failed rename leaves stacks unchanged`. Di
  `editorLogic.test.ts`: `roomNameTaken ignores self and trims` dan `validRoomName` untuk `""`, `"   "`,
  80 dan 81 karakter (hitung code point, misalnya 80 emoji lulus).
- [ ] **Step 2:** `cd web; node --test lib/navbake/`. Expected: FAIL (fungsi belum ada).
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `node --test lib/` lulus.
- [ ] **Step 5 (commit atas izin):** `feat(web): perintah POI dengan id yang bertahan setelah undo`

---

### Task 2: POI buat, ganti nama, hapus di editor 3D (irisan 1)

**Files:**
- Modify: `web/components/editor3d/Editor3D.tsx`, `Toolbar.tsx`, `Inspector.tsx`, `Viewport.tsx`,
  `web/lib/i18n/id.ts`, `en.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces: `type ClickTool = { kind: "object"; preset: PresetKind } | { kind: "room" } | { kind: "route" } |
  { kind: "photo" } | null` di `Editor3D.tsx`, menggantikan state `preset`. `Viewport` tetap menerima `placing`
  (`= tool !== null`) dan `onPlace(point)`; `Editor3D.place` membaca `tool.kind`.
- Syarat per alat di `place`: `object` butuh `canEdit`, `result`, dan tidak `locked` (seperti sekarang); `room` butuh
  `canEdit` dan tidak `locked`, TIDAK butuh bake; `route` dan `photo` tanpa syarat admin dan bake.
- `Viewport` cabang `placing` saat ini mensyaratkan `result` (tanpa bake, klik jatuh ke pemilihan objek). Ubah agar
  `placing` cukup, dengan bidang cadangan `result?.floorZ ?? bounds.min[2]` (nilai yang sama dengan `floorZ` di
  komponen).
- `Editor3D` menyimpan `roomRefs: Map<number, RoomRef>` (ref per id; dibuat bila belum ada; dipindah ke kunci baru
  saat `sink.upsert` membawa `previousId`) dan `roomsRef` (daftar POI terkini yang diperbarui `sink`), dipakai `run()`
  untuk memeriksa pilihan menggantikan `rooms` dari closure. `reload()` mengosongkan `roomRefs` bersama tumpukan dan
  menyetel alat ke `null`.

- [ ] **Step 1:** Toolbar: tombol "+ POI" (admin) memilih `{ kind: "room" }`; Delete aktif juga saat POI terpilih.
  Escape membatalkan alat (tangani Escape sebelum pemeriksaan `canEdit`, karena alat rute di Task 4 juga dipakai
  non-admin).
- [ ] **Step 2:** Klik dengan alat POI: Inspector menampilkan isian nama POI baru di titik `[x, y]` dengan Simpan dan
  Batal; Simpan menolak nama tidak valid atau sudah dipakai (`roomNameTaken`) dengan pesan di isian, lalu
  `run(() => stack.do(addRoomCmd(...)))` dan memilih POI baru.
- [ ] **Step 3:** Inspector POI: nama bisa disunting (Enter atau blur menyimpan lewat `renameRoomCmd`, dengan cek yang
  sama); tombol Hapus dan tombol Delete toolbar memakai `deleteRoomCmd`. `moveRoom` memakai `moveRoomCmd` baru.
- [ ] **Step 4:** `node --test lib/`, `npm run build`.
- [ ] **Step 5:** Cek browser di server dev lokal (desktop dan 390 px): tambah POI (langsung terpilih), nama ganda
  (pesan, tanpa banner basi), ganti nama, hapus lalu undo lalu redo, pindah lalu undo, tambah POI saat bake masih
  berjalan, klik di luar mesh dengan alat POI (tidak terjadi apa-apa), tab 2D menampilkan POI yang sama setelah
  pindah tab.
- [ ] **Step 6 (commit dan PR irisan 1 atas izin):** `feat(web): buat, ganti nama, dan hapus POI di editor 3D`

---

### Task 3: Simulasi jalan sebagai fungsi bersama

**Files:**
- Create: `web/lib/routeWalk.ts`, `web/lib/routeWalk.test.ts`
- Modify: `web/app/area/page.tsx` (hapus `dist`, `ARRIVE_M`, `WALK_MPS`, isi loop `simulate`; pakai `routeWalk`)

**Interfaces:**
- Produces: `ARRIVE_M = 1.0`, `WALK_MPS = 1.0`, `pointAlong(points: XY[], meters: number): XY` (jarak 0 = titik
  pertama, melewati panjang total = titik terakhir, segmen nol tidak membagi nol), `arrived(p: XY, target: XY):
  boolean` (`< ARRIVE_M`).

- [ ] **Step 1:** Tes: `pointAlong` di awal, di tengah segmen kedua, melewati ujung, segmen panjang nol, satu titik;
  `arrived` di 0,99 dan 1,0 m.
- [ ] **Step 2:** `node --test lib/routeWalk.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implementasi, lalu halaman 2D memakai fungsi ini (perilaku tidak berubah).
- [ ] **Step 4:** `node --test lib/`, `npm run build`; cek browser uji rute dan simulasi di tab 2D masih tiba.
- [ ] **Step 5 (commit atas izin):** `refactor(web): simulasi jalan uji rute jadi fungsi bersama`

---

### Task 4: Uji rute di editor 3D (irisan 2)

**Files:**
- Modify: `web/components/editor3d/Editor3D.tsx`, `Toolbar.tsx`, `Viewport.tsx`, i18n
- Create: `web/components/editor3d/RoutePanel.tsx`

**Interfaces:**
- Consumes: `ClickTool` (Task 2), `routeWalk` (Task 3).
- `Viewport` props baru: `route: XY[] | null`, `marker: XY | null`; garis dan penanda digambar di `floorZ + 0.05`
  dalam kerangka tampilan `buildingToPlayCanvas` yang sudah ada.
- `RoutePanel({ rooms, start, roomId, result, onRoom, onTest, onSimulate })` di kolom kanan saat alat rute aktif.

- [ ] **Step 1:** Toolbar: tombol "Uji rute" untuk semua pengguna memilih `{ kind: "route" }`; klik menetapkan titik
  mulai (menghapus rute lama).
- [ ] **Step 2:** RoutePanel: pilih POI tujuan, Uji memanggil `areaApi.route` langsung (BUKAN lewat `run()`), hasil
  `unreachable` dan galat (termasuk 409 bake basi) tampil sebagai pesan di panel; Simulasikan menggerakkan penanda
  dengan `pointAlong` per frame dan berhenti saat `arrived`, menampilkan `area.toastArrived`.
- [ ] **Step 3:** Viewport menggambar rute dan penanda; animasi dibatalkan saat alat berganti atau komponen dilepas.
- [ ] **Step 4:** `node --test lib/`, `npm run build`.
- [ ] **Step 5:** Cek browser di server dev lokal: rute sampai tiba, rute tak terjangkau, draf basi (ubah objek setelah
  terbit, lalu uji rute: pesan `bake is stale` di panel), klik di luar mesh. Non-admin (bisa uji rute, tidak melihat
  alat POI) dicek di Task 7.
- [ ] **Step 6 (commit dan PR irisan 2 atas izin):** `feat(web): uji rute dan simulasi jalan di editor 3D`

---

### Task 5: Foto scan di editor 3D (irisan 3)

**Files:**
- Modify: `web/components/editor3d/Editor3D.tsx`, `Toolbar.tsx`, i18n
- Create: `web/components/editor3d/PhotoPanel.tsx`

- [ ] **Step 1:** Toolbar: tombol "Foto scan" untuk semua pengguna memilih `{ kind: "photo" }` (keputusan Claude: alat
  terpisah, bukan klik bawaan, karena klik bawaan di 3D memilih objek). Klik memanggil `fetch(photoUrl(areaId,
  [x, y]))`.
- [ ] **Step 2:** PhotoPanel di kolom kanan: gambar dengan `area.scanPhotoAlt`, arah dari header `x-heading-deg` dengan
  `area.cameraFacing`; 404 menampilkan `area.noScanPhotoYet`; object URL sebelumnya dicabut setiap foto baru dan saat
  panel ditutup.
- [ ] **Step 3:** `npm run build`; cek browser di server dev lokal: klik berulang dan pesan 404 (server dev tidak punya
  foto). Foto yang benar-benar muncul beserta arah kamera dicek di Task 7.
- [ ] **Step 4 (commit dan PR irisan 3 atas izin):** `feat(web): foto scan terdekat di editor 3D`

---

### Task 6: Status mesh untuk area tanpa mesh (tertahan)

Prasyarat: Task 6 dan 7 rencana mesh-worker (field `mesh_status`, `mesh_stage`, `mesh_error`, `mesh_stale`,
`mesh_waiting_alignment`, dan `POST /api/versions/{id}/mesh`) sudah di `main`. Sebelum itu, pesan "Area ini belum
punya mesh" yang ada tetap dipakai.

- [ ] **Step 1:** `Editor3D` saat `!settings.mesh.available`: tampilkan status mesh versi aktif dan tombol "Bangun
  ulang mesh" untuk admin, memakai tipe dan fungsi dari Task 7 mesh-worker.
- [ ] **Step 2:** `npm run build`; cek browser dengan versi berstatus antre, berjalan, gagal, menunggu penyelarasan.
- [ ] **Step 3 (commit atas izin):** `feat(web): status mesh di editor area tanpa mesh`

---

### Task 7: Uji pakai (Bagus)

- [ ] Bagus menyunting satu area dari nol hanya dengan editor 3D: POI, objek, bake, terbit, uji rute, uji di HP.
- [ ] Di PC lab: akun non-admin bisa uji rute dan melihat foto scan tetapi tidak melihat alat POI; foto scan muncul
  dengan arah kamera yang masuk akal.
- [ ] Temuan dicatat; yang menghalangi diperbaiki sebelum Task 8.
- [ ] Bagus menyatakan lulus di chat (gerbang Task 8).

---

### Task 8: Hapus tab 2D (irisan 4)

Prasyarat: Task 6 DAN Task 7 selesai. Tanpa Task 6, area yang belum punya mesh kehilangan seluruh editornya begitu 2D
dihapus.

**Files:**
- Modify: `web/app/area/page.tsx` (langsung `Editor3D`, tanpa tombol 2D/3D, tanpa state dan aksi 2D),
  `web/lib/api.ts` (hapus `planImageUrl`, `areaApi.plan`, aksi `strokes` bila tidak ada pemanggil lain), i18n
  (hapus kunci `area.*` yang tidak lagi dipakai)
- Delete: `web/components/AreaMap.tsx` bila tidak ada pemanggil lain (cek dengan pencarian sebelum menghapus)

- [ ] **Step 1:** Cari pemanggil setiap simbol yang akan dihapus (`AreaMap`, `planImageUrl`, `areaApi.plan`,
  `addStroke`, `deleteStroke`, `resetStrokes`, kunci i18n); hapus hanya yang tidak dipakai lagi. Endpoint server tetap
  (spec keputusan 6).
- [ ] **Step 2:** `node --test lib/`, `npm run build`; cek browser halaman area admin dan non-admin, desktop dan 390 px.
- [ ] **Step 3 (commit dan PR irisan 4 atas izin):** `feat(web): halaman area hanya editor 3D`
