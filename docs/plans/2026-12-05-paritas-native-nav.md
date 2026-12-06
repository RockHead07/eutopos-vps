# Paritas Native untuk /nav/ WebXR Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menutup sisa selisih halaman `/nav/` web terhadap aplikasi native `eutopos-mobile` cabang `feat/oklusi-kedalaman`: oklusi kedalaman kamera, bias kedalaman panah, panel debug, dan tinggi pin hasil uji lapangan.

**Architecture:** Logika murni (status oklusi, faktor bias kedalaman, tinggi pin) di `web/lib/navcore/` dengan tes `node --test`. Perekatan PlayCanvas di `web/lib/navar/`: satu pass layar penuh di layer "Penghalang" (sudah ada, sebelum layer dunia) yang menulis kedalaman nyata WebXR ke buffer kedalaman, sehingga pin, chevron, dan salinan x-ray yang sudah ada otomatis tertutup tanpa mengubah materialnya. Ini setara `AROcclusionManager` native, yang juga menulis kedalaman lingkungan sebelum objek digambar.

**Tech Stack:** Next.js 16 (ekspor statis), PlayCanvas 2.23.3 (`xr.start(..., { depthSensing })`, `XrView.textureDepth`, `depthUvMatrix`, `depthValueToMeters`, `ShaderMaterial`), WebXR Depth Sensing + Camera Access di Chrome Android.

**Spec:** tidak ada dokumen spec terpisah. Acuan perilaku adalah kode native (cabang `feat/oklusi-kedalaman` commit `ab3d532`, dan `a379b68` di `feat/markerless-fase2b` untuk tinggi pin), dengan rincian yang dikutip di tiap task. Paritas dan urutan disetujui Bagus 5 Des 2026.

## Global Constraints

- Berkas CRLF, komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash.
- Tanpa dependensi baru. Mode ponytail: pakai yang sudah ada, diff terpendek, penyederhanaan sengaja diberi komentar `ponytail:`.
- Tidak commit, push, atau PR tanpa perintah eksplisit Bagus. Langkah "Commit" di bawah berarti: berhenti di titik ini dan biarkan pekerjaan siap di-commit.
- Oklusi kedalaman opsional: bila browser tidak mendukung atau menolak, AR tetap jalan seperti sekarang dan status tampil "tidak didukung".
- Nilai native yang dikunci: bias kedalaman panah 0,20 m; kedalaman minimum = near kamera + 0,01 m (near 0,05 m); tinggi ujung pin 0,75 m, tinggi badan pin 0,5 m; status oklusi "memeriksa", "aktif", "tidak didukung", "dimatikan".

## Review Focus

1. Camera access dan depth sensing diminta bersamaan: bila Chrome di TECNO hanya memberi salah satu, lokalisasi VPS (camera access) tidak boleh hilang. Dicek lewat entri log `kedalaman` dan uji HP Task 5.
2. Piksel kedalaman bernilai 0 (tidak ada data) tidak boleh menutupi apa pun. Shader membuang fragmen dengan kedalaman <= 0.
3. Format kedalaman R16U (tekstur bilangan bulat) tidak bisa dibaca `sampler2D`: status menjadi "tidak didukung", bukan layar rusak. Ditegaskan di tes `occlusionStatus` (Task 2).
4. Chevron sangat dekat kamera (jarak < bias): faktor bias tidak boleh negatif atau nol. Ditegaskan di tes `depthBiasScale` (Task 2).
5. Ground truth tanpa pose atau tanpa titik terpilih: tombol hanya mencatat "belum ada posisi", tanpa melempar galat (Task 4).

---

### Task 1: Tinggi pin sesuai uji lapangan 26 Nov

**Files:**
- Modify: `web/lib/navcore/poi.ts` (konstanta `POI_PIN` dan komentar di atasnya)
- Test: `web/lib/navcore/poi.test.ts`

**Interfaces:**
- Produces: `POI_PIN.tipHeightM === 0.75`, `POI_PIN.pointerHeightM === 0.5` (dipakai `poiPin.ts` dan `session.ts` tanpa perubahan lain).

- [ ] **Step 1: Tes gagal** `pinHeightsFollowTheField26NovFix`: `assert.equal(POI_PIN.tipHeightM, 0.75); assert.equal(POI_PIN.pointerHeightM, 0.5);`
- [ ] **Step 2:** `node --test lib/navcore/poi.test.ts` → FAIL (1.15 vs 0.75).
- [ ] **Step 3:** Ubah dua nilai dan komentar (sumber: native `PoiPin.cs` commit `a379b68`, "pin tujuan 0,75 m dan setinggi 0,5 m sesuai uji lapangan 26 Nov").
- [ ] **Step 4:** `node --test lib/navcore/*.test.ts` → PASS semua.

### Task 2: Logika murni oklusi kedalaman

**Files:**
- Create: `web/lib/navcore/depth.ts`
- Test: `web/lib/navcore/depth.test.ts`

**Interfaces:**
- Produces:
  - `type DepthInfo = { supported: boolean; available: boolean; format: string | null } | null` (null = sesi belum melapor)
  - `occlusionStatus(info: DepthInfo, userEnabled: boolean): "memeriksa" | "aktif" | "tidak didukung" | "dimatikan"`
  - `isReadableDepthFormat(format: string | null): boolean` (benar untuk `"float32"` dan `"luminance-alpha"`)
  - `DEPTH_BIAS_M = 0.2`, `MIN_DEPTH_M = 0.06`
  - `depthBiasScale(point: Vec3, camera: Vec3, biasM?: number, minDepthM?: number): number`

- [ ] **Step 1: Tes gagal**:
  - `statusIsCheckingUntilTheSessionReports`: `occlusionStatus(null, true) === "memeriksa"`.
  - `statusIsActiveOnlyWithReadableDepth`: `{supported:true, available:true, format:"float32"}` → `"aktif"`; format `"luminance-alpha"` → `"aktif"`; format `"unsigned-short"` → `"tidak didukung"`; `available:false` → `"tidak didukung"`.
  - `userSwitchOverridesActiveButNotUnsupported`: aktif + `userEnabled=false` → `"dimatikan"`; tidak didukung + `false` → `"tidak didukung"` (sama dengan `OcclusionPolicy.Text` native).
  - `biasMovesAPointTwentyCentimetresTowardTheCamera`: titik 2 m di depan kamera → `0.9`.
  - `biasNeverPushesAPointBehindTheNearPlane`: titik 0,1 m → `0.06 / 0.1`; titik di posisi kamera → `1`.
- [ ] **Step 2:** `node --test lib/navcore/depth.test.ts` → FAIL (modul belum ada).
- [ ] **Step 3:** Implementasi. `depthBiasScale` = `max(dist - biasM, minDepthM) / dist`, `1` bila `dist < 1e-4` (port `EutoposRouteArrow.shader` native, dipindah dari shader ke posisi entitas: menggeser titik ke arah kamera dengan faktor k dan menskala ukurannya dengan k yang sama memberi proyeksi layar identik, hanya kedalamannya yang maju. Beri komentar `ponytail:` bahwa bias per entitas, bukan per verteks, cukup untuk chevron 0,5 m).
- [ ] **Step 4:** `node --test lib/navcore/*.test.ts` → PASS.

### Task 3: Bias kedalaman chevron

**Files:**
- Modify: `web/lib/navar/chevrons.ts` (`update`), `web/lib/navar/session.ts` (pemanggilan `markers.chevrons.update`)

**Interfaces:**
- Consumes: `depthBiasScale`, `DEPTH_BIAS_M`, `MIN_DEPTH_M` dari Task 2.
- Produces: `ChevronLayer.update(points, floorZ, nowMs, dtS, cameraLocal: Vec3 | null): void`. `cameraLocal` = posisi kamera dalam kerangka `markers.root` (invers transform dunia root dikalikan posisi kamera dunia). Null = tanpa bias (pratinjau desktop sebelum kamera ada).

- [ ] **Step 1:** Setelah posisi terhalus (`view.pos`) dihitung, posisi tampil = `cameraLocal + (view.pos - cameraLocal) * k`, skala lokal = `(widthM * k, 1, lengthM * k)` dengan `k = depthBiasScale(view.pos, cameraLocal)`. Posisi halus yang disimpan tetap tanpa bias.
- [ ] **Step 2:** `npx tsc --noEmit -p .` → tanpa galat; `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` → PASS.
- [ ] **Step 3:** Pratinjau desktop `?preview=1`: chevron tampil sama besar dan sama letaknya di layar seperti sebelum perubahan (bandingkan tangkapan layar).

### Task 4: Oklusi kedalaman kamera dan panel debug

**Files:**
- Create: `web/lib/navar/depthOcclusion.ts`
- Modify: `web/lib/navar/occlusion.ts`, `web/lib/navar/session.ts`, `web/app/nav/page.tsx`, `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`

**Interfaces:**
- Consumes: `occlusionStatus`, `isReadableDepthFormat` (Task 2).
- Produces:
  - `OcclusionView` bertambah `readonly layer: pc.Layer` dan `setDebug(on: boolean): void` (ganti material mesh penghalang saat berjalan: depth-only atau oranye 0,35).
  - `createDepthOcclusion(app: pc.Application, layer: pc.Layer): { update(view: pc.XrView | null, format: string | null): void; setEnabled(on: boolean): void; setView(on: boolean): void }`. Persegi layar penuh di ruang klip (`cull = false`), `ShaderMaterial` yang membaca `depthMap` dengan `matrix_depth_uv` (mono: `uv = (matrix_depth_uv * vec4(uvScreen.x, 1.0 - uvScreen.y, 0, 1)).xy`, `uvScreen = gl_FragCoord.xy * uScreenSize.zw`), unpack LA8 (`dot(texture.ra, vec2(255.0, 65280.0))`) atau F32 (`.r`) lewat `#define XRDEPTH_FLOAT`, dikali `depth_raw_to_meters`, buang fragmen bila kedalaman <= 0, lalu tulis `gl_FragDepth` dari kedalaman tampilan d memakai `matrix_projection` (`ndc = (P[2][2]*(-d) + P[3][2]) / d`, `gl_FragDepth = ndc*0.5+0.5`). Mode biasa: tulis warna mati. Mode "Lihat depth": abu-abu semi transparan (gelap = dekat), seperti `EutoposDepthDebug.shader`.
  - `NavState` bertambah `occlusion: string` (hasil `occlusionStatus`) dan `occluderTriangles: number | null`.
  - `NavSession` bertambah `setDepthOcclusion(on: boolean)`, `setDepthView(on: boolean)`, `setOccluderView(on: boolean)`, `markGroundTruth(pointName: string): string` (pesan untuk panel, mis. `"Lift: galat 0,42 m dicatat"` atau `"Belum ada posisi"`).
  - Entri log baru: `{mode: "kedalaman", supported, available, usage, format}` sekali setelah sesi mulai; `{mode: "ground_truth", point, appXY, truthXY, errorM, appYawDeg}` (setara `ground_truth` native).

- [ ] **Step 1:** `xr.start` meminta `depthSensing: { usagePreference: pc.XRDEPTHSENSINGUSAGE_GPU, dataFormatPreference: pc.XRDEPTHSENSINGFORMAT_F32 }` di samping `cameraColor`. Setelah `start`, catat entri `kedalaman` dari `xr.views.supportedDepth/availableDepth/depthUsage/depthFormat`, dan emit `occlusion`.
- [ ] **Step 2:** Tiap frame AR: `depth.update(xr.views.list[0] ?? null, xr.views.depthFormat)`; pass aktif hanya bila `occlusionStatus(...) === "aktif"`.
- [ ] **Step 3:** Ground truth: posisi aplikasi = `xrToG` dari posisi kamera dalam kerangka root (sama dengan jarak HUD), kebenaran = koordinat target bernama `pointName` dari navgraph, galat = jarak 2D.
- [ ] **Step 4:** Halaman: mengetuk judul HUD ("Ke …") 5 kali membuka baris debug (seperti logo native): tombol Oklusi nyala/mati, Lihat depth, Lihat penghalang, pilihan titik (default tujuan aktif) + "Saya berdiri di titik ini", dan teks pesan terakhir. Baris status HUD menambah `oklusi <status> | penghalang <n> segitiga`.
- [ ] **Step 5:** `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs`, `npx next build` → semua lulus.
- [ ] **Step 6:** Pratinjau desktop (`?preview=1`): status oklusi "tidak didukung" tanpa galat konsol, panel debug terbuka dengan 5 ketukan, "Lihat penghalang" menyala dan mati.

### Task 5: Uji di HP (Bagus)

- [ ] Buka `http://localhost:8443/nav/?log=1` di HP lewat `adb reverse`.
- [ ] Baca log: entri `kedalaman` (`available`, `usage`, `format`) dan lokalisasi tetap jalan (camera access tidak hilang).
- [ ] Tangan atau orang di depan pin dan chevron menutupinya; chevron di lantai tidak tertelan; "Lihat depth" memperlihatkan peta kedalaman yang sejajar dengan kamera.
- [ ] Ground truth di tujuan: catat galat di log.
