# MapSet rencana 6: POI langsung di susunan peta (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin menambah, menggeser, mengganti nama, menghapus, dan menerbitkan POI semua peta langsung dari susunan peta MapSet, dengan lantai yang terlihat.

**Architecture:** Hanya `web/`. Perintah POI, API, dan panel Inspektor milik editor area dipakai ulang. Konversi M ke G, daftar perubahan, dan hasil terbit ada di fungsi murni baru `web/lib/mapset/rooms.ts`. Pemotong plafon dipindah dari `Viewport.tsx` ke modul bersama. `MapSetViewport` mendapat entitas POI sendiri yang bisa dipilih dan digeser.

**Tech Stack:** TypeScript 5.9, Next.js 16 (static export), React 19, PlayCanvas 2.23.3, `node --test`.

**Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` bagian 5, 9.1, 9.2, dan 11.

## Global Constraints

- Tanpa perubahan di `server/`, `tests/`, `web/lib/navcore/`, `web/lib/navar/`, `web/app/nav/`, dan berkas dependensi.
- Yang disimpan selalu G anggota pemilik, dibulatkan 3 desimal. Yang tampil di susunan peta selalu M.
- `/area/` dan mode sunting anggota berperilaku sama seperti sekarang.
- Alat yang ada di susunan peta (pose, penghubung, uji rute) berperilaku sama seperti sekarang.
- Tes lama tidak diubah. Menambah tes di berkas yang sama boleh.
- Teks UI lewat i18n `id.ts` dan `en.ts`, kunci baru berawalan `editor3d.mapset.`, teks kedua bahasa wajib berbeda.
- Komentar berbahasa Indonesia tanpa em dash. Berkas CRLF tetap CRLF. Data uji sintetis. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Jawaban aset 30 detik yang diminta SEBELUM suntingan tiba SESUDAHNYA: POI tidak boleh meloncat balik atau hilang. Tes di Task 1, dipakai di Task 2.
2. Terbit saat salah satu peta punya bake basi: peta lain tetap terbit, yang gagal disebut dengan alasannya. Tes di Task 1, tampilan di Task 4.
3. POI dihapus lalu di-undo mendapat `id` baru: perintah dan pilihan berikutnya harus memakai id baru. Tampilan di Task 3.
4. POI diletakkan atau digeser di anggota yang terputar atau berpose draf: angka G harus cocok dengan titik di mesh. Tes di Task 1.
5. Putaran aset saat gizmo POI sedang diseret: entitas yang diseret tidak boleh dihancurkan. Task 3 Step 2.

---

### Task 1: Fungsi murni POI

**Files:**
- Create: `web/lib/mapset/rooms.ts`, `web/lib/mapset/rooms.test.ts`
- Modify: `web/lib/mapset/context.ts` (bagian ruangan dari `unpublished` memakai `roomChange`)

**Interfaces:**
- Consumes: `applyPose`, `inversePose` (`pose.ts`), `MapSetAssets`, `Room`, `WalkableData`, `ApiError` (`api.ts`).
- Produces:

```ts
export type RoomChange = { added: number; changed: number; removed: number };
export function roomToM(room: Pick<Room, "x" | "y">, pose: Pose4): XY;
export function roomToG(pointM: XY, pose: Pose4): XY;              // dibulatkan 3 desimal
export function roomChange(rooms: Room[], published: MapSetAssets["walkable"]): RoomChange;  // id tujuan = `R${room.id}`
export function hasChange(change: RoomChange): boolean;
export function publishBlock(state: Pick<WalkableData, "source" | "bake_state">): TranslationKey | null;
export function publishFailure(error: unknown): TranslationKey;
/** Data ruangan yang dipakai saat jawaban aset tiba: milik lokal bila ada suntingan setelah permintaan dikirim. */
export function settleRooms(local: Room[], incoming: Room[], generationAtRequest: number, generation: number): Room[];
```

- [ ] **Step 1: Tulis tes yang gagal.** Nilai yang dipaku:
  - `roomToM({x: 6, y: 1.5}, {tx: 12, ty: 0, tz: 0.05, yaw_deg: 90})` adalah `[10.5, 6]`, toleransi 1e-9. `roomToG([10.5, 6], pose)` adalah `[6, 1.5]`. Bolak-balik dengan pose acak berselisih paling besar 0,001 m.
  - `roomChange`: tanpa perubahan `{0,0,0}`. Ganti nama dan geser pada satu POI dihitung `changed: 1`. POI baru `added: 1`, POI terbit yang hilang `removed: 1`. `published === null` dengan dua POI memberi `added: 2`.
  - `publishBlock`: `mesh` dan `fresh` memberi `null`. `mesh` dengan `stale` atau `missing` memberi kunci "area jalan belum terbit". `scan` memberi kunci "masih memakai area jalan scan".
  - `publishFailure`: 409 `bake is stale: bake again` dan `add a room first` memberi kunci masing-masing, galat lain memberi kunci umum.
  - `settleRooms`: generasi sama memakai `incoming`, generasi berbeda mempertahankan `local`.
  - Semua tes `unpublished` yang lama tetap lulus.
- [ ] **Step 2:** `node --test "lib/mapset/*.test.ts"` gagal karena modul belum ada.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Tes dan `npx tsc --noEmit` lulus.
- [ ] **Step 5: Commit** `feat(mapset): logika POI di susunan peta`

### Task 2: Aset yang bisa disunting dan potong plafon

**Files:**
- Create: `web/components/editor3d/ceilingCut.ts`
- Modify: `web/components/mapset/useMemberAssets.ts`, `MapSetMemberEditor.tsx`, `MapSetEditor.tsx`, `MapSetViewport.tsx`, `web/components/editor3d/Viewport.tsx`

**Interfaces:**
- Produces:

```ts
// useMemberAssets.ts
export function useMemberAssets(entries: { id: number; versionId: number | null }[]): {
  assets: Record<number, AreaAssets>;
  updateRooms(entryId: number, update: (rooms: Room[]) => Room[]): void;  // langsung terlihat, menaikkan generasi entri
  reload(): void;                                                          // putaran baru segera, dipakai setelah terbit
};
// ceilingCut.ts: CutMesh, ceilingMeshes, cutCeiling dipindah apa adanya dari Viewport.tsx
```

- [ ] **Step 1:** Pindahkan pemotong plafon ke `ceilingCut.ts` tanpa mengubah isinya. `/area/` dan mode sunting tampil sama.
- [ ] **Step 2:** Ubah bentuk kembalian `useMemberAssets` dan kedua pemakainya. Simpan generasi per entri, baca saat permintaan dikirim, dan terapkan `settleRooms` saat jawabannya tiba.
- [ ] **Step 3:** Di `MapSetViewport`, panggil `ceilingMeshes(entity)` SEBELUM entitas dipasang ke `record.content`, supaya tingginya dalam G dan tidak berubah saat pose digeser. Batas potong tiap anggota adalah `floorZ` anggota itu ditambah satu nilai slider bersama. Anggota tanpa `floorZ` tidak dipotong.
- [ ] **Step 4:** Slider "Potong plafon" (`Slider` yang ada) di samping tombol Bingkai, bawaan 2,3 m, rentang 0,5 m sampai tinggi terbesar semua anggota di atas lantainya. Geser slider ditunda 150 ms seperti di `Viewport.tsx`.
- [ ] **Step 5: Commit** `feat(mapset): potong plafon di susunan peta`

### Task 3: Sunting POI di susunan peta

**Files:**
- Modify: `MapSetEditor.tsx`, `MapSetViewport.tsx`, `MapSetHierarchy.tsx`, `id.ts`, `en.ts`

**Interfaces:**
- Consumes: Task 1 dan 2, `CommandStack`, `addRoomCmd`, `moveRoomCmd`, `renameRoomCmd`, `deleteRoomCmd`, `RoomRef`, `RoomSink` (`navbake/commands.ts`), `roomNameTaken`, `validRoomName` (`navbake/editorLogic.ts`), dan `Inspector` milik editor area.
- Produces: `MapSetSelection` mendapat `{ kind: "room"; entryId: number; roomId: number }`, `MapSetTool` mendapat `"room"`, dan `MapSetViewport` mendapat `onRoomMove(entryId: number, roomId: number, pointM: Vec3)`.

- [ ] **Step 1: Pilih.** POI tampil di Hierarki di bawah anggotanya dan bisa diklik di viewport. Pilihan POI menampilkan `Inspector` editor area dengan `room` berisi koordinat M dan nama anggota pemilik di atasnya. Non-admin melihatnya hanya baca.
- [ ] **Step 2: Entitas.** Keluarkan titik ruangan dari `addOverlays` menjadi entitas tetap per `entryId` dan `roomId`, dengan bentuk yang sama seperti `syncRooms` di `Viewport.tsx`. Perbarui di tempat, jangan dibuat ulang, dan jangan menyentuh entitas yang sedang diseret. Saat alat penghubung atau uji rute aktif, POI tidak menangkap klik.
- [ ] **Step 3: Tambah.** Tombol "+ POI" memakai alat `"room"`: klik mesh, isi nama di `Inspector` (`pendingRoom` dalam M), simpan ke anggota yang diklik. Escape membatalkan. Nama kosong, terlalu panjang, atau sudah dipakai di anggota itu ditolak sebelum dikirim.
- [ ] **Step 4: Geser.** Alat Pindah pada POI terpilih memunculkan gizmo tanpa sumbu tegak. Saat dilepas, titik M dikonversi dengan pose anggota pemilik. Angka di `Inspector` melakukan hal yang sama. Melepas pointer di luar kanvas atau menekan Escape di tengah seretan mengembalikan posisi, memakai mekanisme `discardDrag` yang ada.
- [ ] **Step 5: Ganti nama dan hapus.** Tombol Delete dan tombol Hapus di `Inspector`. Tanpa dialog konfirmasi, karena ada undo.
- [ ] **Step 6: Undo dan redo.** Satu `CommandStack` untuk semua anggota, dengan `RoomRef` per `entryId` dan `id` seperti di `Editor3D`. Tombol dan Ctrl+Z serta Ctrl+Y. Tumpukan tidak menyentuh draf pose. Bila perintah gagal, tampilkan galat, muat ulang aset, dan jangan ubah tampilan.
- [ ] **Step 7: Commit** digabung dengan Task 4.

### Task 4: Terbitkan POI

**Files:**
- Create: `web/components/mapset/PublishRoomsDialog.tsx`
- Modify: `MapSetEditor.tsx`, `id.ts`, `en.ts`

- [ ] **Step 1:** Hitung `roomChange` per anggota dari aset. Bila ada perubahan, tampilkan chip "POI belum terbit: {anggota}" di bilah status dan aktifkan tombol "Terbitkan POI ({jumlah anggota})" untuk admin.
- [ ] **Step 2:** Dialog (`AlertDialog` yang ada) menyebut jumlah tambah, ubah, dan hapus per anggota. Saat dikonfirmasi, untuk tiap anggota berurutan: `areaApi.walkable`, lalu `publishBlock`, lalu `areaApi.publish`. Anggota yang terhalang tidak dikirim.
- [ ] **Step 3:** Dialog tetap terbuka dengan hasil per anggota: terbit, atau alasan gagal dengan tombol "Sunting {label}". Setelahnya panggil `reload()` aset dan segarkan pratinjau gabungan, supaya masalah dan daftar tujuan uji rute ikut berubah.
- [ ] **Step 4: Periksa di browser** dengan server coba (perintah di tiket):

| # | Langkah | Yang harus terlihat |
| --- | --- | --- |
| 1 | Buka susunan peta | Plafon terpotong sesuai slider, lantai ketiga peta terlihat bila ditampilkan sendiri |
| 2 | "+ POI" di Koridor B pada sekitar x 4, y 1,5 (G), nama "Mushola" | POI tampil, di Hierarki ada di bawah Koridor B |
| 3 | Buka `/area/?id=koridor-b` | "Mushola" ada, angkanya G dan jatuh di titik yang sama |
| 4 | Geser "Mushola" lewat angka di Inspektor, tunggu lebih dari 30 detik | Posisinya tidak meloncat balik |
| 5 | Ganti nama, hapus, undo dua kali, redo satu kali | Isi Hierarki sesuai tiap langkah, tanpa galat 404 |
| 6 | Tambah POI bernama "Tangga" di Koridor B, lalu di Koridor A | Yang pertama ditolak, yang kedua diterima |
| 7 | Terbitkan POI | Dialog menyebut Koridor A dan B, keduanya terbit, chip hilang, "Mushola" ada di daftar tujuan uji rute |
| 8 | Di mode sunting Koridor B pasang Penghalang tanpa menerbitkan. Di susunan peta ubah POI di Koridor A dan B, lalu Terbitkan POI | Koridor A terbit, Koridor B gagal dengan alasan area jalan belum terbit dan tombol Sunting |
| 9 | Hapus satu-satunya POI di Lantai Atas, Terbitkan POI | Gagal dengan alasan minimal satu POI, lalu undo mengembalikannya |
| 10 | Alat penghubung dan uji rute, klik tepat di atas POI | Yang terpilih titik di mesh, bukan POI |
| 11 | Geser pose Koridor B tanpa menyimpan, tambah POI di sana, Reset pose | POI menempel di titik mesh yang sama |

- [ ] **Step 5: Commit** `feat(mapset): sunting dan terbitkan POI dari susunan peta`

### Task 5: Pemeriksaan akhir

- [ ] **Step 1:** Seluruh tes web, `tsc`, dan build dijalankan ulang dan lulus.
- [ ] **Step 2:** Betulkan kalimat di `deploy/README.md` bagian MapSet: POI semua anggota disunting dan diterbitkan dari susunan peta, tambalan dan penghalang dari mode sunting.
- [ ] **Step 3: Commit** `docs(mapset): POI di susunan peta`
