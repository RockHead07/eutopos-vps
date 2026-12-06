# Klien navigasi pengunjung berbasis web (WebXR AR) (desain)

Status: arah disetujui Bagus 3 Des 2026 (pendekatan B, Android dulu, spike sebagai gerbang). Rincian setelah spike
ditulis ulang bila hasil spike mengubahnya.

## 1. Maksud

Kunjungan ke RSI 3 Des: pengunjung rumah sakit kebanyakan datang sekali; meminta mereka memasang aplikasi adalah
hambatan besar. Klien navigasi pengunjung dipindah dari aplikasi Unity native ke **halaman web** yang dibuka dari QR.
Targetnya produk akhir PA yang diuji di semhas dan sidang.

## 2. Tujuan, bukan tujuan, anti tujuan

- Tujuan: pengunjung dengan HP Android (Chrome, ARCore) memindai QR, membuka halaman, mengizinkan kamera, lalu
  mendapat panah AR menuju POI dengan VPS eutopos, oklusi mesh penghalang, dan pin tujuan; tanpa memasang aplikasi.
- Bukan tujuan (sekarang): iPhone (Safari tidak mendukung `immersive-ar` maupun akses kamera WebXR); mode foto + peta 2D
  untuk HP tanpa AR; AR native iPhone (future works); multi-area per QR (server melayani satu area aktif).
- Anti tujuan:
  - Rahasia (token, kredensial) sampai ke browser.
  - `/localize` (GPU) bisa dibanjiri dari internet tanpa batas.
  - Perilaku web melenceng diam-diam dari aplikasi native (logika rute, penyelarasan, panah).
  - Foto pengunjung tersimpan di server.
  - Tidak ada data evaluasi untuk semhas (latensi, inlier, koreksi, FPS).

## 3. Batasan

- Hanya Android Chrome dengan ARCore. Fitur WebXR yang dibutuhkan: `immersive-ar`, `camera-access` (Chrome 107+),
  `dom-overlay`; `depth-sensing` opsional.
- Web di repo eutopos-vps (`web/`, Next.js 16 static export disajikan FastAPI, PlayCanvas 2.23.3). PlayCanvas mendukung
  `XRTYPE_AR`, `cameraColor`, depth sensing, dan anchors.
- Server dipakai ulang tanpa perubahan kontrak: `/localize` (form `image`, `fx`, `fy`, `cx`, `cy`), `/navgraph` (dengan
  `floor_z`, `occluder`), `/occluder.bin`. Server tidak menyimpan foto (`localize_log` hanya waktu dan inlier).
- App capture tetap Unity. Aplikasi Unity pengunjung dibekukan sebagai cadangan.
- Akses sekarang: domain di belakang Cloudflare Access; aplikasi native memakai service token. Rencana Pak Dhoto:
  nginx menggantikan Cloudflare.

## 4. Pendekatan

| Pendekatan | Keputusan |
|---|---|
| A. Aplikasi Unity native (sekarang) | Dibekukan; AR iPhone native jadi future works |
| B. WebXR AR di Android Chrome | **Dipilih** |
| C. Web foto + peta 2D (semua HP) | Ditunda, beban pengembangan tambahan |
| D. App Clip iPhone | Ditolak |
| E. Unity WebGL + WebXR | Ditolak (unduhan besar, lambat dibuka) |

Dasar: MultiSet juga membuat SDK WebXR untuk jalur "tanpa install", dan SDK itu sama-sama hanya Android.

Riset ulang 3 Des (alternatif selain WebXR): Google Play Instant dimatikan Google Desember 2025; 8th Wall tutup Februari
2026 dan SLAM-nya tidak ikut dibuka (hanya binary beku dengan lisensi yang belum jelas); WebAR komersial (Zappar,
Blippar) berbayar, tanpa VPS, tracking di bawah ARCore; VPS + giroskop tanpa SLAM universal tetapi posisi tertinggal saat
berjalan. Kesimpulan: untuk Android tidak ada jalur web yang lebih baik dari WebXR. Jalur iPhone paling menjanjikan untuk
future works: App Clip yang menjalankan kode WebXR di atas ARKit (Needle, Variant Launch), dengan syarat akses frame
kamera untuk VPS tersedia.

## 5. Desain

### 5.1 Spike (gerbang go/no-go, buang-pakai)

Halaman uji di dev server Next.js PC, dibuka di Spark 30 Pro lewat `adb reverse` (localhost dianggap aman oleh Chrome).
Dev server meneruskan `/localize`, `/navgraph`, `/occluder.bin` ke server lab dengan menambahkan service token di sisi PC,
jadi token tidak pernah sampai ke browser. Halaman: tombol mulai, sesi AR (`immersive-ar` + `camera-access` +
`dom-overlay`), tiap 3 detik ambil frame kamera, hitung intrinsik dari matriks proyeksi dan ukuran frame, kirim ke
`/localize`, tampilkan inlier; satu panah dan pin di POI Lift setelah lokalisasi diterima.

Spike juga mencatat ukuran gambar kamera WebXR (`XRCamera.width` dan `height`) dan orientasinya, karena dokumentasi tidak
menyebut angkanya dan angka itu paling menentukan jumlah inlier. Kode spike sudah memisahkan pengambilan frame dan pose
di balik fungsi kecil yang nanti menjadi bentuk awal `TrackingProvider`.

Kriteria lolos (diukur di titik pilar dekat Lift dan Lift Dosen, dibandingkan aplikasi native di titik yang sama):
1. Sesi AR dan akses kamera jalan; DOM overlay tampil.
2. Median inlier web paling sedikit 70% median inlier native.
3. Panah dan pin duduk di tempat yang benar secara visual (selisih kurang dari sekitar 0,3 m).
4. FPS rata-rata paling sedikit 30 dengan pengambilan frame tiap 3 detik.

Gagal di kriteria 2: berhenti dan bawa ke Bagus sebelum desain diteruskan (opsi: resolusi kamera, server menerima
frame berbeda, atau kembali ke native).

### 5.2 Klien web (setelah spike lolos)

- **Lapisan penyedia tracking.** Semua logika (navcore, VPS, rute, oklusi, render) hanya bergantung pada satu antarmuka
  `TrackingProvider`, bukan langsung pada WebXR: mulai dan akhiri sesi, pose kamera per frame di dunia lokal, frame kamera
  beserta intrinsik dan pose pada saat pengambilan, matriks proyeksi, kemampuan (kedalaman, DOM overlay), dan peristiwa
  sesi berakhir. Implementasi sekarang hanya `WebXrProvider`. iPhone nanti cukup menambah penyedia baru (App Clip +
  ARKit, atau WebAR komersial) tanpa menulis ulang klien.

- Rute publik `web/app/nav/` (tanpa login), satu halaman: layar sambut (izin kamera, pemberitahuan privasi), pilih
  tujuan, sesi AR dengan HUD di DOM overlay (status, jarak, tujuan, minimap, tombol lokalisasi), keluar.
- Logika inti di-port dari `Eutopos.Core` (C#) ke TypeScript `web/lib/navcore/`, dites dengan berkas uji bersama yang
  sama: penyelaras 4DoF (`Aligner4Dof`), filter penyelarasan (`AlignmentFilter`, 5.2b), penjadwal koreksi
  (`CorrectionScheduler`), penjaga lompatan (`JumpGuard` versi sudut pandang, 5.2b),
  perencana rute (`WalkableGrid`, `walkable_cases.json`), label POI (`PoiLabel`),
  pengurai respons (`VpsResponses`, file contoh kontrak), pengurai `EOCC`, dan penempatan chevron (`ChevronPlacer`,
  lulus `ChevronPlacerTests` native; sudah terbukti di spike 5 Des) sebagai gaya rute bawaan (5.2a).
- Kerangka: G `(x, y, z naik)` ke WebXR `(x, z, -y)` (rotasi murni, tanpa pencerminan, jadi urutan simpul tidak dibalik;
  berbeda dari Unity). Ditetapkan dan dites satu kali di `navcore`.
- Render (PlayCanvas): konten di bawah satu entitas akar yang diselaraskan VPS. Mesh penghalang depth-only (tanpa lantai)
  dirender sebelum panah. Rute (chevron bawaan atau pita, 5.2a) di `floor_z + 0,03` dengan bias kedalaman sudut landai
(5.2b). Pin dengan
  salinan x-ray. Oklusi
  kedalaman WebXR opsional di fase akhir (perlu shader yang membaca tekstur kedalaman, karena latar kamera digabung
  browser); bila ditambah, konten setinggi lantai tetap hanya diuji terhadap mesh penghalang (5.2b).
- Siklus sesi: mulai hanya dari ketukan; sesi berakhir (pindah tab, layar mati, telepon) kembali ke layar sambut dan
  lokalisasi ulang saat masuk lagi.
- Log sesi di browser untuk evaluasi (latensi, inlier, koreksi diterima atau ditolak dan alasannya, FPS), bisa diunduh
  sebagai berkas; alat ground truth sama dengan native.

### 5.2a Panah rute (disetujui Bagus 4 Des; gaya bawaan diubah ke chevron 5 Des)

Keputusan 5 Des: gaya bawaan adalah **chevron** ala `RouteView` native, yaitu deretan panah berbentuk V di lantai yang
mengalir ke tujuan. Bagus menguji chevron di spike (commit `22c6a87`) dan menilainya sudah mirip aplikasi native. Pita
tetap tersedia sebagai gaya pilihan. Developer memilih gaya dan menyetel tampilannya lewat berkas gaya tanpa mengubah
kode (butir "Gaya rute yang bisa dikustom"). Kedua gaya memakai jalur yang sama (rute penuh, mengikuti langkah, belokan
halus); hanya cara menggambarnya yang berbeda.

Masalah panah native (catatan 2 Des): berhenti 8 m di depan dan tidak sampai POI, rute dihitung ulang tiap bergerak 1 m
sehingga meloncat, belokan patah, koreksi VPS membuat semua panah melompat. Teknik diambil dari MultiSet (`ShowPath`:
hitung ulang berkala) dan Immersal (jalur dihaluskan Catmull-Rom, disampel ulang, pita bertekstur mengalir); hanya
tekniknya, bukan kodenya (sampel Immersal melarang salin komersial).

- **Rute penuh sampai tujuan.** Jalur dihitung dari pengguna sampai POI dan penanda tujuan selalu ada di POI. Pita
  menggambar seluruh jalur; chevron menggambar sampai `maxAheadM` di depan (bawaan 8 m seperti native, bisa dinaikkan
  sampai 30 m). Hanya 0,5 m terdekat ke kaki yang kosong atau memudar. Tiba bila jarak ke tujuan kurang dari 1,0 m (sama
  dengan native).
- **Mengikuti langkah.** Tiap frame posisi pengguna (di G) diproyeksikan ke jalur; bagian di belakang proyeksi dipotong.
  A* dijalankan ulang hanya bila jarak pengguna ke jalur lebih dari 1,5 m, tujuan berganti, atau grid berganti
  (histeresis: tidak dihitung ulang lagi sebelum 1,0 s berlalu).
- **Belokan halus.** Titik belok hasil A* yang lebih dekat dari 0,75 m digabung; jalur dihaluskan dengan Catmull-Rom
  sentripetal (alpha 0,5) lalu disampel ulang tiap 0,2 m. Setiap sampel harus berada di sel walkable; bila tidak, ruas
  itu memakai garis lurus asli (tidak pernah memotong pilar atau dinding demi mulus).
- **Gaya chevron (bawaan).** Port `ChevronPlacer` dan `RouteView` native: chevron ke-k berada di `k * spacingM - phase`
  dari tujuan menurut panjang busur, jadi diam di dunia saat pengguna berjalan dan mengalir ke tujuan saat `phase` naik
  (`flowSpeedMps`, kecepatan tetap dalam meter per detik). Hanya chevron dalam `[0,5 m, maxAheadM]` dari pengguna yang
  tampil; alfa memudar di `fadeM` terakhir sebelum `maxAheadM`. Posisi dan arah tiap chevron dihaluskan per frame
  (faktor ikut 10 per detik, sama dengan native) supaya tidak meloncat saat jalur dihitung ulang. Nilai bawaan sama
  dengan native: jarak 0,9 m, panjang 0,5 m, lebar 0,55 m, lengan 0,18 m, `maxAheadM` 8, `fadeM` 2, alir 0,6 m/s, biru
  `#2E70DE` dengan opasitas 0,9. Bentuk V dibangun kode (tanpa aset); model GLB opsional menggantikannya. Satu draw call
  lewat instancing, `floor_z + 0,03`, bias kedalaman sudut landai (5.2b).
- **Gaya pita (pilihan).** Satu mesh pita selebar 0,3 m di `floor_z + 0,03`, koordinat UV sepanjang panjang busur,
  shader PlayCanvas dengan pola yang bergerak ke arah tujuan (kecepatan tetap dalam meter per detik, bukan per frame),
  bias kedalaman sudut landai (5.2b). Satu draw call; mesh diperbarui hanya saat jalur berubah, animasi lewat uniform.
- **Koreksi VPS halus.** Koreksi yang diterima masuk filter penyelarasan (5.2b), lalu transform akar diinterpolasi dari
  pose lama ke pose hasil filter dalam 0,4 s (yaw dan posisi), sehingga rute dan pin bergeser halus. Lompatan di atas
  ambang `JumpGuard` mengikuti aturan native terbaru (kandidat, konfirmasi dari sudut lain).
- **Petunjuk belok.** HUD menampilkan belokan berikutnya (kiri/kanan) bila sudut belokan lebih dari 30 derajat dan
  jaraknya 10 m atau kurang, plus jarak ke tujuan.
- **Gaya rute yang bisa dikustom (disetujui Bagus 4 Des, diperluas 5 Des).** Developer bisa memilih chevron atau pita
  dan menyetel tampilannya tanpa mengubah kode. Geometri jalur tetap dibangun kode (rute berubah tiap hitung ulang);
  yang dikustom adalah tampilannya, lewat satu berkas `route-style.json` plus aset di sebelahnya, dalam satu folder gaya
  `web/public/route-style/<nama>/`. Riset sampel resmi 4 Des: Immersal memakai mesh pita prosedural + material
  bertekstur alpha mengalir, prefab model panah 3D-nya ada tetapi tidak diaktifkan; MultiSet memakai LineRenderer lurus
  antar belokan tanpa panah; native eutopos memakai chevron. Isi berkas:
  - `mode`: `"chevron"` (bawaan) atau `"ribbon"`. Nilai lain kembali ke `"chevron"`.
  - `chevron`: `color`, `opacity` (0,2 sampai 1), `spacingM` (0,5 sampai 3), `lengthM` dan `widthM` (masing-masing 0,2
    sampai 1,5), `maxAheadM` (4 sampai 30), `fadeM` (0 sampai `maxAheadM`), `flowSpeedMps` (0 sampai 2), dan `model`
    opsional (`null` = bentuk V bawaan; `{ glb, scale }` = model GLB menghadap +Z, batas 2.000 segitiga).
  - `ribbon`: `pattern` (PNG, diulang sepanjang busur), `color`, `widthM` (bawaan 0,3, dibatasi 0,15 sampai 0,6),
    `flowSpeedMps` (bawaan 0,5, dibatasi 0 sampai 2), `opacity` (0,2 sampai 1).
  - `destinationMarker` (opsional, `null` = pin bawaan): `glb`, `scale`.
  - Bagian gaya yang tidak dipakai `mode` boleh ada dan tetap divalidasi, supaya developer bisa berpindah gaya cukup
    dengan mengganti `mode`.
  - Gaya yang dipakai dipilih saat build (`NEXT_PUBLIC_ROUTE_STYLE`, bawaan `default`). Untuk membandingkan gaya saat
    pengembangan, `?routeStyle=<nama>` boleh menimpanya; nama hanya huruf kecil, angka, dan tanda hubung, dan hanya
    memuat dari `/route-style/`, tidak pernah dari URL lain.
  - Semua model kustom memakai aturan kedalaman yang sama dengan pita (5.2b) agar tidak hilang tertutup lantai.
  - Aset rusak, tidak ditemukan, atau melebihi batas segitiga tidak pernah menghentikan navigasi: diganti gaya bawaan,
    alasan ditulis ke log evaluasi.
  - Gaya bawaan disimpan di klien (`web/public/route-style/default/`). Aset kustom dari Bagus menggantikan bawaan bila
    diserahkan; Claude tidak membuat model sendiri. Gaya per organisasi dari server adalah pekerjaan lanjutan, bukan
    lingkup sekarang.

### 5.2b Penyelarasan stabil dan kedalaman lantai (pelajaran uji 4 Des)

Uji lapangan native 4 Des (eutopos-mobile `docs/specs/2026-12-04-penyelarasan-stabil-design.md`) menemukan tiga masalah
yang bukan khas Unity dan akan terulang di web bila logika native di-port apa adanya: penyelarasan dari satu foto membuat
lantai virtual naik turun 15 sampai 26 cm antarkoreksi; dua lokalisasi salah dari sudut yang sama saling mengonfirmasi
(meleset 4 m di pilar dekat Lift); bias kedalaman tetap 0,20 m menelan panah yang jauh. Web mengikuti perbaikan native:

- **Filter penyelarasan.** Port `AlignmentFilter`: jendela 5 pengamatan, umur 60 s, median melingkar yaw (pencilan lebih
  dari 5 derajat dibuang), median geser horizontal (pencilan lebih dari 1,0 m dibuang), median tinggi. Dikosongkan saat
  tracking hilang dan saat lompatan dikonfirmasi. Akar konten diinterpolasi ke hasil filter, bukan ke koreksi mentah.
- **Gerbang lompatan.** Port `JumpGuard` versi baru: lompatan lebih dari 3 m selalu menjadi kandidat; konfirmasi butuh
  koreksi yang setuju (kurang dari 1 m) dari sudut pandang lain (kamera bergeser paling sedikit 1,0 m atau yaw berbeda
  paling sedikit 30 derajat); kandidat kedaluwarsa 30 s.
- **Kedalaman lantai.** Chevron, pita, model kustom, dan penanda tujuan memakai bias yang mengikuti sudut landai,
  `clamp(0,15 / max(sin, 0,05), 0,20, 1,50)` m sepanjang garis pandang, sama dengan shader native. Konten setinggi lantai
  hanya diuji terhadap mesh penghalang; kedalaman HP (bila oklusi kedalaman WebXR ditambah nanti) hanya dipakai untuk
  konten tegak seperti pin. Keputusan Claude: kedalaman WebXR lebih kasar dan tidak bisa disetel seperti ARCore native, dan
  aplikasi pembanding (MultiSet, Immersal) juga hanya memakai mesh peta untuk rute. Bila Bagus ingin orang yang lewat
  menutup rute, keputusan ini dibuka ulang.
- **Sumber kebenaran.** Nilai dan perilaku mengikuti kode C# setelah tiket native
  `2026-12-04-penyelarasan-stabil-tiket.md` lolos verifikasi Claude dan uji lapangan. Bila uji lapangan native mengubah
  angka, web ikut. Port dilakukan dari kode C# yang sudah terverifikasi, bukan dari dokumen ini.
- **Log dan putar ulang.** Event `correction` membawa `cam_u`, `yaw_u`, `yaw_b`, dan `fused` dengan nama yang sama dengan
  native. Sembilan koreksi putar ulang 4 Des (`FieldReplayTests` native) menjadi berkas uji bersama dan harus lulus di
  `navcore`.

### 5.3 Akses publik (setelah spike lolos)

- `/nav/`, `/navgraph`, `/localize`, `/occluder.bin` dapat diakses publik tanpa identitas; rute lain tetap di belakang
  login dashboard. Bentuknya (aturan bypass per jalur di Cloudflare Access, atau aturan di nginx) diputuskan bersama
  Bagus dan Pak Dhoto sebelum deploy.
- Pelindung di server: rate limit `/localize` per IP, batas ukuran foto, hanya same-origin (tanpa CORS terbuka).

### 5.4 Uji

- `navcore`: `node --test` dengan berkas uji bersama (parity dengan C#).
- Halaman: uji di Spark 30 Pro dan paling sedikit dua HP Android lain (matriks perangkat), protokol lapangan tiga
  titik seperti oklusi.

## 6. Keterbatasan (untuk naskah PA)

Hanya Android Chrome dengan ARCore; iPhone belum (future works: penyedia tracking App Clip + ARKit yang menjalankan kode
WebXR yang sama, AR native iOS, atau mode foto + peta 2D). Satu area aktif
per server. Kualitas lokalisasi bergantung resolusi frame kamera WebXR (diukur di spike).

## 7. Diserahkan ke pelaksana

Struktur komponen halaman, gaya visual HUD (mengikuti desain UI yang disetujui Bagus kemudian), nama berkas di luar
yang disebut rencana.
