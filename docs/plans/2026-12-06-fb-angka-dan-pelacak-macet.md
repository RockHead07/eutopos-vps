# Rasio Framebuffer Berangka dan Pelacak Macet /nav/ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Memungkinkan uji titik tengah ketajaman dan FPS (`?fb=2.5`), dan mencatat penyebab frame macet di log supaya bisa diperbaiki berdasarkan bukti.

**Architecture:** Task 1 memperluas fungsi murni `framebufferPixelRatio` di `web/lib/navcore/capture.ts`. Task 2 menambah modul murni kecil `web/lib/navcore/hitch.ts` (pengukur kerja sinkron dengan jam yang bisa disuntik), memakainya di titik yang dicurigai di `web/lib/navar/session.ts`, lalu menulis entri log `macet` untuk frame di atas 500 ms. Entri itu juga ditampilkan di panel log (`web/lib/navcore/logview.ts`).

**Tech Stack:** Next.js 16 (ekspor statis), PlayCanvas 2.23.3, WebXR Chrome Android, Node 26 (`node --test`).

**Spec:** tidak ada spec terpisah. Bukti dari log uji Bagus 6 Des 2026 malam (di luar repo, `D:/spike-lapangan/webxr-isolasi-2026-12-05/uji-1206/malam-1.json` dan `malam-2.json`):

| Sesi | Framebuffer | FPS per jeda koreksi | Frame lambat terbanyak | Readback kamera |
|---|---|---|---|---|
| bawaan 2x | 720x1624 | 29 sampai 30, sekali 7,6 | 18 | 15 sampai 22 ms |
| `?fb=full` 3x | 1080x2436 | 29, 30, lalu 19,8 / 9,0 / 14,5 | 133 | 33 naik ke 63 ms |

- Sesi 3x paling tajam menurut Bagus, tetapi terlalu berat (sempat 6 FPS di layar). Perlu titik tengah, misalnya 2,5.
- Sesi 2x punya satu frame macet 1 463 ms tepat setelah fix pertama diterima (18,4 s). Tersangka belum terbukti: rute pertama (`planRoute` lewat `placeMarkers`), chevron, atau shader oklusi kedalaman yang dibuat saat tekstur kedalaman pertama tiba (`depth.update`).
- Penghitung kompilasi shader PlayCanvas (`device._shaderStats`) hanya diisi di build debug/profiler, di build rilis selalu 0, jadi tidak dipakai. Macet tanpa satu pun kerja JS lambat berarti waktunya habis di render atau GPU.

## Global Constraints

- Berkas CRLF, komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash. Tanpa dependensi baru.
- Mode ponytail: pakai fungsi yang ada, diff terpendek, jalan pintas sengaja diberi komentar `ponytail:`.
- Nilai yang dikunci: `?fb=<angka>` diterima bila angka hingga 2 desimal antara 1 dan 3 (inklusif); hasil = `min(devicePixelRatio, angka)`. Nilai tidak sah memakai bawaan 2. `HITCH_FRAME_MS = 500`, `SLOW_WORK_MS = 50`, `MAX_WORK_ITEMS = 8`.
- Pengukuran tidak boleh mengubah perilaku: fungsi yang diukur dipanggil persis sekali dengan argumen dan nilai balik yang sama, dan galat diteruskan apa adanya.
- Tidak commit, push, atau PR. Tidak menyentuh HP, `adb`, server, atau berkas rahasia.

## Review Focus

1. Fungsi yang diukur melempar galat: galat tetap sampai ke pemanggil dan durasinya tetap tercatat bila lambat (tes `measureRecordsSlowWorkEvenWhenItThrows`).
2. Banyak kerja lambat dalam satu frame tidak membuat entri log membengkak: paling banyak `MAX_WORK_ITEMS` terlama yang disimpan (tes `takeKeepsOnlyTheSlowestItems`).
3. Frame pertama sesi (`frameMs` 0 karena belum ada frame sebelumnya) tidak boleh dicatat sebagai macet (alur `onFrame` yang ada; dicek di review).
4. `?fb=` berisi teks asing, angka di luar 1 sampai 3, atau lebih dari 2 desimal tidak boleh membuat framebuffer raksasa (tes `framebufferPixelRatioAcceptsANumberBetweenOneAndThree`).
5. Kerja yang dicatat antara dua frame (callback jaringan) ikut masuk entri macet frame berikutnya, dan tidak menumpuk ke frame-frame sesudahnya (pengambilan `take()` di setiap frame).

---

### Task 1: `?fb=` menerima angka

**Files:**
- Modify: `web/lib/navcore/capture.ts` (`framebufferPixelRatio` dan komentarnya)
- Test: `web/lib/navcore/capture.test.ts`

**Interfaces:**
- Produces: `framebufferPixelRatio(mode: string | null, devicePixelRatio: number): number`. Perilaku yang ada (`null`, `"native"`, `"css"`, `"full"`) tidak berubah; tambahan angka seperti di Global Constraints.

- [ ] **Step 1: Tes gagal** `framebufferPixelRatioAcceptsANumberBetweenOneAndThree`:
  ```ts
  assert.equal(framebufferPixelRatio("2.5", 3), 2.5);
  assert.equal(framebufferPixelRatio("1.25", 3), 1.25);
  assert.equal(framebufferPixelRatio("3", 3), 3);
  assert.equal(framebufferPixelRatio("2.5", 2), 2);
  assert.equal(framebufferPixelRatio("4", 3), 2);
  assert.equal(framebufferPixelRatio("0.5", 3), 2);
  assert.equal(framebufferPixelRatio("2.555", 3), 2);
  assert.equal(framebufferPixelRatio("abc", 3), 2);
  assert.equal(framebufferPixelRatio("", 3), 2);
  ```
  Tes lama `framebufferPixelRatioDefaultsToTwoThirdsOfAPhoneScreen` tidak diubah.
- [ ] **Step 2:** `node --test lib/navcore/capture.test.ts` (dari `web/`) → FAIL.
- [ ] **Step 3:** Implementasi (pola `^\d(\.\d{1,2})?$` lalu cek rentang).
- [ ] **Step 4:** `node --test lib/navcore/capture.test.ts` → PASS.

### Task 2: Pelacak macet

**Files:**
- Create: `web/lib/navcore/hitch.ts`, `web/lib/navcore/hitch.test.ts`
- Modify: `web/lib/navar/session.ts`, `web/lib/navcore/logview.ts`, `web/lib/navcore/logview.test.ts`

**Interfaces:**
- Produces di `hitch.ts`:
  - `HITCH_FRAME_MS = 500`, `SLOW_WORK_MS = 50`, `MAX_WORK_ITEMS = 8`
  - `type WorkItem = { label: string; ms: number }`
  - `createWorkTimer(now: () => number): { measure<T>(label: string, fn: () => T): T; take(): WorkItem[] }`: `measure` memanggil `fn` sekali, mengukur durasinya (juga bila `fn` melempar, lewat `try/finally`), menyimpan item bila `ms >= SLOW_WORK_MS`, lalu mengembalikan nilai atau meneruskan galat. `take()` mengembalikan paling banyak `MAX_WORK_ITEMS` item terlama (urut menurun, `ms` dibulatkan) lalu mengosongkan simpanan.
- Di `session.ts`: satu `const work = createWorkTimer(() => performance.now())` per sesi navigasi. Label dan titik yang dibungkus `work.measure` (hanya kerja sinkron):
  - `"rute_pertama"`: panggilan `placeMarkers(...)` di `applyGuard` dan di pratinjau.
  - `"rute_ulang"`: `planRoute(nav.grid, user, nav.goal)` di `updateChevrons`.
  - `"chevron"`: `markers.chevrons.update(...)`.
  - `"pin"`: `markers.pin.update(...)`.
  - `"minimap"`: `minimap.draw(...)`.
  - `"kedalaman"`: `depth.update(...)` di `onFrame`.
  - `"readback"`: `readCameraScaled(...)` di `captureFrame`.
  - `"statistik_frame"`: `frameStatsOf(...)` di `captureFrame`.
  - `"penghalang"`: `parseEocc(...)` dan `occlusion.show(...)` bersama.
- Di `onFrame`, tepat setelah `frameMs` dihitung: `const slow = work.take();` lalu bila `frameMs > HITCH_FRAME_MS` catat `record({ time, mode: "macet", status: \`${Math.round(frameMs)} ms\`, frameMs: Math.round(frameMs), work: slow })`. `take()` dipanggil di setiap frame supaya kerja tidak menumpuk ke frame lain.
- Di `logview.ts`, `formatLogEntry` untuk `mode: "macet"`: tag `"macet"`, tone `"bad"`, teks `"<frameMs> ms | <label> <ms> ms, ..."`. Bila `work` kosong: `"<frameMs> ms | tanpa kerja JS lambat (render/GPU)"`.

- [ ] **Step 1: Tes gagal** di `hitch.test.ts` (jam palsu yang maju sesuai urutan nilai):
  - `measureKeepsOnlySlowWorkAndReturnsTheValue`: kerja 10 ms tidak disimpan; kerja 120 ms disimpan sebagai `{ label, ms: 120 }`; nilai balik `fn` diteruskan.
  - `measureRecordsSlowWorkEvenWhenItThrows`: `fn` yang 80 ms lalu melempar `Error("x")` → `assert.throws`, lalu `take()` berisi `{ label, ms: 80 }`.
  - `takeKeepsOnlyTheSlowestItems`: 10 item 60 sampai 150 ms → `take()` panjang 8, urut menurun, mulai 150; `take()` berikutnya kosong.
- [ ] **Step 2: Tes gagal** di `logview.test.ts`:
  - `hitchLineNamesTheSlowWork`: `{ time, mode: "macet", frameMs: 1463, work: [{ label: "rute_pertama", ms: 1210 }, { label: "chevron", ms: 90 }] }` → tone `bad`, teks memuat `1463 ms`, `rute_pertama 1210 ms`, `chevron 90 ms`.
  - `hitchWithoutSlowWorkPointsAtRendering`: `work: []` → teks memuat `tanpa kerja JS lambat`.
- [ ] **Step 3:** `node --test lib/navcore/hitch.test.ts lib/navcore/logview.test.ts` → FAIL.
- [ ] **Step 4:** Implementasi `hitch.ts`, sambungan `session.ts`, dan kasus `macet` di `logview.ts`.
- [ ] **Step 5:** `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs`, `npx next build` → semua lulus.
- [ ] **Step 6:** Replay: `node scripts/replay-logs.ts` pada empat log penyetelan (path di tiket) → angka sama persis dengan baseline di `docs/research/2026-12-06-bangku-replay.md`.
