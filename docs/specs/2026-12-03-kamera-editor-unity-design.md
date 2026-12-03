# Kontrol kamera editor 3D ala Unity Scene view (desain singkat)

Status: draf 3 Des 2026, menunggu persetujuan Bagus. Proyek 2 dari pematangan editor 3D. Keputusan Bagus: perilaku
persis Unity (klik kiri tidak pernah menggerakkan kamera).

## 1. Maksud

Editor 3D (`web/components/editor3d/`) harus terasa seperti editor sungguhan bagi pengguna Unity. Sekarang terbang
dimatikan (`Viewport.tsx`: `controls.enableFly = false`) karena `camera-controls` PlayCanvas 2.23.3 masuk mode terbang
saat klik kanan ATAU salah satu W/A/S/D/Q/E/panah ditekan, sehingga pintasan alat W/E/R ikut menggerakkan kamera.

## 2. Tujuan, bukan tujuan, anti tujuan

- Tujuan: pemetaan input Scene view Unity (tabel bagian 5.1), pintasan editor diam selama terbang, keterangan pintasan
  di viewport.
- Bukan tujuan: kontrol sentuh atau gamepad, pemilihan kotak (box select), view cube, mengubah gizmo.
- Anti tujuan: kamera bergerak saat pengguna mengetik di Inspector; tombol "macet" (kamera terus terbang) setelah
  jendela kehilangan fokus atau klik kanan dilepas di luar kanvas; menu konteks browser muncul saat klik kanan di
  kanvas; klik kiri untuk memilih atau menyeret gizmo ikut memutar kamera.

## 3. Batasan

- PlayCanvas 2.23.3, tanpa paket baru. Mesin mengekspor `FlyController`, `OrbitController`, `FocusController`,
  `InputFrame`, `Pose` secara publik (dipakai `camera-controls.mjs` sendiri).
- Pintasan yang ada di `Editor3D.tsx`: W/E/R (alat), F (fokus), Escape, Ctrl+Z/Y/D, Delete; sudah mengabaikan ketikan di
  `input, textarea, select, [contenteditable]`.
- Tampilan atas (ortografik) yang ada tetap: rotasi mati, zoom lewat jarak ke titik fokus.
- Uji web: `node --test` untuk logika murni; uji perilaku di browser lewat server dev lokal.

## 4. Pendekatan

| Pendekatan | Kelebihan | Kekurangan | Keputusan |
|---|---|---|---|
| A. Skrip kamera sendiri di atas controller publik mesin | Pemetaan penuh ala Unity; tidak menyalin skrip bawaan; logika input bisa dites murni | Kode baru sekitar 200-300 baris | **Dipilih** |
| B. Tetap `camera-controls`, nyalakan `enableFly` hanya saat klik kanan | Perubahan kecil | Scroll tetap memaksa orbit (kecepatan terbang tak bisa diatur), klik kiri tetap orbit, Shift tetap ganda arti | Ditolak |
| C. Salin `camera-controls.mjs` (846 baris) lalu ubah | Cepat di awal | Menyimpang dari upstream, sulit diperbarui | Ditolak |

## 5. Desain

### 5.1 Pemetaan input

| Input | Aksi |
|---|---|
| Tahan klik kanan + gerak mouse | Melihat sekeliling (yaw dan pitch di tempat) |
| Tahan klik kanan + W/A/S/D | Terbang maju/kiri/mundur/kanan relatif arah pandang |
| Tahan klik kanan + Q/E | Turun/naik (sumbu dunia) |
| Shift saat terbang | Kecepatan x3 |
| Scroll saat klik kanan ditahan | Kecepatan terbang x1,2 per takik, batas 0,5 sampai 20 m/s, awal 3 m/s; tampil sebentar "Kecepatan x m/s" |
| Alt + klik kiri seret | Orbit mengelilingi titik fokus |
| Alt + klik kanan seret | Zoom (dolly) ke titik fokus |
| Klik tengah seret | Geser (pan) |
| Scroll biasa | Zoom ke titik fokus |
| F | Fokus objek terpilih (sudah ada) |
| Klik kiri tanpa Alt | Pilih objek dan gizmo saja, kamera diam |

Selama klik kanan ditahan, pintasan W/E/R/Delete/Ctrl tidak dijalankan. Alt + klik kiri tidak memilih objek. Menu konteks
browser di kanvas dicegah. Kehilangan fokus jendela, `pointercancel`, atau klik kanan dilepas di luar kanvas
(pointer capture) mengakhiri terbang dan melepas semua tombol. Di tampilan atas: klik kanan seret dan klik tengah seret
menggeser, scroll zoom, terbang mati.

### 5.2 Struktur

- `web/lib/editorCamera/input.ts` (murni, dites): mesin keadaan input `EditorCameraInput` yang menerima peristiwa
  (tombol mouse turun/naik dengan Alt, gerak mouse, tombol keyboard, scroll, blur) dan menghasilkan mode
  (`idle`, `fly`, `look`, `orbit`, `pan`, `dolly`) serta delta per frame (gerak, putar, zoom), kecepatan terbang, dan
  `suppressShortcuts`.
- `web/components/editor3d/EditorCameraControls.ts`: skrip PlayCanvas yang memasang pendengar DOM pada kanvas dan
  jendela, meneruskan ke `EditorCameraInput`, lalu menjalankan `FlyController`, `OrbitController`, `FocusController`
  mesin. API yang dipakai `Viewport.tsx` tetap: `reset(focus, position)`, `focusPoint`, `rotateSpeed`, `pitchRange`,
  `zoomRange`; ditambah `flying` (bool).
- `Viewport.tsx`: mengganti `camera-controls` dengan `EditorCameraControls`; picking mengabaikan Alt + klik.
- `Editor3D.tsx`: pintasan diam selama `flying`.
- Keterangan pintasan: teks kecil di pojok viewport, bisa disembunyikan, i18n `id` dan `en`.

## 6. Bukti selesai

- Tes `node --test` logika input lulus, termasuk tombol macet, fokus input teks, dan Alt + klik.
- `npx tsc --noEmit` bersih, `npm run build` sukses, suite web lama tetap lulus.
- Uji browser di server dev lokal oleh Claude: daftar periksa tabel 5.1 satu per satu, dan W/E/R tetap berfungsi
  saat tidak terbang.

## 7. Diserahkan ke pelaksana

Nilai redaman, sensitivitas putar, gaya teks keterangan, dan nama berkas tes.
