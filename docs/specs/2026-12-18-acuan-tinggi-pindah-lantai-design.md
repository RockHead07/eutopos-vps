# Acuan tinggi kamera setelah pindah lantai

Tanggal: 18 Desember 2026. Status: disetujui pemilik repo, dikerjakan lewat tiket 39 dan menunggu merge. Dasar: `main` `e4a572f`.
Melengkapi `docs/specs/2026-12-17-penghubung-lantai-design.md` dan `docs/plans/2026-12-17-penghubung-2-rute-antar-lantai.md`.

## 1. Maksud

Navigasi AR di `/nav/` menyaring tiap hasil lokalisasi (fix) dengan tinggi kamera di atas lantai. Tinggi itu dibandingkan dengan
median tinggi fix yang sudah diterima (acuan). Fix yang tingginya menyimpang lebih dari 0,25 m dari acuan dibuang dengan alasan
`tinggi_menyimpang` (`QUALITY.maxHeightDeviationM` di `web/lib/navcore/guard.ts`).

Setelah pindah lantai lewat tangga, acuan itu sengaja dibawa ke lantai baru (`setFloor` di `web/lib/navar/session.ts`). Di uji
lapangan 18 Des 2026 bawaan itu membuat semua koreksi mati sampai tujuan.

**Pengukuran** (satu perjalanan naik, 27,5 detik di tangga, pelacakan putus 0 kali, log HP):

| Keadaan | Tinggi kamera | Inlier | Keputusan |
| --- | --- | --- | --- |
| Lantai bawah, dua fix diterima | 1,14 m dan 1,13 m | 664 dan 600 | diterima |
| Fix pertama di lantai atas | 1,48 m | 230 | diterima (acuan baru punya dua nilai, belum dipakai) |
| Enam fix berikutnya | 1,50 sampai 1,58 m | 149 sampai 934 | **semua ditolak**, `tinggi_menyimpang` |

Acuan (median tiga nilai) adalah 1,14 m, selisihnya 0,37 m, di atas batas 0,25 m. Hanya fix yang diterima memperbarui acuan, jadi
acuan itu tidak pernah pulih. Selama itu posisi hanya mengandalkan pelacakan ARCore. Pengguna tetap sampai (jarak 0,99 m dari
tujuan), tetapi tanpa koreksi sekitar 20 detik. Ini satu perjalanan, satu arah, satu pengguna.

**Sebab.** (1) Acuan terbawa melewati pergantian lantai walau tinggi dihitung terhadap `floor_z` tiap lantai, dan `floor_z` dua
lantai bisa punya selisih dasar. (2) Acuan tidak punya jalan pulih bila sekali melenceng. Selisih dasar `floor_z` itu sendiri
(dugaan sekitar 0,4 m di satu lantai) adalah masalah data dan **bukan** bagian pekerjaan ini.

## 2. Tujuan, bukan tujuan, anti-tujuan

**Tujuan**
- Setelah pindah lantai, fix yang benar kembali diterima tanpa menunggu tiga fix.
- Acuan yang melenceng pulih sendiri, apa pun sebabnya (tinggi pegang HP berubah, `floor_z` meleset).
- Perilaku sama di sesi nyata dan di bangku replay (`web/lib/navcore/replay.ts`).

**Bukan tujuan**
- Tidak mengubah `floor_z`, bake, editor, atau server.
- Tidak mengubah ambang `QUALITY`, penjaga lompatan, atau `fixQuality`.
- Tidak membuat panah di tangga (tiket 36 tetap menunggu).

**Anti-tujuan.** Fix salah yang dulu lolos tidak boleh diterima lagi. Diagnosis 5 Des 2026: fix salah 3 sampai 5 m berinlier
rendah dan tinggi 0,75 sampai 1,24 m. Rentang mutlak 1,0 sampai 2,0 m dan ambang inlier 100 tetap berlaku sebelum acuan dipakai.

## 3. Pendekatan

| | Isi | Kelebihan | Kekurangan |
| --- | --- | --- | --- |
| A | Acuan dikosongkan saat pindah lantai | Pulih seketika; sama dengan awal sesi | Tiga fix pertama tanpa cek selisih |
| B | Acuan disemai ulang bila tiga fix berturut-turut hanya gagal di selisih dan tingginya saling dekat | Menutup semua penyebab, termasuk di dalam satu lantai | Pulih setelah tiga fix (sekitar 9 detik) |
| **A + B** | Keduanya | Cepat di kasus yang terukur, dan tidak pernah macet | Dua aturan kecil |

**Dipilih A + B (disetujui pemilik repo 18 Des 2026).** A sendiri tidak menutup kasus acuan yang melenceng di dalam satu lantai.
B sendiri membiarkan sekitar 9 detik tanpa koreksi tepat setelah tangga, padahal itu saat paling dibutuhkan.

## 4. Rancangan

**Modul murni baru** `web/lib/navcore/heightRef.ts`, dipakai bersama sesi dan replay supaya keduanya tidak bisa berbeda.

- Nilai: tinggi fix yang diterima penjaga, terbaru di belakang, paling banyak 15 (`window`).
- `reference()`: median nilai bila ada minimal 3, selain itu `null` (tidak ada cek selisih).
- `eye()`: median nilai bila ada minimal 1, selain itu `null`. Dipakai sebagai tinggi mata untuk penempatan di tangga.
- `accept(h)`: tambah nilai, buang yang terlama di atas 15, kosongkan daftar menyimpang.
- `deviated(h)`: dipanggil untuk fix yang **hanya** gagal di `tinggi_menyimpang`. Simpan di daftar menyimpang (paling banyak tiga
  terakhir). Bila ada tiga dan selisih terbesar antar tiganya paling banyak 0,15 m: nilai diganti tiga itu, daftar dikosongkan,
  kembalikan `true`. Selain itu `false`. Fix yang memicu tetap ditolak. Fix berikutnya yang dinilai.
- `reset()`: kosongkan nilai dan daftar menyimpang.

**Sesi** (`session.ts`): `Run.heights` menjadi `HeightRef`. `setFloor` tidak lagi mengembalikan acuan lama. Tinggi mata untuk
penempatan dihitung dari acuan lama **sebelum** dikosongkan, seperti sekarang. Fix yang gagal `tinggi_menyimpang` (dan tingginya
tidak `null`) memanggil `deviated`; bila `true`, catat satu entri log `tinggi` / `acuan_baru`. Entri `quality` di log memuat
`referenceM` supaya diagnosis berikutnya tidak perlu menghitung median dengan tangan.

**Replay** (`replay.ts`): memakai modul yang sama. Peristiwa `pindah` mengosongkan acuan (sebelumnya tidak).

## 5. Batasan

- Hanya `web/`. Tanpa dependensi baru. Ambang `QUALITY` dan `fixQuality` tidak berubah.
- Angka tetap: `window` 15, `minValues` 3, `reseedCount` 3, `reseedSpreadM` 0,15.
- Repo publik: tanpa log lapangan nyata, posisi, nama area, atau bentuk gedung. Tes memakai angka buatan.
- Komentar berbahasa Indonesia tanpa em dash.

## 6. Pembuktian

- **Otomatis:** tes `heightRef` dan tes replay baru. `session.ts` tidak punya tes dan tidak dibuat di rencana ini, jadi
  penyambungannya diperiksa lewat `tsc`, build, dan pembacaan diff.
- **Dengan data nyata (di luar tugas agen):** Claude memutar ulang log lapangan 18 Des 2026 lewat replay dan membandingkan
  jumlah fix yang diterima sebelum dan sesudah. Log itu tidak masuk repo. Pada prototipe sebelum rencana ditulis: dari 12 fix,
  replay lama menerima 3 dan menolak 9, replay dengan aturan ini menerima 9 dan menolak 3, tanpa lompatan terkonfirmasi. Tiga
  yang tetap ditolak adalah pencocokan awal yang gagal, satu fix berinlier 36, dan penutup sesi. Pemeriksaan yang sama diulang
  pada hasil kerja agen.
- **Di lapangan (Bagus):** naik dan turun beberapa kali, lalu baca `quality.referenceM` dan entri `acuan_baru` di log.
- **Belum dibuktikan:** perilaku sesi hidup setelah perbaikan, dan apakah `floor_z` salah di lantai tertentu.

## 7. Diserahkan ke pembangun

- Nama berkas tes dan helper di dalamnya.
- Apakah `median` diimpor dari `guard.ts` atau ditulis ulang. Impor lebih disukai.
- Format teks catatan log selama kuncinya sesuai bagian 4.
