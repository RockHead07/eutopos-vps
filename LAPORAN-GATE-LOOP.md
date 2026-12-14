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

## Validasi independen sesudah penguncian

Commit lokal `dc5eedb599f99554d289549a016f139df5104efe` sudah dibuat sebelum pemeriksaan ketersediaan job validasi. Tidak ada penyetelan ulang. OpenSSH melaporkan `job-34 directories: 0` pada akar peta. Job 34 tidak dinilai. Hasil verifikasi SHA-256 lima set lainnya adalah `Completed, verified 44`.

| Job | Kandidat | Sah | Tanpa matches | Geometri kurang | Median yaw ° | p90 yaw ° | Rentang waktu s | Cakupan uji | Lama | Baru | Alasan dan peringatan baru |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| 26 | 2226 | 501 | 657 | 1068 | 1.4610 | 4.0478 | 527.87 | 94.85% | publish | publish | Tidak ada |
| 28 | 2518 | 1444 | 253 | 821 | 1.0721 | 2.9787 | 1137.21 | 91.23% | publish | publish | Tidak ada |
| 30 | 1824 | 304 | 683 | 837 | 0.9369 | 4.6021 | 529.17 | 70.84% | reject | reject | Tidak ada |
| 33 | 1840 | 134 | 864 | 842 | 2.1095 | 6.3585 | 383.23 | 18.76% | publish | publish | test_photos_clustered |
| 35 | 955 | 215 | 519 | 221 | 1.1234 | 2.2649 | 137.69 | 48.18% | publish | publish | test_photos_clustered |

**Tidak ada transisi publish ke reject pada lima replay yang tersedia.** Job 33 dan 35 menggunakan `arcore_posed` dan mendapat peringatan cakupan foto uji. Job 26, 28 dan 30 tidak mencantumkan mapper di ringkasan lama. Metrik loop ketiganya dihitung terpisah untuk diagnosis. Gate produksi tidak mengasumsikan bahwa ketiganya berpose. Jika aturan loop diterapkan pada angka tersebut, ketiganya juga berada di bawah kedua batas yaw. Job 30 tetap ditolak oleh aturan lama `arcore_misaligned` dan mendapat peringatan lama `small_fragments`.

Perbandingan menggunakan implementasi gate dari `0b943fe` dan commit penguncian di atas. Skrip lokal `validate.py` membandingkan hasil basis dengan gate baru pada masukan tanpa metrik baru sebelum menambahkan metrik. Semua pemeriksaan kesetaraan itu lulus. Replay ini menggunakan artefak yang tersimpan dan tidak mengulang rekonstruksi GPU. Tidak ada bukti dari DB bahwa suatu versi benar-benar pernah terbit.

### Cek alignment dan bukti pelaksanaan

Job 26 dan 28 memiliki transformasi tersimpan tanpa persentase galat di atas 1 m. Perhitungan ulang menggunakan `quick_align.from_arcore` memberi persentase sama dengan menerapkan transformasi tersimpan melalui `sim3.from_align`. Job 30 tidak memiliki align.json. Untuk kedua kolom keputusan saya menggunakan hasil hitung ulang dari 479 pusat kamera yang terdaftar dan posisi capture. Karena ringkasan alignment asli job 30 tidak tersedia, keputusan lama pada baris itu adalah estimasi replay aturan basis.

Keluaran pemeriksaan lokal `check_residuals.py` berurutan menurut ID, sumber transformasi, jumlah pasangan, median dan maksimum meter, jumlah dan persentase di atas 1 m, lalu persentase hasil estimasi ulang.

```text
26 saved 569 0.105 11.315 over_1m 1 0.2 refit 0.2
28 saved 661 0.131 14.483 over_1m 2 0.3 refit 0.3
30 recomputed 479 0.158 17.067 over_1m 150 31.3 refit 31.3
33 saved 460 0.056 0.187 over_1m 0 0.0 refit 0.0
35 saved 229 0.029 0.081 over_1m 0 0.0 refit 0.0
```

Hasil akhir dari akar worktree, termasuk regresi dua video. Lingkungan pengujian memakai Python 3.12, OpenCV 5.0.0, h5py 3.16.0 dan pycolmap 4.2.0.

```text
uv run pytest -q
1354 passed, 9 skipped in 167.15s (0:02:47)
uv run ruff check .
All checks passed!
uv run ruff format --check .
277 files already formatted
git diff --check 0b943fe..HEAD
```

Perintah terakhir keluar dengan kode 0 tanpa temuan. Reviewer independen memeriksa ulang kedua perbaikan pada commit penguncian. Tidak ada deploy, push, PR atau merge.

**Kesimpulan.** Uji sintetis lulus. Kalibrasi memenuhi kedua syarat. Validasi independen selesai untuk lima job dengan dua job berpose yang terkonfirmasi. Tidak ada contoh bengkok berlabel independen yang mengukur kemampuan deteksi di luar kalibrasi. Karena itu hasil ini belum membuktikan sensitivitas di koridor lain.

## Addendum tiket 18 | Bukti visual lintas lintasan

**Tidak ada pasangan sah yang menghubungkan lintasan berangkat dan pulang dalam rentang tiket 19.** Pada job 38, 0 dari 512 kandidat lintas lintasan lolos. Pada job 39, 0 dari 652 lolos. Keputusan reject job 39 tetap sama. Hasil ini membatasi tafsirnya. Gate menemukan ketidakkonsistenan rotasi pada kumpulan pasangan yang lolos, tetapi tidak mengukur langsung selisih yaw antara dua lintasan yang ditentukan.

### Pembagian kandidat

Rentang inklusif nomor foto diambil dari tiket 19. Job 38 memakai 60 sampai 380 untuk berangkat dan 420 sampai 561 untuk pulang. Job 39 memakai 120 sampai 420 dan 450 sampai 617. Setiap pasangan tak berarah dihitung sekali. Kedua foto harus berada dalam rentang yang ditentukan untuk mendapat label lintasan.

Arah pandang memakai sumbu optik +Z kamera dari `rotation_xyzw` ARCore, diproyeksikan ke bidang horizontal. Hasilnya juga dicek dengan rotasi quaternion Unity langsung. Pasangan dengan dot product negatif berarti berlawanan, positif berarti searah. Ini membagi arah pandang ke dua setengah bidang, terpisah dari arah orang berjalan. Tidak ada pasangan tepat tegak lurus. Klasifikasi dilakukan setelah pemilihan kandidat, tanpa mengubah aturan gate.

- **a** lintas lintasan, pandangan berlawanan.
- **b** lintas lintasan, pandangan searah.
- **c** satu lintasan, pandangan searah.
- **d** satu lintasan, pandangan berlawanan. Dicatat agar total lengkap.
- **out** setidaknya satu foto di luar rentang. Tidak dipaksa masuk ke a, b atau c.

| Job | Kelompok | Kandidat | Tanpa matches | Ada matches, gagal geometri | Sah | Median yaw ° | p90 yaw ° |
|---|---|---:|---:|---:|---:|---:|---:|
| 38 | a | 489 | 364 | 125 | 0 | n/a | n/a |
| 38 | b | 23 | 16 | 7 | 0 | n/a | n/a |
| 38 | c | 1110 | 822 | 231 | 57 | 1,8156 | 4,0390 |
| 38 | d | 5 | 0 | 5 | 0 | n/a | n/a |
| 38 | out | 781 | 465 | 251 | 65 | 3,2486 | 7,5321 |
| 39 | a | 652 | 451 | 201 | 0 | n/a | n/a |
| 39 | b | 0 | 0 | 0 | 0 | n/a | n/a |
| 39 | c | 1176 | 776 | 301 | 99 | 3,4259 | 5,9439 |
| 39 | d | 0 | 0 | 0 | 0 | n/a | n/a |
| 39 | out | 843 | 549 | 210 | 84 | 2,6211 | 10,1654 |

Untuk kelompok **a**, job 38 kehilangan **364/489 (74,44%)** kandidat dan job 39 **451/652 (69,17%)** karena entri pasangan tidak ditemukan di `matches.h5` dalam kedua urutan. Semua 125 dan 201 kandidat sisanya mempunyai entri tetapi tidak menghasilkan rotasi sah. Gagal geometri mencakup jumlah korespondensi kurang, estimasi essential gagal atau dukungan inlier setelah uji kedalaman positif kurang dari 120. Tidak ada pencocokan ulang. Penyebab pasti hilangnya entri tidak dapat ditentukan dari HDF5 saja.

### Baseline dan lokasi pasangan sah

Baseline utama adalah jarak Euclidean 3D antarpusat kamera akhir SfM dari `images.bin` sesudah transformasi `align.json` ke meter. Baseline ARCore dari `position` per foto disertakan sebagai pembanding. Sumbu koridor adalah komponen utama horizontal pusat kamera akhir lintasan berangkat untuk masing-masing job. Orientasi mengikuti urutan berangkat. Nol berada di proyeksi minimum lintasan berangkat. Panjang proyeksi berangkat 25,47 m pada job 38 dan 28,13 m pada job 39. Posisi s adalah proyeksi titik tengah kedua kamera pada sumbu ini, tanpa pemotongan. Posisi tersebut tidak menunjukkan lokasi objek yang terlihat. Kerangka kedua job dihitung terpisah.

Setiap sel angka menampilkan **p10 / median / p90 (minimum s.d. maksimum)** dalam meter. Kuantil dihitung per pasangan dengan interpolasi linear. Nilai n/a berarti tidak ada pasangan sah, bukan jarak atau galat nol.

| Job | Kelompok | Sah | Baseline SfM (m) | Baseline ARCore (m) | Posisi s (m) |
|---|---|---:|---|---|---|
| 38 | a | 0 | n/a | n/a | n/a |
| 38 | b | 0 | n/a | n/a | n/a |
| 38 | c | 57 | 1,36 / 2,28 / 3,78 (1,17 s.d. 6,85) | 1,40 / 2,40 / 3,83 (1,21 s.d. 6,87) | 6,84 / 8,09 / 24,86 (6,15 s.d. 24,98) |
| 38 | out | 65 | 4,13 / 20,58 / 21,12 (3,86 s.d. 21,45) | 4,14 / 20,57 / 21,10 (3,87 s.d. 21,43) | 8,83 / 9,04 / 24,43 (1,52 s.d. 24,51) |
| 39 | a | 0 | n/a | n/a | n/a |
| 39 | b | 0 | n/a | n/a | n/a |
| 39 | c | 99 | 6,48 / 6,84 / 7,36 (6,18 s.d. 9,66) | 6,50 / 6,86 / 7,37 (6,20 s.d. 9,70) | 17,34 / 18,00 / 18,84 (7,90 s.d. 19,21) |
| 39 | out | 84 | 2,82 / 7,11 / 20,58 (1,97 s.d. 21,47) | 2,90 / 7,08 / 20,67 (1,94 s.d. 21,55) | -2,23 / 1,14 / 9,21 (-2,33 s.d. 9,63) |

Pada kelompok c job 38, 50 pasangan sah berasal dari lintasan berangkat dan 7 dari pulang. Titik tengahnya tersebar sebanyak 4, 37, 4 dan 12 pada empat bagian sama panjang dari awal hingga akhir sumbu. Pada job 39, hanya 2 pasangan berasal dari berangkat dan 97 dari pulang. Distribusi empat bagiannya 0, 2, 97 dan 0. Sebanyak **97 dari 99** titik tengah terkumpul di kuartal ketiga. Banyaknya pasangan belum menunjukkan cakupan yang merata.

### Lokasi kandidat kelompok a sebelum verifikasi geometri

Karena kelompok a tidak memiliki pasangan sah, tabel terpisah ini menunjukkan distribusi kandidatnya. Kolom jarak dan lokasi dalam meter memakai **p10 / median / p90**. Sudut pandang adalah sudut antara dua sumbu optik horizontal, berbeda dari galat yaw visual.

| Job | Entri matches | Kandidat | Baseline SfM (m) | Posisi s (m) | Median sudut pandang ° |
|---|---|---:|---|---|---:|
| 38 | Tidak ada | 364 | 7,42 / 14,84 / 17,08 | 12,42 / 16,86 / 18,57 | 176,59 |
| 38 | Ada | 125 | 7,26 / 14,36 / 21,85 | 11,49 / 15,93 / 19,08 | 173,35 |
| 39 | Tidak ada | 451 | 7,39 / 16,12 / 17,97 | 9,90 / 17,03 / 18,93 | 172,72 |
| 39 | Ada | 201 | 1,28 / 7,49 / 16,40 | 6,65 / 13,15 / 14,03 | 173,33 |

### Rekonsiliasi dengan tiket 18

Analisis lokal menjalankan kembali `candidate_pairs` dan `_measure` dari `dc5eedb` pada semua foto, lalu mengelompokkan pasangan. Memotong daftar foto sebelum retrieval akan mengubah top K. Total kandidat, pasangan tanpa matches, pasangan gagal geometri, pasangan sah, median dan p90 yaw global, serta urutan 20 pasangan terburuk cocok dengan kedua `replay.json` awal. Pengulangan kedua menghasilkan angka kelompok yang sama.

- Job 38 memiliki 2.408 kandidat, 1.667 tanpa matches, 619 gagal geometri dan 122 sah. Sebanyak 65 dari 122 pasangan sah dan 18 dari 20 pasangan dengan yaw terburuk masuk kelompok out.
- Job 39 memiliki 2.671 kandidat, 1.776 tanpa matches, 712 gagal geometri dan 183 sah. Sebanyak 84 dari 183 pasangan sah dan 12 dari 20 pasangan dengan yaw terburuk masuk kelompok out. Pasangan terburuk 000107 dan 000345 termasuk out karena 107 mendahului awal rentang berangkat 120.

Dengan demikian seluruh bukti yang dipakai gate pada kedua job berasal dari kelompok c dan out. Pasangan out mungkin mencakup belokan atau bagian lain yang tidak dilabeli. Data ini tidak cukup untuk menyatakan tidak ada loop fisik di seluruh sesi atau bahwa menambahkan matches saja akan memulihkannya. Tidak ada ambang yang diubah atau dikunci ulang.

## Keputusan 14 Des: mode bayangan

1. Pada job 38 dan 39, kelompok a dan b tidak memiliki pasangan sah. Dalam rentang berlabel, metrik hanya mengukur konsistensi rotasi ARCore terhadap foto dalam satu lintasan. Pasangan di luar rentang belum terklasifikasi. Penutupan loop antar lintasan belum terbukti.
2. Pada job 39, 97 dari 99 pasangan sah kelompok c berasal dari lintasan pulang. Konsentrasi di zona persilangan sesuai dengan analisis lintasan independen. Median yaw global 2,28° dan 3,31° dekat dengan ambang 3,0°. Belum ada data independen yang membuktikan ambang itu memisahkan kedua kondisi.
3. Bagus menyetujui `LOOP_CHECK_REJECTS = False`. Gate tetap menghitung dan menampilkan `loop_inconsistent` sebagai peringatan tanpa mengubah keputusan. Bagus menilai kembali penolakan setelah 3 sampai 5 scan baru (minimal 3) dengan protokol titik tengok, minimal 10 pasangan sah antar lintasan, dan bukti bahwa ambang sekarang memisahkan hasil tanpa penyetelan ulang.

### Replay tiket 20

| Job | Sebelum 18 | Tiket 18 | Tiket 20 | Peringatan baru sejak sebelum 18 |
|---|---|---|---|---|
| 26 | publish | publish | publish | Tidak ada |
| 28 | publish | publish | publish | Tidak ada |
| 30 | reject | reject | reject | Tidak ada |
| 33 | publish | publish | publish | `test_photos_clustered` |
| 35 | publish | publish | publish | `test_photos_clustered` |
| 38 | publish | publish | publish | Tidak ada |
| 39 | publish | reject | publish | `loop_drift`, `loop_inconsistent`, `test_photos_clustered` |

Replay gate `0b943fe`, `dc5eedb` dan `07cd581` memakai `summary.json`, `inspect.json`, metrik tersimpan di `replay.json` dan alignment seperti pada validasi di atas. Hasil lengkap kedua versi lama cocok dengan arsip untuk ketujuh job. Hanya job 39 mendapat peringatan tambahan terhadap tiket 18, yaitu `loop_inconsistent`. Job 30 tetap ditolak karena `arcore_misaligned` dengan peringatan lama `small_fragments`, berdasarkan estimasi alignment tiket 18. Pipeline tidak dijalankan ulang. Keputusan gate tidak membuktikan publikasi.

### Tes tiket 20

Satu tes lama berubah, `test_return_trip_loop_from_hdf5`, karena yaw 9° kini harus menghasilkan `publish`, alasan kosong dan dua peringatan. Tes baru `test_loop_inconsistent_rejects_when_promoted` memeriksa penolakan saat sakelar aktif. `test_loop_warning_preserves_other_decisions` memeriksa `hold` dan `reject` dari aturan foto uji.

```text
Sebelum perubahan gate
test_return_trip_loop_from_hdf5[9]
E   AssertionError: assert 'reject' == 'publish'
4 failed, 1 passed, 11 deselected in 8.07s

Sesudah perubahan gate
uv run pytest tests/test_gate.py tests/test_loop_check.py
46 passed in 5.16s
uv run pytest -q
1357 passed, 9 skipped in 163.58s (0:02:43)
uv run ruff check .
All checks passed!
uv run ruff format --check .
277 files already formatted
```
