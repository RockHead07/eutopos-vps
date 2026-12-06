# Klien web AR Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pengunjung Android membuka satu halaman web dari QR dan mendapat navigasi AR eutopos (VPS, panah, pin, oklusi mesh) tanpa memasang aplikasi.

**Architecture:** Spike buang-pakai membuktikan dulu bahwa frame kamera WebXR cukup untuk VPS. Bila lolos, logika inti aplikasi native (`Eutopos.Core`, C#) di-port ke `web/lib/navcore/` (TypeScript murni, dites dengan berkas uji bersama), lalu rute publik `web/app/nav/` merender dengan PlayCanvas WebXR AR dan memakai server yang sudah ada (`/localize`, `/navgraph`, `/occluder.bin`). Akses publik dan pelindung server dikerjakan terakhir, sebelum deploy.

**Tech Stack:** Next.js 16 static export, PlayCanvas 2.23.3 (`XRTYPE_AR`, `cameraColor`), TypeScript, `node --test` (Node 26), FastAPI/pytest untuk pelindung server.

**Spec:** `docs/specs/2026-12-03-klien-web-ar-design.md`

Worktree: `D:/wt/web-ar` (cabang `feat/web-ar` dari `origin/main` `4b3ded0`). Server occluder (`feat/occluder-mesh`) harus sudah di main dan ter-deploy sebelum Task 4; spike memakai server lab apa adanya.

**Status rencana:** Task 1 (spike) selesai 5 Des, commit `22c6a87`, menunggu gerbang Task 2. Gaya rute bawaan diubah ke chevron (spec 5.2a, keputusan 5 Des). Task 1 dan 2 rinci. Task 3 sampai 8 ditulis setingkat antarmuka dan dirinci ulang setelah gerbang Task 2, karena hasil spike bisa mengubahnya.

## Global Constraints

- Hanya Android Chrome dengan ARCore; fitur sesi: `immersive-ar`, `camera-access`, `dom-overlay` wajib; `depth-sensing` opsional.
- Tanpa dependensi npm baru (`npm ci` dari lockfile boleh). Tanpa paket Python baru.
- Tidak ada rahasia di browser: token Cloudflare Access hanya di proxy sisi PC (spike) atau tidak sama sekali (produksi).
- Kontrak server tidak berubah: `/localize` form `image` (JPEG), `fx`, `fy`, `cx`, `cy`; `/navgraph`; `/occluder.bin`.
- Kerangka: G `(x, y, z)` ke WebXR `(x, z, -y)`; tanpa pembalikan urutan simpul.
- Lapisan penyedia tracking: hanya `web/lib/tracking/` yang boleh menyentuh API WebXR; kode lain memakai antarmuka `TrackingProvider`.
- Panah dan pita `floor_z + 0.03`, bias kedalaman sudut landai `clamp(0.15 / max(sin, 0.05), 0.20, 1.50)` m (spec 5.2b; spike Task 1 boleh tetap `0.20`), konten setinggi lantai hanya diuji terhadap mesh penghalang; pin x-ray alpha `0.45`; interval koreksi `5` s (sama dengan `CorrectionScheduler.IntervalS`), spike `3` s.
- Filter penyelarasan dan gerbang lompatan di-port dari C# eutopos-mobile setelah tiket native `2026-12-04-penyelarasan-stabil-tiket.md` lolos verifikasi dan uji lapangan (spec 5.2b); angka mengikuti C# saat itu.
- Berkas CRLF, komentar bahasa Indonesia, identifier Inggris, tanpa em dash. Tanpa commit, push, merge kecuali Bagus memerintahkan.

## Review Focus

0. Kode di luar `web/lib/tracking/` memanggil API WebXR langsung, sehingga penyedia iPhone nanti terpaksa menulis ulang klien. Dipaku oleh tes alur penuh dengan `FakeProvider` (Task 3b) dan pemeriksaan bahwa `navigator.xr` dan `XRWebGLBinding` hanya muncul di `web/lib/tracking/` (Task 5).
1. Frame kamera WebXR berorientasi lain dari layar (landscape vs portrait) sehingga intrinsik salah dan lokalisasi gagal diam-diam. Dipaku oleh tes `intrinsicsFromProjection` dengan matriks proyeksi portrait dan landscape (Task 3) dan oleh catatan orientasi di laporan spike (Task 1).
2. Sesi AR berakhir di tengah navigasi (pindah tab, layar mati): halaman kembali ke layar sambut tanpa exception, lokalisasi ulang saat masuk lagi. Dipaku oleh uji lapangan Task 8 langkah 2.
3. `/localize` dibanjiri dari internet setelah dibuka publik: permintaan di atas batas per IP ditolak 429. Dipaku oleh `test_localize_rate_limited_per_ip` (Task 7).
4. Perilaku navcore melenceng dari C# (rute, keputusan koreksi): berkas uji bersama yang sama harus lulus di kedua sisi. Dipaku oleh tes parity Task 3.
5. Foto pengunjung tersimpan: tidak ada jalur kode web atau server yang menulis gambar. Dipaku oleh `test_localize_does_not_store_images` (Task 7).
6. Jalur yang dihaluskan memotong pilar atau dinding demi terlihat mulus. Dipaku oleh `smoothedPathStaysWalkable` (Task 3c).
7. Pengguna berdiri diam di dekat belokan atau posisi VPS bergetar: jalur dihitung ulang terus dan chevron atau pita berkedip. Dipaku oleh `followerReplansOnLargeDeviation` (histeresis 1,0 s) dan uji lapangan Task 8.
8. Aset gaya kustom rusak, hilang, atau terlalu berat (GLB ratusan ribu segitiga): navigasi tetap jalan dengan gaya bawaan, bukan layar kosong atau FPS jatuh. Dipaku oleh `routeStyleNeverThrows`, `routeStyleBadChevronModelFallsBack` (Task 3d) dan kasus render "URL GLB tidak ada" (Task 4).
9. Lokalisasi salah dari sudut yang sama saling mengonfirmasi, atau lantai virtual naik turun tiap koreksi (temuan uji native 4 Des): rute meloncat dan tertelan lantai. Dipaku oleh `replayOf4DecPillarDoesNotApplyTheWrongPair` dan tes filter (Task 3), kasus render lantai dinaikkan (Task 4), dan sebaran tinggi `fused` di uji lapangan (Task 8).

---

### Task 1: Spike WebXR + VPS (buang-pakai)

**Files (tidak di-commit, kecuali laporan):**
- Create: `web/spike-webxr/index.html`, `web/spike-webxr/spike.js`, `web/spike-webxr/proxy.mjs`
- Create: `docs/spike-webxr-2026-12-03.md` (laporan, di-commit atas perintah Bagus)

- [ ] **Step 1: Proxy PC** `node web/spike-webxr/proxy.mjs` (`node:http`, port 8443): menyajikan `index.html`, `spike.js`, dan `playcanvas.mjs` dari `web/node_modules/playcanvas/build/` (`npm ci` di `web/` bila belum ada); meneruskan `POST /localize`, `GET /navgraph`, `GET /occluder.bin` ke `base_url` lab dengan header `CF-Access-Client-Id` dan `CF-Access-Client-Secret` yang dibaca dari berkas yang ditunjuk env `EUTOPOS_TOKEN_FILE` (format `{base_url, client_id, client_secret}`). Proxy tidak pernah mencetak isi berkas itu atau headernya.
- [ ] **Step 2: Halaman** dengan tombol "Mulai AR" yang memanggil `app.xr.start(camera, pc.XRTYPE_AR, pc.XRSPACE_LOCAL, { cameraColor: true, optionalFeatures: ['dom-overlay'], domOverlay: { root } })` (sesuaikan dengan API PlayCanvas 2.23.3). Overlay menampilkan: status sesi, ukuran gambar kamera (`XRCamera.width` x `height`) dan orientasinya, inlier terakhir, latensi, FPS rata-rata 1 s. Pengambilan frame, intrinsik, dan pose dibungkus satu fungsi `captureFrame()` yang menjadi bentuk awal `TrackingProvider`.
- [ ] **Step 3: Lokalisasi tiap 3 s:** baca tekstur warna kamera view monoskopik ke CPU, encode JPEG kualitas 0.9, hitung intrinsik dari matriks proyeksi view dan ukuran frame (`fx = P[0]*w/2`, `fy = P[5]*h/2`, `cx = (1-P[8])*w/2`, `cy = (1+P[9])*h/2`; catat bila orientasi frame berbeda dari layar), simpan pose viewer di frame yang sama, kirim ke `/localize`.
- [ ] **Step 4: Penyelarasan dan panah:** bila status ok dan inlier paling sedikit 50 (`VpsResponses.MinInliers`), hitung yaw dan translasi seperti `Aligner4Dof.Solve` (posisi dan arah depan kamera di dunia XR vs di G yang dipetakan ke XR; arah depan kamera COLMAP = sumbu +z kamera), lalu taruh satu panah datar di lantai (`floor_z + 0.03`) 1,5 m di depan dan satu pin di target bernama "Lift" dari `walkable.targets` `/navgraph`.
- [ ] **Step 5: Ukur di HP Bagus** (`adb reverse tcp:8443 tcp:8443`, buka `http://localhost:8443` di Chrome): di titik pilar dekat Lift dan Lift Dosen, 10 lokalisasi per titik dengan web dan 10 dengan aplikasi native (APK yang ada). Catat median inlier, latensi, FPS rata-rata, resolusi dan orientasi frame, dan apakah panah serta pin duduk di tempat yang benar (screenshot).
- [ ] **Step 6: Laporan** `docs/spike-webxr-2026-12-03.md`: angka mentah, perbandingan dengan kriteria spec 5.1, masalah yang ditemui, rekomendasi.

### Task 2: Gerbang go/no-go (Claude + Bagus)

- [ ] **Step 1:** Claude memeriksa laporan dan mengulang perhitungan dari angka mentah.
- [ ] **Step 2:** Keputusan Bagus. Lolos: rinci Task 3 sampai 8 dan buat tiket. Gagal di inlier: opsi di spec 5.1, keputusan ditulis di spec.

### Task 3: navcore, port logika inti (setelah gerbang)

**Files:** `web/lib/navcore/{frame,align,filter,scheduler,guard,route,poiLabel,responses,eocc,intrinsics}.ts` dan tes `*.test.ts` di folder yang sama; berkas uji bersama disalin byte demi byte dari eutopos-mobile `Assets/Eutopos/Tests/EditMode/` ke `web/lib/navcore/fixtures/`.

**Interfaces (Produces):**
- `gToXr(p: Vec3): Vec3`, `xrToG(p: Vec3): Vec3`
- `solveAlignment(camPosXr: Vec3, camFwdXr: Vec3, camPosG: Vec3, camFwdG: Vec3): { yawDeg: number; translation: Vec3 } | null`
- `class CorrectionScheduler`, `class JumpGuard` dengan perilaku dan nilai bawaan sama dengan C# (versi sudut pandang: `evaluate(t, current, proposed)`, `reset()`, `sameView`, `confirmed`).
- `class AlignmentFilter` (`add(obs)`, `clear()`, `current`) dan tipe `AlignmentObservation`, `FusedAlignment`, sama dengan C# `AlignmentFilter.cs`.
- Fixture `fixtures/field_replay_4dec.json`: sembilan koreksi `FieldReplayTests` native (nilai disalin persis), dipakai tes `replayOf4DecPillarDoesNotApplyTheWrongPair` dengan assert yang sama dengan C#.
- `planRoute(grid: WalkableGrid, from: Vec2, to: Vec2): Vec2[] | null` (lulus `walkable_cases.json`).
- `formatPoiLabel(name: string | null, distanceM: number): string`
- `placeChevrons(path: Vec2[], spacingM: number, phaseM: number, maxAheadM: number, fadeM: number, minAheadM = 0.5): { index: number; position: Vec2; direction: Vec2; alpha: number }[]` (port `ChevronPlacer`, lulus tes setara `ChevronPlacerTests` native; acuan JS di spike `web/spike-webxr/lib.mjs`; melempar `RangeError` bila `phaseM` di luar `[0, spacingM)`)
- `parseLocalize(json)`, `parseNavGraph(json)` (lulus file contoh kontrak), `parseEocc(data: ArrayBuffer)` (posisi ke kerangka XR).
- `intrinsicsFromProjection(p: Float32Array, width: number, height: number): { fx; fy; cx; cy }`

- [ ] Tes ditulis dulu dari tes C# yang setara (nama tes sama dalam camelCase), lihat gagal, port, lihat lulus. Perintah: `node --test lib/navcore/` dari `web/`.

### Task 3c: Jalur rute halus (navcore)

**Files:** `web/lib/navcore/path.ts`, `web/lib/navcore/path.test.ts`

**Interfaces:**
- Consumes: Task 3 (`planRoute`, `WalkableGrid`, `Vec2`).
- Produces:
  - `smoothPath(corners: Vec2[], grid: WalkableGrid, opts?: { mergeM?: number; stepM?: number; alpha?: number }): Vec2[]` (default `mergeM 0.75`, `stepM 0.2`, `alpha 0.5`; sampel di luar walkable diganti ruas lurus asli)
  - `projectOnPath(path: Vec2[], p: Vec2): { index: number; t: number; point: Vec2; distanceM: number; alongM: number }`
  - `trimPath(path: Vec2[], p: Vec2): Vec2[]` (mulai dari proyeksi pengguna)
  - `class RouteFollower` dengan `update(user: Vec2, nowS: number): { path: Vec2[]; replanned: boolean; arrived: boolean; remainingM: number; nextTurn: { side: "left" | "right"; inM: number } | null }`, konstanta `REPLAN_DEVIATION_M = 1.5`, `REPLAN_MIN_INTERVAL_S = 1.0`, `ARRIVE_M = 1.0`, `TURN_MIN_DEG = 30`, `TURN_HINT_M = 10`
  - `blendPose(from: AlignPose, to: AlignPose, t01: number): AlignPose` dan `CORRECTION_BLEND_S = 0.4`

- [ ] **Step 1: Tes gagal** (nama persis):

```text
smoothPathKeepsEndpoints: titik awal dan akhir sama dengan corners
smoothPathSpacing: jarak antar sampel 0.2 m (toleransi 0.05) kecuali ruas terakhir
smoothPathMergesCloseCorners: dua belokan 0.5 m berdekatan menjadi satu lengkung
smoothedPathStaysWalkable: grid dengan pilar 1 x 1 m di sudut belokan: tidak ada sampel di sel tidak walkable
projectOnPathMidSegment: titik di samping ruas -> proyeksi tegak lurus, distanceM benar
trimPathStartsAtUser: hasil trim dimulai di titik proyeksi
followerDoesNotReplanOnSmallDeviation: menyimpang 1.0 m -> replanned false
followerReplansOnLargeDeviation: menyimpang 2.0 m -> replanned true; panggilan berikutnya < 1.0 s -> false
followerArrives: jarak ke tujuan 0.9 m -> arrived true
followerAnnouncesTurn: belok kanan 90 derajat 8 m di depan -> nextTurn { side: "right", inM ~ 8 }; 12 m -> null
blendPoseMidway: yaw 0 ke 90 pada t 0.5 -> 45; posisi rata-rata
```

- [ ] **Step 2:** `node --test lib/navcore/path.test.ts`. Expected: gagal (modul belum ada).
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `node --test lib/navcore/`. Expected: lulus semua.

### Task 3d: Gaya rute yang bisa dikustom (logika murni)

Spec 5.2a butir "Gaya rute yang bisa dikustom". Tanpa PlayCanvas dan tanpa memuat berkas: hanya validasi isi JSON dan pemilihan nama gaya, supaya teruji di Node. Penempatan chevron memakai `placeChevrons` (Task 3).

**Files:** `web/lib/routeStyle.ts`, `web/lib/routeStyle.test.ts`, `web/public/route-style/default/route-style.json` (bawaan, mode chevron, tanpa model 3D) dan `web/public/route-style/ribbon/route-style.json` + `pattern.png` (contoh gaya pita untuk developer)

**Interfaces:**
- Consumes: Task 3 (`placeChevrons`), Task 3c (`Vec2`, jalur hasil `RouteFollower.path`).
- Produces:
  - `type ChevronStyle = { color: string; opacity: number; spacingM: number; lengthM: number; widthM: number; maxAheadM: number; fadeM: number; flowSpeedMps: number; model: { glb: string; scale: number } | null }`
  - `type RibbonStyle = { pattern: string; color: string; widthM: number; flowSpeedMps: number; opacity: number }`
  - `type RouteStyle = { mode: "chevron" | "ribbon"; chevron: ChevronStyle; ribbon: RibbonStyle; destinationMarker: { glb: string; scale: number } | null }`
  - `DEFAULT_ROUTE_STYLE: RouteStyle` (`mode "chevron"`; chevron sama dengan `RouteView` native: `color "#2E70DE"`, `opacity 0.9`, `spacingM 0.9`, `lengthM 0.5`, `widthM 0.55`, `maxAheadM 8`, `fadeM 2`, `flowSpeedMps 0.6`, `model null`; ribbon: `pattern "pattern.png"`, `widthM 0.3`, `flowSpeedMps 0.5`, `opacity 1`; `destinationMarker null`)
  - `parseRouteStyle(raw: unknown): { style: RouteStyle; warnings: string[] }`: tidak pernah melempar; `mode` selain `"chevron"`/`"ribbon"` jadi `"chevron"`; nilai di luar batas dijepit (chevron: `opacity` 0.2 sampai 1, `spacingM` 0.5 sampai 3, `lengthM` dan `widthM` 0.2 sampai 1.5, `maxAheadM` 4 sampai 30, `fadeM` 0 sampai `maxAheadM`, `flowSpeedMps` 0 sampai 2; ribbon: `widthM` 0.15 sampai 0.6, `flowSpeedMps` 0 sampai 2, `opacity` 0.2 sampai 1); bagian rusak diganti bagian bawaan, satu peringatan per penggantian
  - `resolveStyleName(buildName: string | undefined, query: string | null): string`: `?routeStyle=` menang bila cocok `^[a-z0-9-]{1,40}$`, lalu `NEXT_PUBLIC_ROUTE_STYLE`, lalu `"default"`; URL gaya selalu `/route-style/<nama>/route-style.json`
  - `MAX_MODEL_TRIANGLES = 2000`

- [ ] **Step 1: Tes gagal** (nama persis):

```text
routeStyleDefaultsToChevron: parseRouteStyle({}) -> style sama dengan DEFAULT_ROUTE_STYLE (mode "chevron"), warnings kosong
routeStyleNeverThrows: parseRouteStyle(null), "teks", 42 -> gaya bawaan, warnings tidak kosong
routeStyleUnknownModeFallsBackToChevron: mode "laser" -> mode "chevron" + satu peringatan
routeStyleKeepsRibbonMode: mode "ribbon" dengan ribbon sah -> mode "ribbon", nilai ribbon dipakai, warnings kosong
routeStyleClampsChevron: spacingM 0.1 -> 0.5, maxAheadM 100 -> 30, fadeM 50 (maxAheadM 8) -> 8, flowSpeedMps 9 -> 2, masing-masing satu peringatan
routeStyleClampsRibbon: widthM 5 -> 0.6, flowSpeedMps -1 -> 0, opacity 0 -> 0.2, masing-masing satu peringatan
routeStyleBadChevronModelFallsBack: chevron.model { glb: 3 } -> model null (bentuk V bawaan) + peringatan
routeStyleValidatesUnusedSection: mode "chevron" dengan ribbon.widthM 5 -> ribbon.widthM 0.6 + peringatan (pindah gaya cukup ganti mode)
resolveStyleNamePrefersSafeQuery: ("default", "uji-1") -> "uji-1"; ("default", "../x") -> "default"; (undefined, null) -> "default"
```

- [ ] **Step 2:** `node --test lib/routeStyle.test.ts`. Expected: gagal (modul belum ada).
- [ ] **Step 3:** Implementasi + berkas gaya `web/public/route-style/default/` dan `web/public/route-style/ribbon/`.
- [ ] **Step 4:** `node --test lib/`. Expected: lulus semua.

### Task 3b: Lapisan penyedia tracking

**Files:** `web/lib/tracking/provider.ts` (antarmuka), `web/lib/tracking/webxr.ts` (`WebXrProvider`), `web/lib/tracking/fake.ts` (penyedia palsu untuk tes).

**Interfaces (Produces):**
- `interface TrackingProvider { start(root: HTMLElement): Promise<void>; end(): Promise<void>; readonly capabilities: { depth: boolean; domOverlay: boolean }; cameraPose(): Pose | null; captureFrame(): Promise<CapturedFrame | null>; projection(): Float32Array | null; onEnded(cb: () => void): void }`
- `type CapturedFrame = { jpeg: Blob; width: number; height: number; intrinsics: { fx: number; fy: number; cx: number; cy: number }; poseXr: Pose }`
- Tes dengan `FakeProvider`: alur lokalisasi dan penyelarasan navcore jalan tanpa WebXR, dan sesi berakhir kembali ke keadaan awal.

### Task 4: Render AR (PlayCanvas)

Entitas akar terselaraskan, transformnya diinterpolasi `blendPose` selama `CORRECTION_BLEND_S` setiap koreksi diterima (Task 3c); mesh penghalang depth-only dari `parseEocc`; **rute** dari `RouteFollower.path` sesuai `style.mode`: **chevron** (bawaan) dari `placeChevrons` dengan `phase = (t * flowSpeedMps) % spacingM`, kolam entitas yang dipakai ulang per `index`, posisi dan yaw dihaluskan per frame (faktor ikut 10/s), alfa per chevron, satu draw call lewat instancing, bentuk V dibangun kode atau `chevron.model` bila ada; atau **pita** (lebar `widthM`, UV sepanjang busur, shader pola mengalir dengan kecepatan tetap m/s, mesh dibangun ulang hanya saat jalur berubah, memudar 0,5 m terdekat ke kaki). Keduanya di `floor_z + 0.03` dengan bias kedalaman sudut landai seperti shader native `Eutopos/RouteArrow` dan hanya diuji terhadap mesh penghalang; penanda tujuan di POI; pin dengan salinan x-ray dan label selalu terbaca. **Gaya rute** (Task 3d): nama gaya dari `resolveStyleName`, berkas dimuat sekali per sesi; bila `chevron.model` ada, GLB dimuat sekali, jumlah segitiga dicek terhadap `MAX_MODEL_TRIANGLES`, lalu digambar instancing di posisi `placeChevrons` (aturan kedalaman sama); `destinationMarker` menggantikan penanda tujuan bawaan. Gagal muat, berkas tidak ada, atau melebihi batas segitiga: kembali ke gaya bawaan, alasan masuk log evaluasi (Task 6), navigasi tetap jalan. Uji: halaman uji render offline (tanpa XR) dengan kamera tetap dan hitung piksel, tujuh kasus sama dengan uji render native (panah di balik penghalang, di depan, lantai berisik, kotak orang, pin x-ray, lantai dinaikkan 0,08 +-0,05 m dengan chevron sampai 8 m, pilar jauh 6 m), ditambah tiga kasus gaya: gaya bawaan menggambar chevron di posisi `placeChevrons`, gaya contoh `ribbon` menggambar pita di jalur yang sama, dan URL GLB `chevron.model` yang tidak ada menghasilkan gambar sama dengan gaya bawaan.

### Task 5: Halaman `web/app/nav/`

Layar sambut (izin kamera, pemberitahuan privasi), pilih tujuan, sesi AR dengan HUD DOM overlay (termasuk petunjuk belok dan jarak tersisa dari `RouteFollower`), siklus sesi (berakhir kembali ke sambut), status mirip HUD native. Uji: `npm run build` sukses, rute ada di `web/out/nav/`.

### Task 6: Log evaluasi dan ground truth

Log sesi di memori yang bisa diunduh (JSONL, skema event sama dengan `SessionLog` native: `pose` dengan `fps`, `correction` dengan `cam_u`, `yaw_u`, `yaw_b`, `fused`, `occlusion`); alat ground truth "Saya berdiri di titik ini". Uji: tes skema event di `navcore`.

### Task 7: Akses publik dan pelindung server

Rate limit `/localize` per IP (nilai diputuskan bersama Bagus), batas ukuran foto, same-origin saja. Tes: `test_localize_rate_limited_per_ip`, `test_localize_rejects_oversized_image`, `test_localize_does_not_store_images`. Aturan bypass Cloudflare Access atau nginx untuk `/nav/`, `/navgraph`, `/localize`, `/occluder.bin` diputuskan dengan Bagus dan Pak Dhoto; deploy hanya atas izin.

### Task 8: Uji lapangan

- [ ] **Step 1:** Matriks perangkat: Spark 30 Pro dan paling sedikit dua HP Android lain; per HP: sesi jalan, inlier, FPS.
- [ ] **Step 2:** Protokol tiga titik (pilar dekat Lift, Lift Dosen, lantai terbuka) seperti oklusi native; tambahan: pindah tab di tengah navigasi lalu kembali.
- [ ] **Step 3:** Ukuran yang sama dengan uji native penyelarasan stabil: sebaran tinggi `fused.t[1]` antarkoreksi kurang dari 3 cm, tidak ada `confirmed` lompatan lebih dari 3 m saat kamera bergeser kurang dari 1 m dan berputar kurang dari 30 derajat, chevron jauh utuh di screenshot, uji putar 360 derajat pin bergeser kurang dari 0,5 m.
- [ ] **Step 4:** Hasil ke spec bagian 6 dan bahan bab evaluasi PA.
