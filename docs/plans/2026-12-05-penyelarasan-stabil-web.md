# Penyelarasan Stabil dan Tampilan Tajam untuk /nav/ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menghentikan lompatan pin 3,9 m yang terkonfirmasi dari satu sudut pandang, menjaga chevron jauh tetap terlihat di atas kedalaman lantai, membuat label pin tajam, dan mengumpulkan data untuk mendiagnosis layar AR yang buram.

**Architecture:** Port bagian "penyelarasan stabil" native yang belum dimiliki web: gerbang lompatan yang menahan konfirmasi dari sudut pandang yang sama, dan bias kedalaman panah yang membesar saat sudut pandang landai. Logika di `web/lib/navcore/` dengan tes `node --test`, termasuk tes putar ulang log lapangan web. Perubahan tampilan (label, diagnosis resolusi) di `web/lib/navar/` dan dibuktikan di pratinjau desktop serta HP.

**Tech Stack:** Next.js 16 (ekspor statis), PlayCanvas 2.23.3, WebXR di Chrome Android, `node --test` untuk TypeScript.

**Spec:** `D:/wt/mobile-oklusi/docs/specs/2026-12-04-penyelarasan-stabil-design.md` (native, disetujui Bagus 4 Des 2026), bagian 4.2 dan 4.4. Bukti lapangan web: `D:/spike-lapangan/webxr-isolasi-2026-12-05/nav-ar-log-2239.json` (uji 5 Des, tujuan Lift).

## Bukti yang mendasari rencana

- Fixture 2237: penyelarasan A (inlier 424, 293, 317, 480, 378) dan B (inlier 199, 125, 169, 109) berbeda yaw sekitar 4,8 derajat dan berjarak sekitar 3,9 m. B menjadi anchor lewat 3 fix berturut-turut yang diambil dari posisi XR dalam jarak 0,35 m dan yaw 20 sampai 28 derajat. Ini lolos lewat jalan pintas `consecutiveToSwitch: 3` di `web/lib/navcore/guard.ts`, yang menurut komentarnya sengaja menerima "walau dari sudut pandang yang sama".
- Native 4 Des di pilar dekat Lift mengalami kasus yang sama (lompatan salah 4 m dari dua foto bersudut sama). Spec native 4.2: "Bila sepakat tetapi sudutnya sama, kandidat tetap ditahan (keputusan `candidate`, alasan `same_view`)".
- Perataan koreksi native (`AlignmentFilter`, spec 4.1) TIDAK diport. Web sudah merata fix sepakat dengan bobot inlier dan peluruhan 0,5, ditambah deadband 10 cm / 1 derajat dan blend 0,4 s. Di fixture 2237, tinggi geser anchor hanya bergerak 1,28 sampai 1,33 m (sebaran 5 cm). Animasi penerapan (spec 4.3) juga sudah ada (`BLEND_MS = 400`).

## Global Constraints

- Berkas CRLF, komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash.
- Tanpa dependensi baru. Mode ponytail: diff terpendek, hapus daripada menambah, penyederhanaan sengaja diberi komentar `ponytail:`.
- Tidak commit, push, atau PR tanpa perintah eksplisit Bagus. Langkah "Commit" berarti berhenti di titik siap commit.
- Nilai native yang dikunci (spec 4.2 dan 4.4): lompatan lebih dari 3 m menjadi kandidat; sudut pandang berbeda = kamera bergeser paling sedikit 1,0 m horizontal ATAU yaw berbeda paling sedikit 30 derajat; bias panah = `clamp(0,15 / max(sin sudut landai, 0,05), 0,20, 1,50)` m, dengan sin sudut landai = |komponen vertikal arah kamera ke titik| / panjangnya.
- `web/spike-webxr/lib.mjs` (spike lama yang membeku) tidak diubah.
- Fixture lapangan hanya berisi angka pose, alignment, inlier, dan waktu: tanpa gambar dan tanpa data pribadi (repo publik).

## Review Focus

1. Pengguna yang benar-benar pindah (atau anchor pertama yang salah) harus tetap bisa pulih begitu kamera bergeser 1 m atau berputar 30 derajat. Tes yang sudah ada `guardSwitchesAnchorOnlyAfterEnoughSeparatedChallengerSupport` harus tetap lulus tanpa diubah (Task 1).
2. Pengguna diam lama di depan pilar dengan anchor salah: pin tetap salah sampai ia bergerak. Ini batas yang diterima spec native (bagian 7). Alasan `same_view` harus terlihat di log supaya tidak membingungkan (Task 1 dan Task 4).
3. Panah sangat jauh (sudut sangat landai) tidak boleh mendapat bias lebih dari 1,5 m, dan panah dekat tidak kurang dari 0,20 m (Task 2).
4. Label pin yang tajam tidak boleh menjadi terbalik atau bergeser setelah kanvasnya diperbesar (Task 3, cek pratinjau).
5. `?depth=off` harus benar-benar tidak meminta `depth-sensing`, dan log harus menyatakannya (`requested: false`), supaya perbandingan buram A/B sahih (Task 4).

---

### Task 1: Gerbang lompatan menahan konfirmasi dari sudut pandang yang sama

**Files:**
- Create: `web/lib/navcore/fixtures/field-2026-12-05-2237.json`
- Modify: `web/lib/navcore/guard.ts` (hapus jalan pintas `consecutiveToSwitch` dan `streak`; komentar header)
- Test: `web/lib/navcore/guard.test.ts`

**Interfaces:**
- Produces: `GuardResult.reason === "same_view"` saat penantang yang cocok ditahan karena sudut pandangnya tidak terpisah dari dukungan yang sudah ada. `GUARD_DEFAULTS` tanpa `consecutiveToSwitch`. Signature `evaluate` dan `evaluateMulti` tidak berubah.

- [ ] **Step 1: Buat fixture** dari log sumber 2237: ambil setiap entri `mode` `single` atau `multi` yang punya field `guard`, berurutan, dan simpan per fix: `time`, `mode`, `proposed` (`yawDeg`, `translation`), `camPosXr` (`pose.position`, untuk multi `poses[poses.length-1].position`), `rotation` (quaternion pasangan posisi itu), `inliers`, `ambiguous` (single), `outsidePrior` (single), `framesAgreeing` dan `viewDiverse` (multi), serta `loggedDecision` (`guard.decision`). Tanpa field lain.
- [ ] **Step 2: Tes gagal** `fieldReplay2237KeepsTheStrongAnchorAtTheLiftPillar`: putar fixture lewat `createJumpGuard()` (`evaluateMulti` untuk multi, `evaluate` untuk single, `camYawDeg = headingDeg(xrForward(rotation))` dari `frame.ts`). Assert: tidak ada hasil `"confirmed"`; yaw hasil terakhir berbeda paling banyak 2 derajat menurut `yawDiffDeg` dari `applied` fix pertama dan translasi X dan Z masing-masing berbeda paling banyak 0,3 m; setidaknya satu hasil punya `reason === "same_view"`.
- [ ] **Step 3: Ubah tes lama** `guardSwitchesAfterThreeConsecutiveAgreeingChallengersFromOneView` menjadi `guardHoldsAChallengerSeenOnlyFromOneView`: tiga fix [5,0,0] dari `at(0,0)` semuanya `"candidate"`, yang kedua dan ketiga dengan `reason === "same_view"`, dan `applied` tetap [0,0,0]. Ini perubahan perilaku yang disengaja (spec native 4.2).
- [ ] **Step 4:** `node --test lib/navcore/guard.test.ts` → dua tes di atas FAIL (yang pertama karena B terkonfirmasi sesudah tiga fix berturut-turut).
- [ ] **Step 5:** Hapus jalan pintas streak di `challenge()`. Penantang menang hanya lewat `support(matched) >= required()`. Saat penantang yang cocok tidak menambah sudut pandang (`separated` salah) dan belum menang, kembalikan `reason: "same_view"`. Perbarui komentar header (hapus kalimat "walau dari sudut pandang yang sama", sebut spec native 4.2).
- [ ] **Step 6:** `node --test lib/navcore/*.test.ts` → PASS semua, termasuk `guardSwitchesAnchorOnlyAfterEnoughSeparatedChallengerSupport` tanpa diubah.

### Task 2: Bias kedalaman panah membesar saat sudut pandang landai

**Files:**
- Modify: `web/lib/navcore/depth.ts`, `web/lib/navar/chevrons.ts`
- Test: `web/lib/navcore/depth.test.ts`

**Interfaces:**
- Consumes: `depthBiasScale(point, camera, biasM, minDepthM)` yang sudah ada.
- Produces: `FLOOR_CLEARANCE_M = 0.15`, `DEPTH_BIAS_MAX_M = 1.5`, `grazingBiasM(point: Vec3, camera: Vec3): number` (sumbu y ke atas, kerangka akar).

- [ ] **Step 1: Tes gagal** `grazingBiasGrowsForFarFloorArrows` (kamera [0, 1.4, 0], titik di lantai y 0,03): titik [0, 0.03, -4] → kira-kira 0,4629 (toleransi 1e-3); [0, 0.03, -1] → 0,20 (batas bawah); [0, 0.03, -40] → 1,5 (batas atas); titik di posisi kamera → 0,20.
- [ ] **Step 2:** `node --test lib/navcore/depth.test.ts` → FAIL (fungsi belum ada).
- [ ] **Step 3:** Implementasi sesuai rumus native. Di `chevrons.ts`, ganti `depthBiasScale(view.pos, cameraLocal)` menjadi `depthBiasScale(view.pos, cameraLocal, grazingBiasM(view.pos, cameraLocal))`.
- [ ] **Step 4:** `npx tsc --noEmit -p .` bersih; `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` → PASS.

### Task 3: Label pin tajam

**Files:**
- Modify: `web/lib/navar/poiPin.ts`

**Interfaces:**
- Produces: `LABEL_SUPERSAMPLE = 3` (konstanta lokal). Ukuran label di dunia tidak berubah (masih dihitung dari `POI_PIN.labelPx`).

- [ ] **Step 1:** Kanvas label berukuran `labelPx * 3`; gambar dengan `context.setTransform(3, 0, 0, 3, 0, 0)` supaya koordinat dan ukuran huruf 44 px tetap. Tekstur: `mipmaps: true`, `minFilter: pc.FILTER_LINEAR_MIPMAP_LINEAR`, `anisotropy: 4`. Skala entitas label tetap `labelW * perPixel` dengan `labelW` logis 420.
- [ ] **Step 2:** `npx tsc --noEmit -p .` bersih; build; pratinjau desktop `?preview=1&previewFrom=Lift` dengan tujuan HCM Lantai 10: label tetap tegak, posisi sama, teks terlihat lebih tajam pada zoom tangkapan layar dibanding sebelumnya (simpan tangkapan sebelum dan sesudah).

### Task 4: Diagnosis resolusi layar dan rincian kedalaman di panel log

**Files:**
- Modify: `web/lib/navar/session.ts`, `web/lib/navcore/logview.ts`
- Test: `web/lib/navcore/logview.test.ts`

**Interfaces:**
- Produces:
  - Parameter halaman `?depth=off`: `requestDepth` awal bernilai salah, jadi `xr.start` tanpa `depthSensing`.
  - Entri log baru sekali per sesi pada frame AR pertama: `{mode: "layar", status: "<fbW>x<fbH> | kamera <cW>x<cH> | layar <sW>x<sH> | skala asli <s>", framebuffer: [w, h], camera: [w, h] | null, screen: [w, h], nativeScale: number | null}`. `framebuffer` = `app.graphicsDevice.width/height`; `camera` = lebar dan tinggi `XRCamera` view pertama; `screen` = `screen.width * devicePixelRatio` dan `screen.height * devicePixelRatio` (dibulatkan); `nativeScale` = `XRWebGLLayer.getNativeFramebufferScaleFactor(xr.session)` bila tersedia.
  - `formatLogEntry` untuk `mode: "kedalaman"`: teks `"<status> | <usage> <format> | kamera ya/tidak | diminta ya/tidak"`.

- [ ] **Step 1: Tes gagal** `depthEntryShowsUsageFormatAndCamera`: entri `{mode: "kedalaman", status: "aktif", requested: true, camera: true, usage: "cpu-optimized", format: "luminance-alpha"}` → teks memuat `aktif`, `cpu-optimized luminance-alpha`, `kamera ya`, `diminta ya`; entri dengan `requested: false, camera: true, usage: null, format: null, status: "tidak didukung"` → memuat `diminta tidak`.
- [ ] **Step 2:** `node --test lib/navcore/logview.test.ts` → FAIL.
- [ ] **Step 3:** Implementasi kasus `kedalaman` di `logview.ts`; `?depth=off` dan entri `layar` di `session.ts`. Entri `layar` memakai cabang default `formatLogEntry` (status saja).
- [ ] **Step 4:** `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs`, `npx next build` → semua lulus.

### Task 5: Uji HP (Bagus)

- [ ] Pilar dekat Lift: berdiri diam 30 s menghadap pilar, lalu berjalan. Di panel log tidak boleh ada `DITERIMA` atau `confirmed` dengan loncat lebih dari 3 m dari satu titik; boleh muncul `DITAHAN (candidate ...)` dengan alasan sudut sama.
- [ ] Chevron sampai sekitar 8 m tetap terlihat di lantai saat oklusi kedalaman aktif.
- [ ] Label "nama, jarak" di atas pin tajam.
- [ ] Perbandingan buram: buka `http://localhost:8443/nav/?log=1` lalu `http://localhost:8443/nav/?log=1&depth=off` di tempat yang sama. Bandingkan baris `layar` dan ketajaman gambar kamera. Keputusan apakah kedalaman perlu dibuat opsional diambil setelah data ini ada.
- [ ] (Tambahan dari review akhir) Bandingkan juga `?log=1` dengan `?log=1&fb=native` (framebuffer pada densitas layar, bawaan PlayCanvas = resolusi CSS): ketajaman pin, label, dan chevron, serta FPS di panel log.
