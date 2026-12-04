# Editor 3D layar penuh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Editor 3D menjadi ruang kerja layar penuh ala Unity: bar atas berikon, Hierarchy pohon, viewport luas, Inspector berlipat, panel bawah bertab, status bar, panel bisa diubah ukurannya, satu sistem gaya gelap yang padat.

**Architecture:** Logika `Editor3D.tsx` (state, undo, bake, terbit, kamera) tidak berubah; yang berubah susunan dan gaya. Kerangka baru `EditorWorkspace` (wadah `fixed inset-0`, `react-resizable-panels` v4) menerima slot dari `Editor3D`. Komponen kecil bergaya editor di `web/components/editor3d/ui/` dan token di `editor.css`. Logika murni baru (lebar minimum, penyaring Hierarchy, seret nilai sumbu) di `web/lib/editorUi.ts` dengan tes.

**Tech Stack:** Next.js 16, React 19, Tailwind + shadcn yang ada, `lucide-react` (sudah ada), `react-resizable-panels` v4 (baru), PlayCanvas 2.23.3, `node --test`.

**Spec:** `docs/specs/2026-12-03-editor-ui-layar-penuh-design.md`

Worktree: `D:/wt/editor-ui` (cabang `feat/editor-ui-layar-penuh` dari `origin/main` `c1da548`).

## Global Constraints

- Satu dependensi baru: `react-resizable-panels` versi mayor 4 (API `Group`, `Panel`, `Separator`, `useDefaultLayout`), ditambah lewat `npm install` sehingga `package.json` dan `package-lock.json` berubah. Tidak ada paket lain.
- Ikon hanya dari `lucide-react`. Tanpa emoji di UI.
- Editor memakai palet eutopos dan mengikuti tema terang/gelap dashboard (revisi 4 Des); token di `web/components/editor3d/editor.css` (diimpor oleh `EditorWorkspace`), di bawah kelas akar `.editor3d`, tidak menyentuh `globals.css` selain bila impor wajib lewat sana.
- Ukuran: bar atas 38 px, status bar 24 px, huruf dasar 12 px, tinggi baris 22 px. Hierarchy awal 220 px (180 sampai 360), Inspector awal 270 px (220 sampai 420), panel bawah awal 150 px (100 sampai 400); ketiganya bisa diciutkan; viewport minimum 320 px. Lebar jendela minimum 1024 px.
- Penyimpanan ukuran: `useDefaultLayout` dengan `id` `eutopos.editor3d.cols` dan `eutopos.editor3d.rows`, `onlySaveAfterUserInteractions: true`.
- Pintasan yang ada tidak berubah (W/E/R, F, Escape, Ctrl+Z/Y/D, Delete, kamera proyek 2); tambahan Q untuk alat Pilih.
- Semua teks UI lewat i18n `id` dan `en`; locale id tidak boleh menampilkan istilah alat berbahasa campur (alat memakai ikon + tooltip i18n).
- Uji tiap task dari `web/`: `node --test lib/`, `npx tsc --noEmit --incremental false`, `npm run build`. Berkas CRLF, komentar bahasa Indonesia, identifier Inggris, tanpa em dash.
- Cek browser HANYA di server dev lokal (`python -m spike.editor_dev_server`, `docs/uji-pakai-editor-3d.md`). Tanpa commit, push, merge kecuali Bagus memerintahkan.

## Review Focus

1. Fitur lama hilang atau tak terjangkau setelah penataan ulang: pakai mesh (sumber scan), kalibrasi (admin), uji rute dan simulasi, foto scan, terbitkan, undo/redo, duplikat, hapus, potong plafon, mata lapisan, fokus masalah, fokus objek. Dipaku oleh daftar periksa Task 7 langkah 2 (satu baris per fitur, lulus/gagal).
2. Panel diciutkan atau diubah ukurannya ekstrem lalu dimuat ulang: viewport tetap minimal 320 px dan panel yang diciutkan bisa dibuka lagi dari bar atas. Dipaku oleh Task 2 langkah 4 dan Task 7.
3. Locale en dan id: tidak ada teks yang lupa diterjemahkan (kunci i18n hilang tampil sebagai kunci mentah). Dipaku oleh tes `everyEditorKeyExistsInBothLocales` (Task 1).
4. Alat Pilih (Q) aktif lalu memilih ruangan atau objek: tanpa gizmo, Inspector tetap tampil; berpindah ke W memunculkan gizmo lagi. Dipaku oleh tes mode di Task 3 dan Task 7.
5. Mengetik di kolom cari Hierarchy atau kolom angka Inspector tidak memicu pintasan atau kamera. Dipaku oleh Task 7 langkah 3 (penjaga `input, textarea` yang sudah ada harus mencakup komponen baru).

---

### Task 1: Logika murni, i18n, dan riwayat undo

**Files:**
- Create: `web/lib/editorUi.ts`, `web/lib/editorUi.test.ts`
- Modify: `web/lib/navbake/commands.ts` (getter label), `web/lib/navbake/commands.test.ts` (tes baru saja)
- Modify: `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`

**Interfaces (Produces):**
- `MIN_EDITOR_WIDTH = 1024`; `fitsEditor(width: number): boolean`
- `type TreeItem = { key: string; name: string; group: "layer" | "object" | "room" }`; `filterTree(items: TreeItem[], query: string): TreeItem[]` (trim, tidak peka huruf besar, lapisan selalu ikut, kueri kosong mengembalikan semua)
- `dragAxis(start: number, dxPixels: number, kind: "position" | "rotation" | "size"): number` (0,01 m per piksel untuk posisi dan ukuran, 0,5 derajat per piksel untuk rotasi; ukuran tidak di bawah 0,05; dibulatkan 2 desimal untuk meter dan 1 desimal untuk derajat)
- `CommandStack.history: { undo: string[]; redo: string[] }` (label, lama ke baru)
- Kunci i18n baru di namespace `editor3d.ui.*` untuk semua teks bar atas, tooltip alat (dengan pintasan), Hierarchy, Inspector, tab bawah, status bar, pesan layar minimum.

- [ ] **Step 1: Tes gagal:**

```text
fitsEditorThreshold: fitsEditor(1023) false, fitsEditor(1024) true
filterTreeKeepsLayers: kueri "lift" -> semua item group "layer" + item bernama "Lift" dan "Lift Dosen", bukan "Ruang Rapat"
filterTreeIgnoresCaseAndSpaces: "  LIFT " sama dengan "lift"; "" mengembalikan semua
dragAxisPosition: dragAxis(1, 25, "position") = 1.25
dragAxisRotation: dragAxis(10, 4, "rotation") = 12
dragAxisSizeFloor: dragAxis(0.1, -50, "size") = 0.05
historyLabels: setelah do(A), do(B), undo() -> history.undo ["A"], history.redo ["B"]
everyEditorKeyExistsInBothLocales: setiap kunci yang diawali "editor3d.ui." di id.ts ada di en.ts dan sebaliknya, tidak ada nilai kosong
```

- [ ] **Step 2:** `node --test lib/editorUi.test.ts lib/navbake/commands.test.ts`. Expected: gagal (modul atau getter belum ada).
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `node --test lib/`. Expected: lulus semua.

### Task 2: Kerangka ruang kerja dan panel

**Files:**
- Create: `web/components/editor3d/EditorWorkspace.tsx`, `web/components/editor3d/editor.css`
- Modify: `web/app/area/page.tsx` (editor menjadi isi wadah layar penuh; `PageHead` hilang dari halaman ini), `web/components/editor3d/Editor3D.tsx` (menyusun slot, bukan grid tiga kolom), `web/package.json`, `web/package-lock.json`

**Interfaces:**
- Consumes: Task 1 (`fitsEditor`).
- Produces: `EditorWorkspace({ top, left, viewport, right, bottom, status, onBack }: Record<"top"|"left"|"viewport"|"right"|"bottom"|"status", React.ReactNode> & { onBack: () => void })` dengan kelas akar `.editor3d`, `fixed inset-0`, kunci scroll body selama terpasang; ref imperatif `collapse(panel)` dan `expand(panel)` untuk `"left" | "right" | "bottom"`.

- [ ] **Step 1:** `npm install react-resizable-panels@4` dari `web/`.
- [ ] **Step 2:** `EditorWorkspace` dengan `Group` horizontal (left, viewport, right) di dalam `Group` vertikal (atas: grup horizontal, bawah: panel bawah), ukuran dari Global Constraints, `useDefaultLayout` untuk keduanya. Di bawah 1024 px: pesan `editor3d.ui.minWidth` dan tombol Kembali, editor tidak dirender.
- [ ] **Step 3:** `Editor3D` menyerahkan isi lama ke slot apa adanya (Toolbar ke `top`, Hierarchy ke `left`, Viewport ke `viewport`, Inspector/RoutePanel/PhotoPanel ke `right`, ProblemsPanel ke `bottom`, StatusBar ke `status`); baris pakai mesh, pesan alat, dan galat sementara di bagian atas viewport. Gaya belum diubah.
- [ ] **Step 4:** `node --test lib/`, `tsc`, `npm run build`. Expected: lulus.

### Task 3: Bar atas berikon dan alat Pilih

**Files:**
- Create: `web/components/editor3d/ui/` (`IconButton.tsx`, `ToolGroup.tsx`, `Menu.tsx` atau memakai `dropdown-menu` shadcn yang ada, `Chip.tsx`)
- Modify: `web/components/editor3d/Toolbar.tsx` (ditulis ulang), `web/components/editor3d/Viewport.tsx` (`TransformMode` tambah `"select"`: tanpa gizmo), `web/components/editor3d/Editor3D.tsx` (Q memilih alat Pilih; ruangan tetap dipaksa `move` seperti sekarang kecuali alat Pilih)

**Interfaces:**
- Consumes: Task 2 slot `top`.
- Produces: `type TransformMode = "select" | "move" | "rotate" | "scale"`; tombol bar atas sesuai spec 5.2 dengan ikon lucide (`MousePointer2`, `Move`, `RotateCw`, `Scaling`, `Plus`, `MapPin`, `Undo2`, `Redo2`, `Copy`, `Trash2`, `Route`, `Camera`, `Ellipsis`, `Upload` atau setara), tooltip i18n berisi pintasan.

- [ ] **Step 1:** Bar atas sesuai spec 5.2: Kembali, nama area dan versi, alat, tambah, undo/redo, duplikat/hapus, Persp/Top/Fokus (label Persp untuk tampilan `iso`), chip bake (segar/basi/bake dari `StatusBar`), Uji rute, Foto scan, menu "⋯" (Pakai bake mesh bila sumber scan, Kalibrasi untuk admin dengan tautan yang sama dengan halaman area lama), Terbitkan.
- [ ] **Step 2:** Alat Pilih: Viewport tidak memasang gizmo saat `select`; klik tetap memilih.
- [ ] **Step 3:** Uji: `node --test lib/`, `tsc`, `npm run build`.

### Task 4: Hierarchy pohon

**Files:** Modify `web/components/editor3d/Hierarchy.tsx`; Create `web/components/editor3d/ui/TreeRow.tsx`, `ui/Foldout.tsx`

- Consumes: Task 1 (`filterTree`), Task 2 slot `left`.
- [ ] **Step 1:** Kolom cari, kelompok Lapisan (Mesh scan, Walkable, Penghalang bila ada; ikon `Eye`/`EyeOff`), Objek (n), Ruangan / POI (n), masing-masing bisa dilipat; baris terpilih disorot; klik memilih; klik dua kali memanggil fokus kamera yang sama dengan tombol F. Masalah tidak lagi dirender di sini.
- [ ] **Step 2:** Uji: `node --test lib/`, `tsc`, `npm run build`.

### Task 5: Inspector, panel kanan, dan kolom sumbu

**Files:** Modify `web/components/editor3d/Inspector.tsx`, `RoutePanel.tsx`, `PhotoPanel.tsx`; Create `web/components/editor3d/ui/AxisField.tsx`

- Consumes: Task 1 (`dragAxis`), `ui/Foldout.tsx` dari Task 4.
- [ ] **Step 1:** Kepala (ikon tipe, nama, tipe), bagian Umum (Peran, Occluder), Transform (Posisi, Rotasi, Ukuran dengan `AxisField` X merah, Y hijau, Z biru: seret label mengubah nilai lewat `dragAxis`, ketik untuk nilai tepat, Enter atau blur menyimpan lewat jalur ubah objek yang sama seperti sekarang sehingga undo tetap satu langkah per perubahan), Tampilan. Tanpa pilihan: `editor3d.ui.inspectorEmpty`. RoutePanel dan PhotoPanel memakai gaya yang sama.
- [ ] **Step 2:** Uji: `node --test lib/`, `tsc`, `npm run build`.

### Task 6: Viewport overlay, panel bawah, status bar

**Files:** Modify `web/components/editor3d/Viewport.tsx` (bar melayang: slider Potong plafon bergaya editor, menu Lapisan; pil pesan alat), `ProblemsPanel.tsx`, `StatusBar.tsx`, `Editor3D.tsx`; Create `ui/Tabs.tsx`, `ui/Slider.tsx`

- Consumes: Task 1 (`CommandStack.history`), slot `bottom` dan `status`.
- [ ] **Step 1:** Panel bawah bertab: Masalah (n) (titik warna tingkat, tombol Fokus), Hasil uji rute (ringkasan uji terakhir dari state `Editor3D` yang ada), Riwayat (`history.undo` terbaru di atas, `history.redo` redup). Status bar: bake, revisi, grid dan sel walkable, kecepatan kamera (event `speed` proyek 2), status simpan.
- [ ] **Step 2:** Slider Potong plafon memakai `ui/Slider` (bukan input range bawaan tanpa gaya); nilai dalam meter dengan locale.
- [ ] **Step 3:** Uji: `node --test lib/`, `tsc`, `npm run build`.

### Task 7: Cek browser (Claude) dan penilaian rasa (Bagus)

- [ ] **Step 1:** Server dev lokal; 1440x900 dan 1024x768; tema dashboard terang dan gelap (editor tetap gelap).
- [ ] **Step 2:** Daftar Review Focus 1: setiap fitur dijalankan sekali, lulus/gagal.
- [ ] **Step 3:** Ketik di cari Hierarchy dan kolom angka: pintasan dan kamera diam. Q lalu klik objek: tanpa gizmo; W: gizmo kembali.
- [ ] **Step 4:** Ubah ukuran dan ciutkan tiap panel, muat ulang: ukuran bertahan, panel bisa dibuka lagi; jendela 900 px: pesan layar minimum.
- [ ] **Step 5:** Locale en dan id: tidak ada kunci mentah, tidak ada istilah campur di id.
- [ ] **Step 6:** Bagus menilai rasa di Chrome; temuan menjadi perbaikan, lalu uji Task 6 Step 3 diulang.
