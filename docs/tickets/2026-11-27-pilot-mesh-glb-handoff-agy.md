# Tiket Agy · Pilot mesh GLB untuk editor 3D Eutopos

**Pelaksana** Agy
**Penilai** Agen independen setelah artefak diserahkan, lalu Bagus untuk penilaian visual
**Putusan** Pilot satu ruas sebelum keputusan integrasi ke editor web atau multifloor

## Tujuan

Buat jalur lokal yang bisa diulang untuk menghasilkan mesh GLB dari satu sesi foto RGB berpose. Pilot harus menjawab dua pertanyaan. Apakah permukaan lantai, dinding, dan kusen cukup utuh untuk penempatan POI? Apakah tekstur foto menambah detail visual pada geometri yang sama?

Peta VPS target yang sedang dibahas adalah `testing-lantai-10` versi 1, ID versi 10, job #26. Peta VPS dan Gaussian Splat-nya sudah tersedia. Graf area belum memiliki ruangan. Pilot mesh memakai hasil scan baru sebagai input yang ditetapkan terpisah dan berjalan offline.

## Dasar keputusan

Spike 10c memakai 116 kamera terdaftar, geometric depth sebagai input fusion, dan Poisson meshing. Metrik baseline mencatat **90,58% piksel geometric depth tanpa estimasi, 69,09% segitiga di komponen terbesar, 78,691 menit untuk tahap 1–5, dan 289.998 segitiga**. GLB memakai warna per verteks. Bagus menilai lantai dan kedua dinding belum cukup terbaca. [Metrik 10c](D:/spike-lapangan/riset-immersal-mesh/dense-spike-10c/metrics.json) · [Handoff mesh](D:/Dev/Projects/eutopos-vps/docs/mesh-spike-2026-11.md)

Immersal menyediakan capture foto manual dan konstruksi server untuk textured GLB. Preset densifikasi dan algoritme backend belum diketahui. Eutopos akan menguji hipotesis coverage serta texturing dari bukti asal sendiri. [Immersal Mapper](https://immersal.com/app) · [Riset dan bukti REA](D:/wt/immersal-mesh-research/docs/immersal-android-mesh-research.md)

## Masukan

- Satu sesi APK Capture dengan Otomatis mati, mencakup tikungan L, satu pilar, dan satu pintu. Simpan `images/`, `frames.jsonl` beserta metadata kamera, serta catatan tiga pass. Ambil foto uji di luar set mapping. Data disimpan di luar Git.
- Catat lebar pintu sebagai ukuran fisik pembanding. Jika lebar itu dipakai untuk menyetel skala model, gunakan ukuran fisik kedua sebagai holdout, misalnya jarak antardua tanda yang bisa diidentifikasi kembali. Catat cara pengukuran dan ketidakpastiannya.
- Tetapkan sebelum proses dense tiga region yang bisa diulang penilai, yakni bidang lantai, bidang dinding, dan kusen pintu. Simpan foto referensi atau mask lokal. Kunci pose render, lokasi klik, permukaan yang diharapkan terkena raycast, dan toleransi ukuran fisik sebelum melihat hasil. Simpan ID atau SHA-256 manifest input, jumlah foto, ukuran, segmen tracking, dan jumlah kamera terdaftar.
- Jika scan belum diterima, lakukan audit baseline dan smoke test pada fixture yang tersedia. Tandai uji lapangan sebagai tertunda sampai input lengkap.

## Pekerjaan Agy

1. **Audit sebelum mengganti algoritme.** Baca `metrics.json` dan periksa artefak 10c yang tersedia. Pada input pilot, laporkan persentase kedalaman valid global dan per region untuk photometric dan geometric depth. Catat kualitas *fused point cloud* pada tiga region. Jika depth map baseline sudah tidak tersimpan, labeli perbandingan per region baseline sebagai belum tersedia.
2. **Buat kontrol dan satu varian geometri.** Pada input pilot yang sama, buat kontrol yang sedekat mungkin dengan konfigurasi 10c. Buat satu varian yang mengubah satu tahap berdasarkan audit. Bila fused point cloud sudah cukup utuh, bandingkan Poisson dengan mesher alternatif yang tersedia di lingkungan yang sudah disetujui. Bila data hilang sebelum fusion, fokus pada satu perubahan konfigurasi dense atau fusion dan ukur dampak terhadap cakupan serta galat fisik. Catat versi alat, argumen efektif, waktu setiap tahap, dan perubahan yang dibutuhkan untuk mengulangnya. Laporkan alat yang tidak tersedia sebagai blocker.
3. **Ekspor dua tampilan dari geometri terpilih.** Sediakan GLB dengan material netral dan GLB dengan UV dan tekstur foto bila toolchain mendukung. Pertahankan skala, transformasi, dan posisi geometris setiap segitiga. UV seam boleh membuat indeks atau jumlah vertex berbeda. Sertakan tampilan dari pose kamera yang sama. Catat kerangka koordinat dan cara model ditempatkan di kerangka gedung, serta kapan skalanya diukur atau hanya diasumsikan.
4. **Laporkan keluaran dan putusan.** Serahkan skrip atau perintah reproduksi, log per tahap, `metrics.json`, GLB, tangkapan layar dalam pose yang ditetapkan, dan SHA-256 artefak. Jelaskan hasil setiap kriteria dengan bukti langsung. Untuk tampilan editor, buktikan klik atau snap POI pada lantai dan di dekat pintu melalui viewer atau harness lokal yang memakai mesh yang sama.

## Kriteria penilaian

| Kriteria | Ambang pilot |
| --- | --- |
| Geometri | Lantai di ruas uji tersambung, bidang dinding utama terbaca, dan bukaan pintu terlihat pada tampilan netral. Permukaan palsu yang menutup jalur atau bukaan menggagalkan kriteria. |
| Kelayakan editor | Lantai dan kusen dapat dipilih atau dipakai untuk snap POI dari minimal dua sudut penilaian yang disepakati. Simpan raycast hit dalam koordinat model atau gedung dan tangkapan layar. Hit harus mengenai permukaan yang ditetapkan. |
| Acuan fisik | Bandingkan panjang pada model dalam meter dengan ukuran holdout menggunakan toleransi yang dikunci. Jika holdout atau toleransi belum tersedia, tandai kriteria BELUM DIBUKTIKAN. |
| Efisiensi dan ukuran | Pembanding terhadap 10c. Laporkan durasi tahap 1–5 dibanding 30 menit, komponen terbesar dengan vertex bersama dibanding 85%, ukuran file dibanding 15 MiB, dan jumlah segitiga dibanding 300.000. Hitung konektivitas pada geometri netral agar UV seam tidak memengaruhi angka. Catat ukuran ruang, perangkat, dan ukuran file juga dalam byte. |
| Tekstur | Kriteria hasil visual tambahan. Bukti UV dan gambar tekstur di GLB, cakupan face yang mendapat tekstur, serta lubang yang masih terlihat. Jika toolchain belum mendukung, tandai BELUM DIBUKTIKAN. Bandingkan material netral dan tekstur dari pose pandang yang sama. |

Agen penilai memverifikasi hash, transformasi, metrik, dan bukti visual. Putusan pilot mensyaratkan kontrol dan varian dengan input yang sama serta reproduksi yang bisa diperiksa. Ia memberi status **LULUS**, **GAGAL**, atau **BELUM DIBUKTIKAN** per kriteria. Kriteria wajib adalah Geometri, Kelayakan editor, dan Acuan fisik. Satu kriteria wajib gagal menghasilkan putusan GAGAL. Jika tidak ada kegagalan tetapi bukti wajib belum lengkap, gunakan BELUM DIBUKTIKAN. Efisiensi dan tekstur dilaporkan tersendiri untuk keputusan integrasi. Bagus memutuskan penilaian visual dan apakah hasil layak dipakai di editor.

## Batas eksekusi

Gunakan worktree terpisah dan data di luar repo. Jalur GPU memakai lingkungan yang sudah diizinkan pemilik. Dataset gedung tetap lokal kecuali Bagus memberi izin pengiriman ke tujuan tertentu. Perubahan di production, instalasi dependensi baru, commit, push, merge, dan aktivasi area di server memerlukan arahan terpisah. Fokus pilot adalah artefak dan bukti satu ruas.
