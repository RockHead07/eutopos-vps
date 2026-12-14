# Tiket 18 | Gate konsistensi loop visual

14 Desember 2026. Cabang `feat/gate-loop`, basis `0b943fe`. Pekerjaan ini mendeteksi ketidakkonsistenan. Tidak ada koreksi pose, perubahan aplikasi Capture atau pekerjaan tiket 19.

## Protokol penguncian

Data kalibrasi hanya 38 dan 39. Kriteria sebelum validasi adalah keputusan publish tanpa `loop_drift` pada 38 dan reject dengan `loop_inconsistent` pada 39. Commit penguncian menyimpan kode, tes, nilai dan alasan berikut sebelum membaca data pembanding. Nilai persentil dibandingkan sebelum pembulatan.

## Cara pengukuran

1. `spike/posed_sfm.py` meneruskan frame yang sudah dipasangkan dan diperiksa. `spike/run.py` memanggil `spike/loop_check.py` pada jalur berpose sesudah rekonstruksi. Waktu pemeriksaan masuk ke `t_map_s.loop_check`. Hasil masuk ke `summary.json` pada `posed.loop_check`, juga untuk peta tanpa foto uji.
2. Pilih tetangga menurut cosine similarity deskriptor global sesudah menyaring waktu, termasuk lintas segmen. Urutan nama memecah seri. Pasangan tak berarah dihitung sekali. Posisi ARCore tidak menjadi masukan pemilih. Pakai indeks `matches0` hloc dua arah dan keypoint dalam piksel asli dengan koreksi pusat piksel +0,5. Pasangan yang tidak tersedia dihitung sebagai `missing_matches` tanpa menjalankan matcher tambahan. Daftar matches yang tersedia tetap dipengaruhi pemilihan pasangan pada build lama.
3. Normalisasi dengan K masing-masing. Gunakan essential matrix dengan varian RANSAC OpenCV USAC_MAGSAC, probabilitas 0,999, maksimal 1.000 iterasi, batas 1,5 px dibagi rerata empat focal length. Angka ini menyaring galat korespondensi. Pada uji sintetis dua kamera dengan intrinsik berbeda dan 20 outlier, RANSAC biasa menghasilkan galat 0,941° di atas syarat 0,5°. Setelah mengganti estimator robust, ada 130 inlier dan galat terukur 0,0° dengan Rodrigues pada presisi OpenCV. Hitung inlier sesudah uji kedalaman positif `recoverPose`.
4. Rotasi ARCore relatif adalah R_b dikali transpose R_a. Keduanya memakai `arcore_cam_from_world` pada posisi nol. Hitung vektor rotasi dari transpose R_visual dikali R_ARCore. Normanya adalah galat total. Nilai mutlak proyeksi ke sumbu atas gedung dalam kamera pertama adalah komponen yaw. Urutkan 20 pasangan terburuk menurut yaw. Rentang waktu adalah selisih timestamp paling akhir dan paling awal di antara semua ujung pasangan sah, bukan bukti cakupan merata.
5. `spike/inspect_map.py` menghitung PCA 3D pusat kamera SfM model utama. Proyeksikan foto uji yang diterima menurut batas inlier inspect yang sudah ada pada sumbu pertama, potong ke interval peta, bagi rentang dengan panjang proyeksi peta. Tanpa foto diterima atau sumbu bermakna, hasil null. Satu foto diterima memberi rentang nol.
6. `server/gate.py` mempertahankan seluruh aturan lama. Jika ringkasan lama tidak memiliki pemeriksaan loop, aturan baru untuk loop tidak diterapkan. Di jalur berpose baru tanpa cukup pasangan, beri peringatan saja untuk kekurangan bukti. Peringatan p90 berjalan terpisah jika tersedia nilai. `server/scan_report.py` sudah menyalin gate ke `quality.gate`. Diagram pipeline sudah menampilkan pesan. `web/components/ScanReportPanel.tsx` kini menampilkan alasan dan peringatan yang sama di bawah keputusan.

## Dasar perbandingan

Angka berasal dari replay lokal berkas job melalui `replay.py` di folder riset privat. Jalankan dari akar worktree dengan Python 3.12 dan jalur runtime hloc. Masukan berupa metadata capture, deskriptor global, fitur, matches, ringkasan, inspect, hasil query, alignment bila tersedia dan pusat kamera dari `sfm/images.bin`. Proses salin hanya membaca melalui OpenSSH dengan timeout dan memeriksa ukuran atau SHA-256. Tidak ada foto yang disalin. Peta lab, basis data, layanan dan antrean tidak diubah.

Kolom lama mengulang keputusan gate basis memakai ringkasan tersimpan sebelum penambahan metrik. Kolom baru memakai masukan sama ditambah hasil pemeriksaan loop untuk `arcore_posed` serta sebaran foto uji. Keputusan publish menandakan lolos gate, tanpa menyimpulkan bahwa versi sudah pernah diterbitkan. Status publikasi dan ringkasan lengkap DB tidak dibaca. Jika alignment tidak tersedia, pemeriksaan lama yang bergantung pada metadata itu tidak dapat direproduksi sepenuhnya.

## Nilai yang dikunci

| Konstanta | Nilai | Alasan |
|---|---:|---|
| LOOP_MIN_GAP_S | 30 s, harus lebih | Bawaan tiket untuk mengeluarkan tetangga waktu. |
| LOOP_K | 5 | Batasi biaya verifikasi sambil mempertahankan beberapa kandidat per foto. |
| LOOP_RANSAC_PX | 1,5 px | Toleransi awal untuk estimasi rotasi visual terpisah dari verifikasi dengan pose tetap. |
| LOOP_MIN_INLIERS | 120 | Pilihan pertama dalam deret yang menekan galat yaw maksimum kedua job ke bawah 30° dan masih memberi lebih dari 100 pasangan per job. Batas 30° ini hanya dasar pemilihan kalibrasi, tidak dipakai untuk menyaring hasil menurut yaw. |
| MIN_LOOP_PAIRS | 10 | Butuh setidaknya sepuluh pengukuran sebelum median boleh menolak peta. Angka ini pilihan konservatif awal, bukan bukti bahwa pasangan independen. |
| MAX_LOOP_YAW_DEG | 3° | Angka bulat antara median 2,2815° dan 3,3072°. Tolak hanya jika median lebih besar dan jumlah pasangan cukup. |
| WARN_LOOP_YAW_DEG | 7° | Di antara p90 6,6041° dan 7,4101°. Peringatkan bila lebih besar. |
| MIN_TEST_SPAN_FRACTION | 0,50 | Cakupan di bawah setengah panjang sumbu utama perlu peringatan. Nilai ini memisahkan kedua contoh dan tidak menolak peta. |

### Kalibrasi saja

| Job | Kandidat | Sah | Tanpa matches | Geometri kurang | Median yaw ° | p90 yaw ° | Rentang waktu s | Cakupan uji | Lama | Baru | Alasan dan peringatan baru |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| 38 | 2408 | 122 | 1667 | 619 | 2.2815 | 6.6041 | 371.14 | 55.43% | publish | publish | Tidak ada |
| 39 | 2671 | 183 | 1776 | 712 | 3.3072 | 7.4101 | 409.50 | 6.61% | publish | reject | loop_inconsistent, loop_drift, test_photos_clustered |

Median dan p90 galat total berturut-turut 3,0503° dan 8,4534° pada 38, lalu 3,6999° dan 8,3039° pada 39. Waktu terukur replay lokal 3,58 s dan 7,41 s, termasuk pembacaan artefak. Perbedaan median yaw pada pasangan foto tidak mengukur langsung sudut antara dua lintasan.

Untuk memilih dukungan inlier, saya memeriksa jumlah pasangan sah, median, p90 dan maksimum yaw. Urutan angka per baris sesudah ID adalah minimum inlier, jumlah, lalu tiga galat dalam derajat. Hanya dua job kalibrasi yang digunakan.

```text
38 40 331 [  2.3879  14.3027 179.7587]
38 60 232 [  2.0745   7.0438 167.3954]
38 80 190 [ 2.1472  6.8051 50.2201]
38 100 138 [ 2.23    6.5056 14.3027]
38 120 122 [ 2.2815  6.6041 14.3027]
38 150 106 [ 2.3834  6.6551 14.3027]
38 200 68 [2.0081 5.2263 9.6109]
39 40 502 [  4.8138 159.1459 179.7244]
39 60 426 [  4.1386 156.1982 179.2216]
39 80 322 [  3.6997 119.2485 179.2216]
39 100 238 [  3.428   10.2904 172.6595]
39 120 183 [ 3.3072  7.4101 23.5735]
39 150 98 [ 3.8898  8.5332 23.5735]
39 200 12 [3.855  5.2498 6.9011]
```

Dengan ambang awal 40 inlier dan peringatan 5°, job 38 masih memberi `loop_drift`. Galat mendekati 180° pada sejumlah pasangan dengan dukungan kecil adalah observasi. Tanpa inspeksi foto saya tidak dapat memastikan penyebabnya. Saya tidak menyaring pasangan menggunakan besar galat terhadap ARCore.

### Dua puluh pasangan terburuk job 39

| Foto A | Foto B | Yaw ° | Total ° | Inlier |
|---|---|---:|---:|---:|
| 000107.jpg | 000345.jpg | 23.5735 | 24.0067 | 170 |
| 000109.jpg | 000339.jpg | 20.8280 | 20.8293 | 125 |
| 000110.jpg | 000342.jpg | 17.1344 | 17.3827 | 149 |
| 000106.jpg | 000345.jpg | 16.1100 | 16.7738 | 182 |
| 000164.jpg | 000281.jpg | 14.7799 | 15.0880 | 121 |
| 000503.jpg | 000565.jpg | 14.6443 | 15.0991 | 120 |
| 000109.jpg | 000345.jpg | 14.3956 | 15.0969 | 192 |
| 000163.jpg | 000281.jpg | 14.0692 | 14.4326 | 121 |
| 000107.jpg | 000351.jpg | 11.5335 | 12.4319 | 181 |
| 000107.jpg | 000341.jpg | 11.2497 | 11.2784 | 155 |
| 000501.jpg | 000562.jpg | 10.6964 | 11.1348 | 121 |
| 000107.jpg | 000350.jpg | 10.3114 | 11.3320 | 174 |
| 000108.jpg | 000351.jpg | 10.2814 | 10.8293 | 171 |
| 000106.jpg | 000342.jpg | 9.8950 | 10.9128 | 187 |
| 000106.jpg | 000343.jpg | 9.4815 | 10.6014 | 179 |
| 000512.jpg | 000576.jpg | 8.7379 | 8.8507 | 161 |
| 000108.jpg | 000350.jpg | 8.4454 | 8.7142 | 177 |
| 000503.jpg | 000568.jpg | 7.6852 | 7.9030 | 121 |
| 000505.jpg | 000564.jpg | 7.4985 | 7.5356 | 127 |
| 000506.jpg | 000566.jpg | 7.0563 | 7.1044 | 141 |

## Bukti tes dan batas klaim

- Sebelum perubahan, `uv run pytest -q` menghasilkan `1341 passed, 9 skipped in 143.54s (0:02:23)`. Perintah memakai lingkungan dari `uv sync --frozen --offline` dengan PYTHONPATH ke site-packages Python 3.12 dan Hierarchical-Localization yang sudah tersedia, Git Bash di PATH dan penulisan bytecode dinonaktifkan. Tidak mengubah manifest atau memasang dependensi baru.
- TDD di `tests/test_loop_check.py`. Delapan kasus pertama menghasilkan `8 failed in 2.57s` sebelum implementasi. Sesudah modul geometri dibuat, kasus drift masih menghasilkan `AssertionError: assert 'publish' == 'reject'` dan dua peringatan belum muncul. Dua tes tambahan untuk data degenerat dan integrasi inspect ditambahkan. Fixture CSV sempat kurang field correspondences lalu dilengkapi. Dua tes batas hasil kalibrasi gagal lebih dulu dengan `2 failed, 10 deselected in 3.22s` lalu `12 passed in 4.31s`.
- `npm ci --offline --no-audit --no-fund` dari lockfile di web. `node --test lib/` menghasilkan `tests 322`, `pass 322`, `fail 0`. `npm run build` menghasilkan `Generating static pages using 11 workers (15/15)` dan exit 0. Playwright membuka hasil static export dengan respons sintetis lokal untuk halaman job, lebar 1280 dan 375 px. Keputusan, alasan dan tiga jenis peringatan tampil tanpa luapan horizontal pada blok gate. Fixture awal tidak melayani /health sehingga muncul 404. Sesudah melengkapi fixture, konsol bersih. Tidak membuka dashboard produksi.
- Saat penyalinan, satu percobaan membaca pusat kamera ke subfolder lokal yang belum dibuat berakhir timeout. Transfer matches juga sempat putus. Subfolder dibuat dan penyalinan dilanjutkan dengan pemeriksaan SHA-256 terhadap sumber. Kedua set kalibrasi masing-masing menghasilkan `Completed, verified 9` untuk sembilan berkas.
- Keterbatasan utama adalah kandidat yang belum pernah dicocokkan, koridor dengan pola berulang, parallax kecil, dinding datar, dukungan pasangan yang mungkin terkumpul di satu tempat, dan ketidakpastian rotasi antar segmen. Pada rute satu arah bukti loop bisa kurang. Tidak ada jaminan bahwa semua peta bengkok terdeteksi. Cakupan sepanjang satu sumbu tidak menjamin setiap cabang teruji. Data kalibrasi tidak independen.

### Review sebelum penguncian

Reviewer terpisah menemukan nomor frame bisa terulang pada beberapa video. Tes regresi menunjukkan `Obtained: 0.1111111111111111` untuk rentang yang seharusnya 0,1. Perhitungan baru sekarang mengambil semua pusat kamera terdaftar pada model utama, sama dengan metode replay. Jalur pelaporan potongan lama tidak diubah. Tes pasangan HDF5 terbalik juga diperketat dengan permutasi nonidentitas. Uji akhir terfokus `uv run pytest -q tests/test_loop_check.py --tb=short` menghasilkan `13 passed in 4.63s`.

## Status saat penguncian

Tes sintetis dan kalibrasi memenuhi syarat. Belum ada angka validasi independen saat commit ini dibuat.
