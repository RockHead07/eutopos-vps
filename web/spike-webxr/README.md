# Spike WebXR dan VPS

Dari folder `web/`, jalankan `npm ci` bila `node_modules/` belum tersedia. Jalankan `node --test spike-webxr/` untuk memeriksa logika pose dan proxy dengan upstream lokal.

## Siapkan proxy

Atur `EUTOPOS_TOKEN_FILE` di PC ke berkas token yang disediakan untuk pengujian. Aplikasi membaca JSON dengan kunci `base_url`, `client_id`, dan `client_secret`. Simpan berkas tersebut di luar folder spike.

```powershell
$env:EUTOPOS_TOKEN_FILE = 'PATH_KE_BERKAS_TOKEN'
node spike-webxr/proxy.mjs
```

Proxy mendengarkan `localhost` di port 8443. Hubungkan ponsel Android dan jalankan perintah berikut dari terminal lain.

```text
adb reverse tcp:8443 tcp:8443
```

Buka `http://localhost:8443` di Chrome pada ponsel. Ketuk **Mulai AR**, izinkan kamera bila diminta, dan periksa HUD. Bila `PORT` diganti, gunakan port yang sama untuk proxy, kedua sisi `adb reverse`, dan URL. Hentikan proxy dengan Ctrl+C setelah pengukuran.

## Pengukuran Task 1 Step 5

1. Mulai di titik pilar dekat Lift. Berdiri di titik yang sama dan jaga arah kamera sebanding di kedua klien. Ambil 10 percobaan lokalisasi di Chrome dan 10 di APK native yang sudah tersedia. Simpan log web dengan **Unduh log** dan catat hasil native.
2. Ulangi di titik Lift Dosen. Muat ulang halaman web sebelum pengukuran berikutnya agar log kedua titik terpisah.
3. Catat resolusi dan orientasi frame kamera dan perbedaannya dari orientasi layar, median inlier, latensi, FPS rata-rata, serta jumlah pose diterima untuk masing-masing titik. Simpan tangkapan layar posisi panah dan pin.
4. Periksa kriteria desain. Sesi AR dan akses kamera perlu berjalan dengan DOM overlay terlihat, median inlier web minimal 70% dari native, FPS rata-rata minimal 30 pada interval 3 detik, dan penempatan panah serta pin secara visual berselisih kurang dari sekitar 0,3 m.

Log JSON memuat satu entri per percobaan `/localize`, termasuk latensi HTTP dari sebelum `fetch` sampai JSON dibaca dan nilai FPS terbaru dari jendela sekitar satu detik. Foto tidak ikut masuk log. Panah dan pin memerlukan `floor_z` dan versi navgraph yang cocok dengan hasil lokalisasi. Pin memakai target bernama persis `Lift`.

## Intrinsik dan readback

Intrinsik memakai ukuran kamera dari `XRCamera`, dengan kolom dan baris gambar JPEG berawal di kiri atas. Cara menurunkannya dari koordinat clip WebGL mengikuti model proyeksi yang dipakai di [Immersive Web Raw Camera Access Explainer](https://github.com/immersive-web/raw-camera-access/blob/main/explainer.md). Di sumbu optik, NDC adalah `(-P[8], -P[9])`. Konversi ke piksel JPEG memberi `cx = (1 - P[8]) * w / 2` dan `cy = (1 + P[9]) * h / 2`.

Spike membaca tekstur kamera Chromium (`getCameraImage`) langsung lewat framebuffer saat callback XR masih berjalan (pola MultiSet). Salinan PlayCanvas `XrView.textureColor` tidak dipakai: ukurannya tetap viewport CSS (360x810 di HP uji), sehingga frame 851x1920 hanya terisi pojok kiri atas. Tekstur diperkecil di GPU dengan `blitFramebuffer` ke sisi terpanjang 1024 px (ukuran yang dipakai server) sekaligus dibalik barisnya (tekstur ber-origin kiri bawah), lalu hanya gambar kecil itu yang dibaca. Frame yang pojoknya tidak opak ditolak. Gambar dikirim sebagai JPEG 0,8 dengan intrinsik yang ikut diskalakan. Butuh WebGL2.

## Mode dan penjaga

`?mode=auto` (bawaan) memakai `/localize-multi` (3 frame berjarak 300 ms) sampai fix pertama, lalu `/localize` tiap 3 detik, dan tiap 15 detik setelah anchor punya 3 fix sepakat (kembali 3 detik bila fix gagal, ditolak, atau ada penantang). `?mode=single` dan `?mode=multi` memaksa satu jalur. Frame hanya diambil saat HP berputar di bawah 30 derajat/s dan bergerak di bawah 0,8 m/s.

Setiap fix melewati saringan kualitas (minimal 100 inlier, tinggi kamera VPS 1,0 sampai 2,0 m di atas lantai dan dekat median fix yang diterima), lalu penjaga lompatan (port JumpGuard native dengan dukungan penantang maksimal 3 dan pergantian lewat 3 fix berturut-turut). Hasil multi dipakai hanya bila frame terkuat ikut sepakat. Pin dan rute tampil setelah 2 fix sepakat dan bergeser halus 0,4 detik. Koreksi di bawah 10 cm dan 1 derajat (diukur di posisi kamera) tidak menggeser konten, jadi gerak konten di antara koreksi hanya dari tracking HP (pola MultiSet). Setelah anchor didukung, `/localize` mengirim prior posisi radius 20 m. Tracking hilang (`emulatedPosition`) atau event reset ruang referensi mereset penjaga.

Rute ke target `Lift` dihitung dari grid walkable `/navgraph` dengan A* dan pelurusan yang sama dengan `server/walkable.py` (diuji dengan `tests/fixtures/walkable_cases.json`), lalu digambar sebagai 12 chevron biru ala `RouteView` native yang mengalir ke tujuan dan dihitung ulang tiap pengguna bergeser 1 m.

Log memuat entri `single`, `multi`, `tracking`, dan `sesi`, termasuk pose AR, kecepatan gerak, penyelarasan usulan, keputusan penjaga, hasil saringan, apa yang terjadi pada konten (`contentUpdate`), jeda koreksi berikutnya, lama readback (`readMs`), serta frame terlama dan jumlah frame di atas 50 ms sejak entri sebelumnya. Bila `SPIKE_DUMP_DIR` diisi, proxy menyimpan permintaan dan jawaban VPS ke folder itu (simpan di luar repo; foto bisa memuat orang).
