# Paket foto berpose dan penyelarasan otomatis (desain, Fase C-server)

Status: disetujui arahnya oleh Bagus 2026-11-19 ("lanjut sekalian beserta tiket"). Rincian di bagian 9 adalah
pilihan Claude yang boleh dibalik sebelum dikerjakan. Belum dikerjakan.

Latar: arah 19 Nov (aplikasi capture terpisah yang mengirim foto kunci berpose ARCore), spike sesi 1 (job 23: pose
ARCore cocok dengan SfM, residu median 9,7 cm), dan `quick_align` (#108). Desain aplikasi capture:
`eutopos-mobile/docs/specs/2026-11-05-mode-rekam-peta-irisan-1-design.md` bagian 5 dan 7.

## 1. Masalah

Server hanya menerima video. Unggahan diekstrak `spike/extract_frames.py` per berkas, jadi paket foto dari aplikasi
capture tidak bisa diproses, dan `frames.jsonl` (pose ARCore) tidak ikut tersimpan. Akibatnya peta dari capture tidak
bisa diselaraskan otomatis walaupun datanya ada.

## 2. Tujuan, bukan tujuan, anti-tujuan

Tujuan:
1. **C1.** Unggahan bisa berupa paket zip foto berpose (`kind: "frames"`) selain video (`kind: "video"`). Paket
   diperiksa ketat di batas kepercayaan lalu diekstrak ke folder dataset yang sama dengan hasil ekstraksi video.
2. **C2.** Bila paket peta membawa `frames.jsonl`, pekerja menghitung penyelarasan `arcore_pose` setelah peta jadi
   dan memasangnya, sehingga versi langsung bermeter tanpa titik meteran.
3. Dashboard bisa mengunggah paket zip, sebagai jalur uji sampai aplikasi capture siap.

Bukan tujuan:
- Identitas aplikasi capture (login per orang atau token per perangkat): spesifikasi terpisah.
- Graf rute dari lintasan ARCore (C3): tiket terpisah.
- Memakai pose ARCore sebagai prior saat rekonstruksi, atau menyambung potongan peta.

Anti-tujuan:
- Zip jahat menulis di luar folder dataset, membuat symlink, atau memenuhi disk.
- Peta dengan skala buruk diberi penyelarasan otomatis dan tampil siap navigasi.
- Kegagalan penyelarasan menggagalkan peta yang sudah jadi.
- Foto unggahan tertinggal di folder uploads setelah job selesai atau gagal (aturan privasi yang sudah ada).

## 3. Format paket

Zip dari folder sesi aplikasi capture atau APK spike. Isi yang diterima, opsional dibungkus **satu** folder teratas
(misalnya `20261119-214725/`, yang lazim saat folder di-zip di Windows), yang dilepas saat ekstraksi:

```text
images/000001.jpg ... images/NNNNNN.jpg   # wajib, minimal 1
frames.jsonl                              # wajib untuk paket peta, opsional untuk paket uji
meta.json                                 # opsional, disimpan apa adanya
configs.json                              # opsional, disimpan apa adanya
```

Aturan:
- Nama gambar persis `images/` + 6 digit + `.jpg`. Entri lain apa pun: paket ditolak.
- Tanpa path absolut, `..`, backslash, huruf drive, entri symlink, atau entri kembar.
- Paling banyak 1.500 gambar; tiap gambar paling besar 20 MB; total isi terekstrak paling besar 3 GiB; berkas JSON
  masing-masing paling besar 10 MB. Batas dihitung saat membaca (bukan hanya dari header zip), supaya zip bomb tidak
  lolos.
- Tiap gambar harus diawali penanda JPEG (`FF D8 FF`).
- `frames.jsonl` dibaca dengan `quick_align.read_frames`. Setiap baris harus merujuk gambar yang ada di paket, tanpa
  nama kembar.
- Satu job paling banyak satu paket per peran (`peta`, `uji`), supaya nama gambar tidak bertabrakan. Satu peran tidak
  boleh mencampur paket dan video.

## 4. Alur C1 (unggah dan pekerja)

1. `POST /api/jobs`: tiap entri `videos` boleh membawa `kind` (`"video"` bawaan, atau `"frames"`). Aturan jumlah dan
   pencampuran di bagian 3 diperiksa di sini (422 bila dilanggar). Batas ukuran per berkas sama dengan video.
2. Unggah lewat tus seperti sekarang; berkas tetap disimpan dengan ID buatan server, tanpa nama dari klien.
3. Pekerja, tahap `extract`: entri `frames` diperiksa lalu diekstrak ke `dataset/mapping` (peran `peta`) atau
   `dataset/query` (peran `uji`); entri `video` tetap lewat `extract_frames.py`. `stamp_recorded` melewati entri
   `frames`. Pemeriksaan gagal: job gagal di tahap `extract` dengan alasan yang menyebut aturannya.
4. `frames.jsonl`, `meta.json`, dan `configs.json` dari paket peta disalin ke `<map_dir>/capture/` supaya tetap ada
   setelah unggahan dihapus. Berkas zip di uploads dihapus seperti video (`delete_uploaded_videos`), termasuk saat
   gagal.

## 5. Alur C2 (penyelarasan otomatis)

Setelah tahap `register`, **sebelum** `gate` (supaya penerbit otomatis melihat alignment saat menilai area yang
dilayani), tahap baru `align`:
- Tanpa `<map_dir>/capture/frames.jsonl`: dilewati, `summary["align"] = {"status": "skipped", "reason": "no_frames"}`.
- Ada: `quick_align.load_model(run_dir(map_dir) / "sfm")` lalu `quick_align.from_arcore(...)`.
  - Berhasil dan `residual_median_m <= quick_align.MAX_ARCORE_MEDIAN_RESIDUAL_M`: pasang lewat `alignment.install`
    ke `run_dir(map_dir)/align.json`; `summary["align"] = {"status": "applied", "method", "scale",
    "matched_frames", "residual_median_m", "residual_max_m", "warnings"}`.
  - Residu di atas ambang: **tidak dipasang**; `status: "skipped"`, `reason: "residual_too_high"`, angka tetap dicatat.
  - Galat apa pun (kurang dari 10 foto cocok, Sim3 gagal, berkas rusak): `status: "failed"`, `reason` berisi pesan;
    job **tetap lanjut** ke gerbang dan selesai normal.
- Versi baru belum pernah punya penyelarasan, jadi tidak ada `survey` yang bisa tertimpa.

## 6. Dashboard

- Halaman unggah menerima `.zip` selain video. Berkas `.zip` dikirim dengan `kind: "frames"`; selain itu `"video"`.
- Halaman job menampilkan tahap `align` dan isi `summary["align"]` apa adanya (status, alasan, angka kualitas).
- Teks lewat i18n `id` dan `en`.

## 7. Pengujian

- Pemeriksa zip (fungsi murni): paket sah lolos; tiap pelanggaran aturan bagian 3 punya tes penolakan sendiri,
  termasuk `../`, path absolut, backslash, symlink, entri kembar, nama tidak sesuai pola, bukan JPEG, terlalu banyak
  gambar, gambar terlalu besar, total terlalu besar (zip bomb dengan ukuran header palsu atau rasio tinggi),
  `frames.jsonl` merujuk gambar yang tidak ada, dan pembungkus dua folder teratas.
- API: `kind` bawaan `video`; dua paket untuk satu peran ditolak; campuran paket dan video di satu peran ditolak.
- Pekerja: job dengan paket peta dan paket uji membangun dataset yang benar, menyalin `capture/`, menghapus zip,
  dan menjalankan `align` sebelum `gate`; penyelarasan gagal tidak menggagalkan job; residu tinggi tidak dipasang.
- Data nyata (oleh Claude atas izin Bagus): zip sesi spike 19 Nov diunggah lewat dashboard ke area uji baru; hasil
  `summary["align"]` dibandingkan dengan angka job 23 (50 foto cocok, residu median sekitar 0,1 m).

## 8. Dampak production

- Tidak ada migrasi: `kind` dan `summary["align"]` ada di kolom JSON yang sudah ada. Job lama tanpa `kind` dibaca
  sebagai `video`.
- Job video tidak berubah perilakunya selain tahap `align` yang langsung dilewati.

## 9. Pilihan Claude (tebakan, periksa)

- Batas paket: 1.500 gambar, 20 MB per gambar, 3 GiB total, 10 MB per JSON.
- Satu paket per peran per job; tidak boleh campur dengan video di peran yang sama.
- Pembungkus satu folder teratas diterima, dua atau lebih ditolak.
- Penyelarasan otomatis tidak dipasang bila residu median di atas ambang peringatan `quick_align` (0,25 m).
- Tahap `align` diletakkan sebelum `gate`.
- Paket uji boleh tanpa `frames.jsonl`.
