# Editor 3D layar penuh ala Unity (desain)

Status: draf 3 Des 2026, menunggu persetujuan Bagus. Proyek 4 dari pematangan editor 3D. Tata letak dan pendekatan A
disetujui Bagus (mockup `editor-layout.html` di sesi brainstorming, worktree `D:/wt/editor-camera/.superpowers/`).

## 1. Maksud

Keluhan Bagus 2 Des: UI editor masih "AI slop", belum terasa seperti editor sungguhan; Hierarchy dan slider tidak
konsisten. Tujuannya editor yang terasa seperti Unity Scene view: ruang kerja layar penuh, panel menempel di tepi,
viewport seluas mungkin, kontrol padat dan konsisten. Kontrol kamera ala Unity sudah selesai (proyek 2, PR #133).

## 2. Keadaan sekarang

- Halaman `web/app/area/page.tsx` hanya berisi `PageHead` (breadcrumb, judul, deskripsi, tautan kalibrasi untuk admin)
  dan `<Editor3D>`. Tata letak root (`app/layout.tsx`) selalu memasang Rail, header, dan navigasi.
- `Editor3D.tsx` (650 baris) memegang semua state dan menyusun: baris "pakai mesh" (sumber scan), `Toolbar` (satu baris
  tombol teks tanpa ikon, bahasa campur: Move/Rotate/Scale dan Duplikat/Hapus), pesan alat, grid tiga kolom
  `11rem | viewport | 14rem`, `StatusBar`.
- `Hierarchy` mencampur Masalah (`ProblemsPanel`), lapisan, objek, dan POI. Panel kanan berganti antara `Inspector`,
  `RoutePanel`, dan `PhotoPanel`.
- Slider "Potong plafon" ada di `Viewport.tsx` sebagai input range bawaan browser.
- Gaya mengikuti kartu dashboard (shadcn: rounded, longgar).

## 3. Tujuan, bukan tujuan, anti tujuan

- Tujuan:
  - Ruang kerja layar penuh dengan tata letak mockup: bar atas, Hierarchy kiri, viewport tengah, Inspector kanan,
    panel bawah bertab, status bar.
  - Panel kiri, kanan, dan bawah bisa diubah ukurannya dan diciutkan; ukuran disimpan per browser.
  - Satu sistem gaya editor yang padat dan konsisten (huruf, jarak, warna, input angka, slider, pohon).
  - Bahasa UI konsisten per locale (id atau en), tanpa campuran di satu layar.
  - Semua fungsi editor yang ada tetap jalan tanpa perubahan perilaku.
- Bukan tujuan: panel yang bisa diseret dan ditumpuk (docking penuh), kubus arah pandang yang berfungsi (cukup tempat
  kosong untuk nanti), mode tampilan baru (Shaded/Wireframe), tema terang khusus editor, perubahan logika state, server,
  atau API.
- Anti tujuan:
  - Fitur yang dulu ada hilang atau tidak terjangkau (pakai mesh, kalibrasi, uji rute, foto scan, terbitkan, undo/redo,
    duplikat, hapus, potong plafon, lapisan, masalah, fokus).
  - Pintasan keyboard atau kontrol kamera berubah.
  - Panel diubah ukurannya sampai viewport hilang atau panel tak bisa dibuka lagi.
  - Teks UI tertulis langsung di komponen tanpa i18n.

## 4. Pendekatan

| Pendekatan | Kelebihan | Kekurangan | Keputusan |
|---|---|---|---|
| A. Susun ulang komponen yang ada + `react-resizable-panels` + token gaya editor | Stack sama (shadcn memakai pustaka ini untuk "Resizable"), logika tidak tersentuh, satu dependensi kecil | Tanpa seret dan tumpuk panel | **Dipilih Bagus** |
| B. Pustaka docking penuh (`dockview`, `flexlayout-react`) | Panel diseret dan ditumpuk seperti Unity | Dependensi besar, gaya harus dirombak, fitur belum dibutuhkan | Ditolak (bisa nanti) |
| C. PCUI (UI PlayCanvas Editor) | Tampilan editor PlayCanvas siap pakai | Dua sistem gaya (PCUI dan shadcn/Tailwind), justru tidak konsisten | Ditolak |

## 5. Desain

### 5.1 Ruang kerja

- Halaman `/area/?id=` menjadi ruang kerja layar penuh: wadah `fixed inset-0` di atas chrome dashboard (Rail dan header
  tetap terpasang di bawahnya, tanpa mengubah tata letak root), scroll halaman dikunci selama editor terbuka.
- Lebar jendela kurang dari 1024 px: tampil pesan "Editor 3D butuh layar minimal 1024 px. Buka di laptop atau PC."
  dengan tombol Kembali; editor tidak dimuat.
- Editor memakai palet eutopos dan mengikuti tema terang/gelap dashboard (revisi 4 Des atas permintaan Bagus: warna
  sebelumnya biru-abu generik, tidak sesuai warna eutopos). Token editor merujuk ke token palet di `globals.css`
  (`--canvas`, `--card`, `--ink`, `--slate`, `--forest`, `--line`, `--mist`, `--idle-bg`, `--ok-fg`, `--busy-fg`, `--bad-fg`);
  latar viewport 3D dari `--editor-viewport` dan ikut berganti saat tema diubah.

### 5.2 Bar atas (tinggi 38 px, satu baris)

Kiri ke kanan: Kembali (ke `/maps/`), nama area dan versi yang dilayani, pemisah, grup alat berikon (Pilih Q, Pindah W,
Putar E, Skala R; tooltip berisi nama dan pintasan), menu `+ Objek` (isi `AddObjectMenu` sekarang), `+ POI`, grup
Undo/Redo, grup lain Duplikat dan Hapus berikon; di tengah grup tampilan Persp (Iso sekarang)/Top/Fokus; di kanan chip
status bake (segar, basi, sedang bake), Uji rute, Foto scan, menu "⋯" (Pakai bake mesh bila sumber scan, Kalibrasi untuk
admin), dan tombol utama Terbitkan. Alat "Pilih" (Q) baru: tanpa gizmo, klik hanya memilih.

### 5.3 Hierarchy (kiri, awal 220 px, 180 sampai 360 px, bisa diciutkan)

Kolom cari (menyaring nama objek dan POI), lalu pohon dengan tiga kelompok yang bisa dilipat: **Lapisan** (Mesh scan,
Walkable, Penghalang otomatis bila ada; masing-masing dengan ikon mata), **Objek (n)**, **Ruangan / POI (n)**. Baris
terpilih disorot; klik memilih, klik dua kali memfokuskan kamera. Masalah tidak lagi di sini.

### 5.4 Viewport (tengah)

Bar kecil melayang di kiri atas: slider **Potong plafon** bergaya editor (track tipis, jempol bulat, nilai dalam meter)
dan menu **Lapisan** (salinan cepat ikon mata). Tombol "Pintasan kamera" (proyek 2) di kiri bawah. Tempat kosong kubus
arah pandang di kanan atas tidak dibuat sekarang. Pesan alat (letakkan objek, letakkan ruangan, klik untuk awal rute,
klik untuk foto) tampil sebagai pil kecil di atas tengah viewport.

### 5.5 Inspector (kanan, awal 270 px, 220 sampai 420 px, bisa diciutkan)

Kepala: ikon tipe, nama, tipe. Bagian yang bisa dilipat: **Umum** (Peran, centang Occluder), **Transform** (Posisi,
Rotasi, Ukuran sebagai tiga kolom angka berlabel X merah, Y hijau, Z biru; seret label untuk mengubah nilai seperti
Unity, ketik untuk nilai tepat), **Tampilan**. Tanpa pilihan: teks pendek "Pilih objek di viewport atau Hierarchy".
`RoutePanel` dan `PhotoPanel` tetap tampil di tempat Inspector selama alatnya aktif, dengan gaya yang sama.

### 5.6 Panel bawah (awal 150 px, 100 sampai 400 px, bisa diciutkan)

Tab: **Masalah (n)** (isi `ProblemsPanel`, satu baris per masalah dengan titik warna tingkat dan tombol Fokus), **Hasil
uji rute** (ringkasan uji terakhir), **Riwayat** (daftar `label` langkah di tumpukan undo `web/lib/navbake/commands.ts`; hanya tampil, tidak lompat). Tab Masalah
menampilkan jumlah; bila ada masalah baru saat panel diciutkan, jumlah di tab tetap terlihat.

### 5.7 Status bar (24 px)

Status bake, revisi, ukuran grid dan jumlah sel walkable, kecepatan kamera terbang, status simpan (`StatusBar`
sekarang dipindah ke sini).

### 5.8 Sistem gaya editor

Token CSS khusus editor di satu berkas (`web/components/editor3d/editor.css` atau setara): latar, panel, garis, teks,
teks redup, aksen, status (ok, peringatan, galat), warna sumbu X/Y/Z, ukuran huruf dasar 12 px, tinggi baris 22 px,
radius 4 sampai 6 px. Komponen kecil yang dipakai ulang: tombol ikon, grup tombol, input angka bersumbu, slider, baris
pohon, kepala bagian yang bisa dilipat, tab. Ikon editor dari `lucide-react` yang sudah menjadi dependensi dashboard
(lisensi ISC), jadi tidak ada berkas ikon baru yang perlu dicari sumber dan lisensinya; bukan emoji.

### 5.9 Ukuran panel

`react-resizable-panels` (versi stabil terbaru yang kompatibel React 19) lewat komponen `Resizable` gaya shadcn. Ukuran
dan keadaan ciut disimpan per browser (`autoSaveId`). Viewport punya ukuran minimum sehingga tidak bisa hilang.

## 6. Uji

- Tes `node --test` yang ada tetap lulus; tes baru untuk logika murni yang dibuat (misalnya penyaring cari Hierarchy dan
  pengelompokan pohon).
- `tsc --noEmit` bersih, `npm run build` sukses.
- Cek browser oleh Claude di server dev lokal (`python -m spike.editor_dev_server`), 1440x900 dan 1024x768, tema dashboard
  terang dan gelap: setiap fitur di anti tujuan 1 bisa dijangkau dan bekerja; ubah ukuran dan ciutkan tiap panel lalu muat
  ulang (ukuran bertahan); jendela 900 px menampilkan pesan layar minimum; tidak ada teks bahasa campur di locale id.
- Bagus menilai rasa "editor sungguhan" di Chrome-nya sebelum commit.

## 7. Diserahkan ke pelaksana

Nama berkas komponen kecil, ikon spesifik per tombol, nilai warna persis selama mengikuti token, isi tooltip selama lewat
i18n, cara mengunci scroll.

## 8. Pemeriksaan pembangun (Claude sendiri; kuota subagen habis sampai 6 Des)

- Halaman area hanya berisi editor, jadi tidak perlu rute baru; wadah tetap (fixed) menghindari pemindahan semua halaman
  ke route group yang lain.
- Alat Pilih (Q) adalah satu-satunya perilaku baru; sisanya penataan ulang. Bila menambah alat ini mengubah logika
  `Editor3D` lebih dari mode tanpa gizmo, pelaksana berhenti dan melapor.
- "Riwayat" memakai `label` yang sudah disimpan tiap perintah di `commands.ts` (sudah dicek). Label itu sekarang teks
  bahasa Indonesia langsung; untuk locale en, pelaksana memindahkannya ke i18n hanya bila tidak mengubah perilaku undo,
  selain itu dicatat sebagai keterbatasan.
- Ikon: `lucide-react` sudah dipasang (`web/package.json`), jadi satu-satunya dependensi baru adalah
  `react-resizable-panels`.
