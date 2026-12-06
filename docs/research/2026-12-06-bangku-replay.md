# Bangku replay log lapangan /nav/ (6 Des 2026)

Alat untuk menyetel dan memeriksa regresi navigasi WebXR tanpa HP: fix yang tercatat di log lapangan diputar ulang lewat
aturan kualitas dan penjaga lompatan yang sama dengan sesi `/nav/` (`web/lib/navcore/replay.ts`).

## Cara menjalankan

```
cd web
node scripts/replay-logs.ts <log.json>... [--guard kunci=nilai]... [--quality kunci=nilai]...
```

Contoh mengubah parameter: `--guard jumpM=2.5 --quality minInliers=120`. Kunci yang sah sama dengan `GUARD_DEFAULTS` dan
`QUALITY` di `web/lib/navcore/guard.ts`. Log lapangan disimpan di luar repo (`D:/spike-lapangan/`).

Kolom: jumlah fix, diterima, ditahan (kandidat), ditolak (gagal, kualitas, konsensus multi, atau penjaga), detik dari fix
pertama sampai pin pertama (termasuk latensi), lompatan terkonfirmasi lebih dari 3 m, pergantian anchor, dan berapa kali
konten bergeser melewati deadband 10 cm / 1 derajat.

Batas: replay memakai keputusan aplikasi sekarang, jadi log lama (v4, v5) diputar dengan aturan yang belum ada saat itu
(ambang inlier 100, guard tanpa jalan pintas sudut sama). Tinggi kamera yang tidak tercatat (v4) dianggap 1,5 m, sama
dengan sesi saat `floor_z` tidak ada.

## Aturan data

Log 22.37 dipakai merancang perbaikan guard 5 Des, jadi bukan bukti independen. Log `uji-v6` dan `uji-v7` adalah data
tahan: tidak dipakai memilih parameter, hanya dijalankan sekali untuk memeriksa hasil akhir.

## Baseline (pengaturan sekarang)

Log penyetelan:

| Log | Fix | Terima | Tahan | Tolak | Pin (s) | Lompat > 3 m | Ganti anchor | Konten pindah |
|---|---|---|---|---|---|---|---|---|
| uji-v4-1222 | 34 | 21 | 8 | 5 | 7,0 | 0 | 0 | 10 |
| uji-v5 | 56 | 46 | 0 | 10 | 1,2 | 0 | 0 | 23 |
| nav 22.01 | 7 | 2 | 1 | 4 | 4,7 | 0 | 0 | 1 |
| nav 22.37 | 22 | 5 | 5 | 12 | 1,1 | 0 | 0 | 0 |

Data tahan (dijalankan sekali):

| Log | Fix | Terima | Tahan | Tolak | Pin (s) | Lompat > 3 m | Ganti anchor | Konten pindah |
|---|---|---|---|---|---|---|---|---|
| uji-v6 | 12 | 9 | 0 | 3 | 1,2 | 0 | 0 | 4 |
| uji-v7 | 4 | 4 | 0 | 0 | 1,1 | 0 | 0 | 0 |

## Keputusan penyetelan

Tidak disetel. Syarat rencana (ada lompatan terkonfirmasi lebih dari 3 m, atau pin pertama lebih dari 10 s karena fix
bagus ditolak) tidak terpenuhi di log penyetelan. Catatan untuk nanti: di uji-v5 konten bergeser 23 kali dari 46 fix
diterima. Ini kandidat penyetelan kelancaran (deadband atau bobot rata-rata), tetapi butuh log baru sebagai data tahan
karena v6 dan v7 sudah terpakai di sini.

## Kajian cahaya gelap

Pertanyaan: apakah frame gelap bisa ditolak sebelum dikirim karena hampir pasti gagal? Kriteria dikunci di rencana
sebelum data dilihat: T = 0,8 x luma terendah di antara frame dengan inlier >= 100; gerbang dibuat hanya bila paling
sedikit 5 frame di bawah T dan semuanya inlier < 100.

Data: frame JPEG yang disimpan proxy uji (sesi malam 5 Des 22.01 dan 22.37, inlier dari respons server) dan frame pagi
5 Des (inlier dicocokkan ke entri log dalam 3 s). Luma = rata-rata abu-abu `(77R + 150G + 29B) >> 8`, sama dengan
aplikasi. Frame dari sebelum perbaikan readback tidak dipakai. Skrip kajian di luar repo (scratchpad sesi).

| Hasil | Nilai |
|---|---|
| Frame dipakai | 60 (36 frame unik dibuang karena tidak bisa dicocokkan ke entri log dalam 3 s, 32 di antaranya frame multi pagi; semua yang dibuang punya luma 74 atau lebih, jauh di atas T) |
| Luma | min 21,3, median 92,4, maks 161,3 |
| Luma terendah dengan inlier >= 100 | 32,2 (378 inlier); frame luma 36 juga mendapat 293 sampai 304 inlier |
| T | 25,7 |
| Frame di bawah T | 1 (perlu >= 5) |

Frame dengan inlier >= 100 per pita luma:

| Luma | Frame inlier >= 100 |
|---|---|
| di bawah 40 | 3 dari 8 (sekitar 38%) |
| 40 sampai 100 | 15 dari 28 (sekitar 54%) |
| 100 atau lebih | 19 dari 24 (sekitar 79%) |

Keputusan: **gerbang cahaya tidak dibuat, karena data belum cukup** (hanya 1 frame benar-benar gelap di bawah T, dan
frame gelap pun kadang berhasil). Ini bukan bukti bahwa gelap tidak berpengaruh: tingkat keberhasilan turun seiring
luma, tetapi perbandingannya tercampur (frame terang semuanya sesi pagi di tempat lain dengan resolusi 851 x 1920, frame
gelap sesi malam 454 x 1024), jadi pengaruh cahaya belum bisa dipisahkan dari tempat dan sesi. Empat baris pukul 15.02
sampai 15.04 berisi frame yang sama (kiriman ulang untuk uji latensi), tidak mengubah kesimpulan.

Yang dibuat: luma dicatat per frame di log (`luma`) untuk kajian berikutnya, dan HUD memberi petunjuk "Inlier rendah
berturut-turut. Arahkan HP ke area yang lebih terang dan bertekstur." setelah 3 fix berturut-turut (tunggal atau multi)
yang dijawab server dengan inlier di bawah ambang. Galat jaringan tidak dihitung, supaya pesan galatnya tetap terlihat.
Kajian berikutnya butuh sesi gelap dan terang di tempat yang sama.
