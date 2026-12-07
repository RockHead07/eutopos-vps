# Brief serah terima: MapSet 2b, poros putar, Inspector pose, dan salin/potong/tempel di dua editor

Ditulis 2026-12-08 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR. Tiket ini susulan
Rencana 2 dan berdiri sendiri: rincian di bawah adalah rencananya.

---

## C. Context (konteks)

Rencana 2 (editor MapSet) sudah selesai di `feat/mapset-editor` (10 commit, terakhir `6c53766`) dan diverifikasi
Claude: semua tes, `tsc`, dan build lulus, dan sebagian alur sudah dicoba di browser. Uji browser menemukan dua hal,
dan Bagus meminta satu fitur baru (keputusan 8 Des: dipasang di **kedua** editor).

1. **Poros putar.** Pose dirumuskan `p_M = Rz(yaw) p_G + t`, jadi yaw berporos di titik asal G. Rumusnya benar, tetapi
   gedung biasanya jauh dari titik asal G, sehingga mengubah yaw sekitar 180 derajat (lewat isian atau gizmo putar)
   melempar lantai keluar dari layar. Gizmo pun muncul di titik asal G, bukan di lantai. Editor seperti Unity memutar
   objek pada porosnya sendiri.
2. **Label yaw.** Inspector MapSet menaruh isian yaw (berhuruf sumbu `Z`) tepat di bawah isian posisi Z tanpa judul
   kelompok, sehingga tampak dua baris `Z`. Inspector editor area memisahkan "Posisi" dan "Rotasi" dengan `fieldset`
   dan `legend`.
3. **Salin, potong, tempel (Ctrl+C, Ctrl+X, Ctrl+V).**
   - Editor area sudah punya duplikat (Ctrl+D), undo dan redo (`CommandStack`), serta pintasan Q/W/E/R/F/Delete,
     tetapi belum punya salin, potong, dan tempel.
   - Editor MapSet belum punya pintasan keyboard sama sekali dan belum punya undo.

Worktree: `D:/wt/mapset-editor`, cabang `feat/mapset-editor`, HEAD `6c53766`. `LAPORAN-MAPSET-2.md` yang untracked
adalah laporan lama: jangan diubah, jangan dihapus. Perintah web dijalankan dari `D:/wt/mapset-editor/web`.

Baca dulu (kode nyata, bukan ringkasan ini):
- `web/components/editor3d/Editor3D.tsx` (`duplicate`, `remove`, `add`, `addRoom`, penangan `keydown` sekitar baris 610,
  pengecualian fokus pada `input, textarea, select, [contenteditable]`)
- `web/components/editor3d/Toolbar.tsx` (tombol Duplikat dengan `aria-keyshortcuts`), `Inspector.tsx` (`fieldset`
  Posisi dan Rotasi)
- `web/lib/navbake/commands.ts` (`addObjectCmd`, `deleteObjectCmd`, `addRoomCmd`, `deleteRoomCmd`), `editorLogic.ts`
  (`nextPresetNumber`, validasi nama ruangan)
- `web/components/mapset/*` dan `web/lib/mapset/*` (hasil Rencana 2)
- spec `docs/specs/2026-12-07-mapset-multi-lantai-design.md` bagian 9

## O. Objective (tujuan)

Empat task, satu commit per task, urut A sampai D.

### Task A: poros putar di tengah lantai dan kelompok Posisi/Rotasi

**Berkas:** `web/lib/mapset/pose.ts` dan tesnya, `web/components/mapset/MapSetEditor.tsx`, `MapSetViewport.tsx`,
`MapSetInspector.tsx`, i18n.

- Fungsi murni baru di `pose.ts`:
  - `rotateAboutPivot(pose: Pose4, pivotG: Vec3, yawDeg: number): Pose4`. Hasilnya memakai yaw baru (dibungkus
    `wrapYaw`) dan translasi yang membuat `applyPose(hasil, pivotG)` sama dengan `applyPose(pose, pivotG)`.
  - `meshPivot(positionsG: Float32Array): Vec3 | null`. Tengah kotak batas x dan y, dengan z = z terendah. `null` bila
    kosong.
- Poros tiap anggota = `meshPivot` mesh anggota itu (dihitung sekali saat mesh dimuat, di tempat yang sama dengan
  `floorZ`). Tanpa mesh, poros `[0, 0, 0]`.
- Isian yaw di Inspector dan gizmo putar memakai `rotateAboutPivot`, sehingga lantai berputar di tempat. Isian X, Y,
  dan Z tetap menyatakan `t` (nilai yang disimpan server), jadi X dan Y ikut berubah saat yaw diubah. Itu benar.
- Gizmo geser dan putar dipasang di titik poros dalam M (`applyPose(pose, pivotG)`), bukan di titik asal G.
- Inspector anggota: dua `fieldset` dengan `legend` "Posisi" (X, Y, Z) dan "Rotasi" (yaw), mengikuti
  `Inspector.tsx` editor area.

**Tes:**
- `rotateAboutPivot keeps the pivot in place`: untuk pose `{tx: 3, ty: -2, tz: 1, yaw_deg: 20}`, poros `[10, 4, 0]`,
  yaw baru 200, `applyPose` hasil pada poros sama dengan `applyPose` pose lama pada poros (toleransi 1e-9), dan
  `yaw_deg` hasil -160.
- `rotateAboutPivot from identity`: identitas, poros `[10, 0, 0]`, yaw 180 menghasilkan `{tx: 20, ty: 0, tz: 0, yaw_deg: 180}`.
- `meshPivot`: titik `(0,0,1), (4,2,3), (2,-2,0)` menghasilkan `[2, 0, 0]`. Array kosong menghasilkan `null`.

Commit: `fix(web): poros putar anggota di tengah lantai dan kelompok pose`.

### Task B: `web/lib/editorClipboard.ts`

**Berkas:** `web/lib/editorClipboard.ts`, `web/lib/editorClipboard.test.ts`.

Isi salinan disimpan di `localStorage` dengan kunci `eutopos.editor.clipboard`, supaya bisa ditempel di tab lain,
halaman lain, atau area lain. Clipboard sistem operasi tidak dipakai. Gagal membaca atau menulis `localStorage`
diperlakukan sebagai salinan kosong, tanpa melempar galat.

```ts
export type ClipboardItem =
  | { v: 1; kind: "nav-object"; area_id: string; floor_z: number | null; object: NavObjectInput }
  | { v: 1; kind: "room"; area_id: string; room: { name: string; x: number; y: number } }
  | { v: 1; kind: "link"; map_set_id: number; link: Omit<NavLinkData, "id"> }
  | { v: 1; kind: "pose"; map_set_id: number; entry_id: number; pose: Pose4 };
export const CLIPBOARD_KEY = "eutopos.editor.clipboard";
export const PASTE_OFFSET_M = 0.5;
export function writeClipboard(storage: Pick<Storage, "setItem">, item: ClipboardItem): boolean;
export function readClipboard(storage: Pick<Storage, "getItem">): ClipboardItem | null; // bentuk tidak sah -> null
export function copyName(name: string, taken: readonly string[]): string;              // "Tangga" -> "Tangga 2", lalu 3, dst.
export function pasteObject(item: Extract<ClipboardItem, { kind: "nav-object" }>, targetAreaId: string,
  targetFloorZ: number | null, takenNames: readonly string[]): NavObjectInput;
export function pasteRoom(item: Extract<ClipboardItem, { kind: "room" }>, targetAreaId: string,
  takenNames: readonly string[]): { name: string; x: number; y: number };
export function pasteLink(item: Extract<ClipboardItem, { kind: "link" }>, mapSetId: number,
  memberAreaIds: readonly string[], takenNames: readonly string[]):
  { ok: true; body: Omit<NavLinkData, "id"> } | { ok: false; reason: "other_map_set" | "not_members" };
```

Aturan tempel:
- **Area yang sama dengan sumber:** geser `PASTE_OFFSET_M` pada sumbu x, nama lewat `copyName`.
- **Area lain:** x dan y tetap (lantai bertumpuk biasanya sejajar). Untuk objek, tinggi di atas lantai dipertahankan:
  `z_baru = z_lama - floor_z_sumber + floor_z_tujuan` bila kedua `floor_z` diketahui, selain itu z tetap. Objek
  `plane` memakai `floor_z_tujuan` bila diketahui. Nama tetap kecuali bentrok.
- **Penghubung:** hanya untuk MapSet yang sama (`other_map_set` bila beda) dan kedua area ujung masih anggota
  (`not_members` bila tidak). Kedua ujung digeser `PASTE_OFFSET_M` pada x di koordinat G areanya. Nama lewat `copyName`.

**Tes** (nama dan isi pengecekan):
- `read returns null for missing, broken, or unknown items` (null, `"{"`, `{v: 2}`, `kind` tak dikenal)
- `write then read round trips each kind`
- `storage errors become an empty clipboard` (getItem atau setItem melempar)
- `copyName skips taken numbers`: `copyName("Tangga", ["Tangga", "Tangga 2"])` menjadi `"Tangga 3"`
- `pasteObject same area offsets x and renames`
- `pasteObject other area keeps height above floor`: box di z 1,2 dengan floor_z sumber 0,2 dan tujuan 3,4 menjadi z 4,4
- `pasteObject plane uses target floor`
- `pasteRoom renames only on clash`
- `pasteLink refuses other map sets and non-members, offsets both ends`

Commit: `feat(web): papan salin editor lintas area`.

### Task C: salin, potong, tempel di editor area

**Berkas:** `web/components/editor3d/Editor3D.tsx`, `Toolbar.tsx`, i18n.

- Ctrl+C (atau Cmd+C): salin objek nav atau ruangan terpilih. Ctrl+X: salin lalu hapus lewat perintah hapus yang
  sudah ada (bisa di-undo). Ctrl+V: tempel lewat `add` (objek) atau `addRoomCmd` (ruangan), sehingga bisa di-undo
  seperti tambah biasa. Hasil tempel langsung terpilih.
- Pengecualian fokus sama dengan pintasan yang ada: tidak aktif saat mengetik di `input`, `textarea`, `select`, atau
  `contenteditable`, dan tidak aktif saat `!canEdit || locked`. Di dalam isian teks, Ctrl+C/X/V tetap milik browser.
- Isi salinan jenis `link` atau `pose` diabaikan di editor area dengan pesan singkat di status bar.
- Tempel objek ke area tanpa hasil bake mengikuti aturan yang sama dengan tambah objek sekarang (ditolak bila tambah
  ditolak). Pesan galat memakai pola `reportEditorError` yang ada.
- Toolbar: tombol Salin, Potong, dan Tempel (ikon lucide `Copy`, `Scissors`, `ClipboardPaste`) di dekat Duplikat,
  dengan `aria-keyshortcuts`. Tombol Duplikat yang sekarang memakai ikon `Copy` diganti ikon lain yang sesuai
  (misalnya `CopyPlus`) supaya tidak tertukar.
- Ctrl+D tetap seperti sekarang.

Commit: `feat(web): salin, potong, dan tempel objek serta ruangan di editor area`.

### Task D: salin, potong, tempel dan pintasan di editor MapSet

**Berkas:** `web/components/mapset/MapSetEditor.tsx`, toolbar editor MapSet, i18n.

- Penghubung terpilih:
  - Ctrl+C menyalin.
  - Ctrl+X menyalin lalu menghapus lewat `removeLink`.
  - Ctrl+V membuat penghubung baru lewat `pasteLink` dan `addLink`, lalu memilihnya.
  - Karena editor MapSet belum punya undo, potong menampilkan pesan "Dipotong. Tekan Ctrl+V untuk mengembalikan".
- Anggota terpilih:
  - Ctrl+C menyalin pose yang tampil (draf bila ada, kalau tidak pose `applied`).
  - Ctrl+V pada anggota bukan induk mengisi **draf** pose (status "Belum disimpan", tanpa penulisan ke server).
    Pengguna tetap menekan Simpan.
  - Ctrl+V pada induk ditolak dengan pesan.
  - Ctrl+X pada anggota tidak melakukan apa pun selain pesan (anggota tidak bisa dipotong).
- Pintasan lain, mengikuti editor area: Q pilih, W geser, E putar, Escape membatalkan alat aktif (termasuk ujung A
  penghubung yang sedang dipilih), Delete menghapus penghubung terpilih dengan konfirmasi yang sama dengan tombol
  Hapus. Pengecualian fokus dan syarat admin sama dengan editor area.
- Toolbar: tombol Salin, Potong, dan Tempel seperti Task C.

Commit: `feat(web): salin, potong, tempel, dan pintasan di editor MapSet`.

### Selesai berarti

- Task A dan B: setiap tes ditulis dulu dan terlihat GAGAL dengan alasan yang benar, lalu LULUS.
- Task C dan D: `npx tsc --noEmit` dan `npm run build` lulus. Logika baru yang bisa diuji tanpa browser ada di
  `web/lib/` dan diuji.
- Tes lama lulus tanpa diubah. Kalau sebuah tes lama harus berubah, berhenti dan laporkan.
- Akhir: dari `web/`, `node --test lib/*.test.ts lib/**/*.test.ts`, `npx tsc --noEmit`, `npm run build` lulus. Dari akar,
  `uv run pytest -q` tetap lulus (server tidak berubah di tiket ini).

### Di luar cakupan

- Undo di editor MapSet, pilih banyak objek sekaligus, dan clipboard sistem operasi.
- Perubahan server atau API. Semua fitur di tiket ini cukup memakai endpoint yang sudah ada.

## S. Style (gaya kerja)

- **Superpowers.** `superpowers:test-driven-development` untuk Task A dan B serta setiap fungsi murni baru,
  `superpowers:verification-before-completion` sebelum klaim apa pun, `superpowers:systematic-debugging` untuk galat
  yang tidak dimengerti. Ledger di `.superpowers/sdd/2026-12-08-mapset-2b/progress.md`. Setiap penyimpangan dicatat
  sebagai `Ruling: <keputusan>, <alasan>, <biaya bila salah>`.
- **Ponytail.** Pakai ulang yang sudah ada (`CommandStack` dan perintahnya, `add`, `remove`, `nextPresetNumber`,
  validasi nama ruangan, `IconButton`, pola `keydown` yang ada, `applyPose`, `wrapYaw`). Tanpa dependensi baru, tanpa
  abstraksi di luar yang diminta, diff sekecil mungkin yang tetap benar. Jalan pintas yang disengaja diberi komentar
  `ponytail:`. Jalankan `ponytail-review` atas diff sebelum menulis laporan.
- **Lingkungan.** `node_modules` dan `.venv` sudah ada di worktree ini. Kalau perlu memasang ulang, pakai `npm ci` dan
  `uv sync --locked`. Bila gagal karena jaringan, berhenti dan laporkan.
- **Commit.** Commit lokal satu per task di `feat/mapset-editor`, pesan seperti di atas. Tanpa atribusi AI apa pun.
  Jangan push, jangan buat PR, jangan rebase, jangan ubah atau tulis ulang commit lama.
- **Berkas teks.** CRLF untuk semua berkas yang diubah atau dibuat (cek `open(p,'rb').read().count(b'\r\n')`, jangan
  pakai `sed -i`). Komentar bahasa Indonesia, identifier bahasa Inggris, teks UI lewat i18n (`editor3d.*`, isi
  `en.ts` dan `id.ts` bersamaan). Tanpa em dash (cek `chr(0x2014)`).
- **Repo publik.** Tanpa data gedung, nama area nyata, log lapangan, alamat internal, token, atau path lokal pribadi.
- **Batas.** Jangan menyentuh `server/`, `deploy/`, `spike/`, `web/app/nav/`, `web/spike-webxr/`, dan berkas `.env`.
  Jangan menjalankan server dev untuk uji browser. Pemeriksaan browser dikerjakan Claude.

## T. Tone (nada)

Lugas dan jujur. Pisahkan **diuji otomatis**, **dibuktikan kompilasi**, dan **belum dibuktikan** (perilaku di browser:
gizmo di titik poros, pintasan, alur tempel). UI yang hanya lulus kompilasi tidak boleh ditulis seolah sudah berjalan.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim: diff penuh per commit, tes lama terhadap commit `6c53766`, menjalankan tes,
`tsc`, dan build sendiri, membaca setiap `Ruling:`, lalu mencoba kedua editor di browser pada server dev lokal. Setelah
itu Bagus memutuskan push dan PR.

## R. Response (format keluaran)

Tulis `D:/wt/mapset-editor/LAPORAN-MAPSET-2B.md`. Jangan di-commit. Isinya:

1. **Garis dasar:** ringkasan `node --test`, `tsc`, dan `build` sebelum mulai.
2. **Per task:** commit (hash pendek), berkas yang diubah, nama tes dengan kutipan baris hasil GAGAL dan LULUS,
   perilaku yang diimplementasikan dan yang tidak, serta `Ruling:`.
3. **Hasil akhir:** semua perintah di "Selesai berarti" beserta baris ringkasannya.
4. **Temuan `ponytail-review`:** mana yang diperbaiki, mana yang ditunda.
5. **Pemeriksaan berkas:** CRLF dan em dash per berkas, `git status --short`, `git log --oneline 6c53766..HEAD`.
6. **Panduan uji browser untuk Claude:** urutan langkah untuk poros putar, salin/potong/tempel di kedua editor
   (termasuk tempel lintas area dan undo di editor area), dan pintasan.
7. **Belum dibuktikan:** daftar dan saran langkah verifikasi.
