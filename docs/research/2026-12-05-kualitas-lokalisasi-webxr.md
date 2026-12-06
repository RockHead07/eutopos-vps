# Kenapa lokalisasi WebXR kalah dari native, dan apa yang dilakukan vendor VPS web

Riset 5 Des 2026 (dua agen paralel, sumber primer: kode Chromium, kode SDK npm/GitHub, dokumentasi resmi), diverifikasi
ulang oleh Claude terhadap kode spike dan PlayCanvas 2.23.3 di worktree ini.

## 1. Data yang memicu

Uji 4 Des 2026 malam, lantai 10, HP yang sama:

| | Gambar | fx / fy | cx / cy | Inlier median | Berhasil |
|---|---|---|---|---|---|
| Native Unity (ARCore CPU image) | 1080 x 1920 | 1364 / 1373 | 539,5 / 956 | 256 (maks 347) | hampir semua |
| Spike WebXR (`camera-access`) | 851 x 1920 | 1347 / 1347 | 425,5 / 960 | 12 dan 16,5 (maks 129) | 1/29 dan 6/32 |

Kerapatan piksel dan fokus kamera sama; gambar WebXR adalah tekstur ARCore 1920x1080 yang diputar lalu dipotong ke
aspek layar (Chromium `arcore_gl.cc`, `GetCameraImageSize` + uv_transform). Bidang pandang horizontal hilang 21%.
Itu tidak cukup menjelaskan penurunan inlier 15 kali.

## 2. Kandidat penyebab, berurutan

1. **Fokus tetap.** Chromium hanya memanggil `ArConfig_setFocusMode(AUTO)` saat image tracking aktif
   (`device/vr/android/arcore/arcore_impl.cc`); selain itu berlaku default ARCore `AR_FOCUS_MODE_FIXED`. Unity AR
   Foundation meminta autofocus. Tidak ada API web untuk mengubahnya. Belum diukur.
2. **Orientasi gambar.** Chromium membuat tekstur ber-origin kiri bawah; PlayCanvas `syncCameraColorTexture` membalik Y
   saat menyalin ke `view.textureColor` (`blitFramebuffer(0, height, width, 0, ...)`); spike membaca salinan PlayCanvas
   itu, `readPixels` mengembalikan baris bawah lebih dulu, `ImageData` menganggap baris pertama di atas. Rantai ini
   menghasilkan gambar tegak, jadi dugaan cermin lemah. MultiSet membaca tekstur mentah lalu membalik sendiri, konsisten
   dengan analisis ini. Tetap belum dibuktikan dengan satu gambar asli.
3. **FOV 21% lebih sempit.** Perkiraan dampak kecil, belum diukur.
4. **Principal point.** Chromium memakai kamera virtual terpusat (cx, cy di tengah). Dampak beberapa piksel.
5. **Pra-pemrosesan server** untuk potret selebar 851, atau frame basi. Belum diperiksa.

## 3. Apa yang dilakukan vendor

| Vendor | Sumber kamera | Frame kueri | Lainnya |
|---|---|---|---|
| MultiSet (`@multisetai/vps` 2.5.0) | WebXR `camera-access` (Android Chrome; iOS tidak didukung) | `readPixels`, balik vertikal, sisi terpanjang <= 1280 px, JPEG 0,7, intrinsik dari `projectionMatrix` | multi-frame 4 sampai 6 frame jarak 400 sampai 800 ms + pose tracker; prior posisi (radius 25 m), tinggi lantai; retry fix pertama 5x; fallback pencarian lebih dalam; ambang confidence 0,5 |
| Immersal (`vps-for-web`) | getUserMedia 960x720, orientasi dari `deviceorientation` | diperkecil 0,25 (sekitar 240x180), PNG, kirim kuaternion orientasi | basis data intrinsik per perangkat, estimasi fokus online |
| 8th Wall / Niantic | getUserMedia + SLAM WASM, 960x720, daftar per model ponsel | klien VPS web tertutup | tabel intrinsik per perangkat; VPS2 native "Temporal Fusion" |
| Zappar | web camera + sensor | untuk VPS menyarankan WebXR (ARCore) di Android, App Clip di iOS | mendokumentasikan sensor web kurang presisi, timestamp tidak akurat |
| Snap Camera Kit Web, Google Geospatial, Sturfee | tidak ada VPS web publik | | |

Kesimpulan: arsitektur kita (WebXR `camera-access` + VPS server) sama dengan MultiSet, satu-satunya vendor yang
membuka kodenya untuk jalur ini. Vendor justru mengirim gambar lebih kecil, jadi resolusi bukan masalahnya. Selisih
kita dengan vendor: kueri satu frame, tanpa prior, tanpa retry, dan penyebab 15x di atas yang belum terisolasi.

## 4. Praktik yang layak diadopsi

1. Isolasi penyebab 15x dulu (eksperimen di bagian 5).
2. Kueri multi-frame dengan pose tracker WebXR ke `/localize-multi` yang sudah ada di server (PR vps #115, #117).
3. Prior posisi setelah fix pertama dan tinggi lantai.
4. Retry fix pertama, ambang confidence, fusi temporal (logika serupa sudah ada di app native `feat/markerless-fase2b`).
5. UI pemandu: gerak pelan, arahkan ke fitur khas, jeda stabil sebelum capture.

## 5. Eksperimen isolasi (murah, satu sesi 10 menit)

- Proxy spike menyimpan JPEG yang dikirim (folder lokal di luar repo, foto berisi orang tidak dipakai).
- Di titik yang sama ambil frame native (`last-frame.jpg`) dan frame WebXR.
- Ukur luring: orientasi (lihat gambar), ketajaman (variansi Laplacian), lalu kirim ulang ke `/localize`:
  WebXR apa adanya, WebXR dibalik, native dipotong ke lebar 851 dengan intrinsik yang sama.
- Hasil yang diharapkan: native terpotong tetap ratusan inlier berarti FOV bukan penyebab; WebXR jauh lebih buram
  berarti fokus; WebXR dibalik melonjak berarti orientasi.

## Sumber

- Chromium: `device/vr/android/arcore/arcore_gl.cc`, `arcore_impl.cc`, `arcore.cc`, `ar_image_transport.cc`
  (chromium.googlesource.com, cabang main).
- Spesifikasi: https://immersive-web.github.io/raw-camera-access/ dan explainer di repo yang sama.
- PlayCanvas v2.23.3 `src/platform/graphics/webgl/webgl-xr-bridge.js`.
- MultiSet: https://cdn.jsdelivr.net/npm/@multisetai/vps@2.5.0/README.md dan `dist/core/index.js`;
  https://docs.zap.works/mattercraft/vps/multiset/
- Immersal: https://github.com/immersal/vps-for-web
- 8th Wall: https://github.com/8thwall/8thwall (`constraints-helper.ts`, `c8/geometry/intrinsics.cc`);
  https://nianticspatial.com/docs/nsdk/how-to/vps/vps_best_practices/
- Zappar: https://www.zappar.com/blog/create-more-immersive-webar-with-zappars-new-world-tracking/ ,
  https://docs.zap.works/mattercraft/previewing-and-publishing/app-clips-and-webxr/
- ARCore focus mode: https://developers.google.com/ar/reference/c/group/ar-config

## 6. Sudah diterapkan di spike (5 Des, belum commit)

- `?mode=multi`: 4 frame berjarak 500 ms beserta pose WebXR ke `/localize-multi`. Pose dikonversi ke kerangka Unity
  (`xrPoseToUnity`), hasil penyelarasan server dikembalikan ke kerangka spike (`unityAlignmentToXr`). Paritas dengan
  `server/align4dof.solve_from_poses` dicek di 5 kasus acak: selisih maksimal 2,7e-15 m.
- Skor ketajaman (variansi Laplacian, `laplacianVariance`) dicatat di setiap entri log, mode tunggal maupun multi.
- Proxy meneruskan `/localize-multi`, menyimpan kedua jenis permintaan bila `SPIKE_DUMP_DIR` diisi, dan menyajikan
  halaman dengan query string (sebelumnya `/?mode=multi` dijawab 404).
- Intrinsik sudah memakai p[8] dan p[9] dengan origin kiri atas sebelum riset ini, tidak perlu diubah.

Protokol lab berikutnya: di tiap titik, satu lokalisasi native, lalu spike mode tunggal (3 frame) dan mode multi
(satu batch, gerakkan HP pelan ke samping), lalu bandingkan inlier, ketajaman, dan keberhasilan.

## 7. Hasil isolasi lapangan 5 Des (titik 1, dekat Lift)

- Penyebab utama inlier rendah: spike membaca `view.textureColor` PlayCanvas yang tetap berukuran viewport CSS
  (360x810), sehingga JPEG 851x1920 hanya berisi pojok kiri atas (sekitar 18%), sisanya hitam. Diperbaiki dengan
  membaca tekstur kamera Chromium langsung, membalik baris, dan menolak frame yang pojoknya tidak opak.
- Setelah perbaikan, mode tunggal 13/13 berhasil, inlier median 146 (80 sampai 436). Sebelumnya 12 sampai 81.
  Latensi klien 0,68 sampai 0,82 s (server 0,2 sampai 0,3 s), FPS 28 sampai 30. Dugaan fokus tetap tidak didukung data.
- Mode multi 3/5 berhasil. Frame yang baik sepakat dalam 0,1 sampai 0,5 m dan di bawah 1,5 derajat, termasuk batch
  dengan sebaran heading 165 derajat, jadi pose WebXR dan konversi kerangka sudah benar.
- Penyebab gagal multi: HP diputar terlalu cepat (sampai 96 derajat per 500 ms, frame ke-4 buram, inlier 0 sampai 10
  di 4 dari 5 batch); pintu lift kembar memberi alias sekitar 3,8 m dengan yaw sama; pilar dan dinding putih minim tekstur.
- Mode tunggal mengganti penyelarasan setiap 3 s tanpa fusi, sehingga satu frame salah memindahkan pin beberapa meter.
  Ini kandidat penjelas "drift". Belum terbukti karena permintaan tunggal belum mencatat pose AR.
- MultiSet web 2.5.0 (dibaca langsung): tanpa gerbang gerak atau ketajaman, tanpa fusi di SDK, petunjuk posisi dari pose
  terakhir (radius 5 sampai 100 m), relokalisasi latar tiap 30 s (10 sampai 180), JPEG 0,7, sisi terpanjang 1280 px.
