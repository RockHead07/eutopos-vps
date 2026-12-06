# Tuning Koreksi dan Resolusi /nav/ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tampilan AR default lebih tajam (framebuffer 2/3 layar), dan pin terkoreksi lebih cepat setelah tracking WebXR meloncat atau setelah koreksi besar.

**Architecture:** Tiga perubahan kecil. Logikanya fungsi murni di `web/lib/navcore/` yang diuji `node --test`, lalu dipanggil dari `web/lib/navar/session.ts`. Tanpa berkas baru selain tes yang diperlukan.

**Tech Stack:** Next.js 16 (ekspor statis), PlayCanvas 2.23.3, WebXR Chrome Android, Node 26 (`node --test` menjalankan `.ts` langsung).

**Spec:** tidak ada spec terpisah. Rencana ini berargumen dari log uji lapangan Bagus 6 Des 2026 (di luar repo, `D:/spike-lapangan/webxr-isolasi-2026-12-05/uji-1206/`):

| Log | Framebuffer | Kamera | FPS per jeda koreksi | Kejadian penting |
|---|---|---|---|---|
| 11.33 bawaan | 360x812 | 851x1920 | 26,6 / 29,9 / 30 / 29,7 | loncatan tracking 18,2 s; koreksi berikutnya 22,6 s geser 0,84 m; jeda tetap 15 s; koreksi 37,7 s geser 0,60 m |
| 11.39 `?fb=native` | 720x1624 | 851x1920 | 28,9 / 26,9 / 21,5 / 30 | loncatan 15,3 s dan 15,4 s; koreksi berikutnya 26,2 s geser 0,38 m |
| 11.42 `?fb=native&depth=off` | 720x1624 | 851x1920 | 29,8 / 30 | kamera tetap 851x1920 tanpa kedalaman |

Layar HP 1080x2436, `devicePixelRatio` 3. Bagus menilai `fb=native` lebih baik. Kedalaman tidak menurunkan resolusi kamera. Antialiasing **tidak** termasuk: PlayCanvas 2.23.3 mengunci `antialias: false` saat membuat `XRWebGLLayer` (`web/node_modules/playcanvas/build/playcanvas.mjs` sekitar baris 16248), dan menambal engine di luar cakupan.

## Global Constraints

- Berkas CRLF, komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash. Tanpa dependensi baru.
- Mode ponytail: pakai fungsi dan konstanta yang ada (`framebufferPixelRatio`, `correctionIntervalMs`, `FAST_INTERVAL_MS`, `STABLE_INTERVAL_MS`, `isTrackingJump`), diff terpendek; penyederhanaan sengaja diberi komentar `ponytail:`.
- Nilai yang dikunci: default framebuffer = `min(devicePixelRatio, 2)`; `?fb=css` = `min(1, devicePixelRatio)` (perilaku lama); `?fb=full` = `min(devicePixelRatio, 3)`; `?fb=native` tetap = `min(devicePixelRatio, 2)`. Koreksi dianggap besar bila `jumpM > 0.3`. Jarak minimum antar pengambilan yang dipicu loncatan tracking 1 000 ms.
- Tidak commit, push, atau PR. Tidak menyentuh HP, `adb`, server, atau berkas rahasia.

## Review Focus

1. Loncatan tracking beruntun (log 11.39: 15,3 s dan 15,4 s) tidak boleh memicu dua pengambilan berdempetan (tes `trackingJumpPullsTheNextCaptureForwardAtMostOncePerSecond`).
2. Loncatan saat jadwal berikutnya sudah lebih awal tidak boleh menundanya (tes yang sama, kasus `nextCapture` sudah lebih kecil).
3. Fix pertama dan fix yang belum stabil tetap memakai jeda cepat 3 s seperti sekarang; tes lama `correctionIntervalSlowsDownOnlyOnceTheAnchorIsStable` tidak diubah.
4. `?fb=css` harus mengembalikan perilaku lama persis, untuk A/B dan jalan mundur bila FPS turun di HP lain.
5. HP dengan `devicePixelRatio` di bawah 1 tidak boleh mendapat framebuffer lebih besar dari layar.

---

### Task 1: Default framebuffer 2/3 layar

**Files:**
- Modify: `web/lib/navcore/capture.ts` (`framebufferPixelRatio` dan komentar di atasnya)
- Test: `web/lib/navcore/capture.test.ts` (ganti tes `framebufferPixelRatioUsesNativeDensityOnlyWhenAsked`)

**Interfaces:**
- Produces: `framebufferPixelRatio(mode: string | null, devicePixelRatio: number): number` dengan nilai di Global Constraints. Pemanggil di `session.ts` (`?fb=` dari URL) tidak berubah.

- [ ] **Step 1: Ganti tes** menjadi `framebufferPixelRatioDefaultsToTwoThirdsOfAPhoneScreen`:
  ```ts
  assert.equal(framebufferPixelRatio(null, 3), 2);
  assert.equal(framebufferPixelRatio("native", 3), 2);
  assert.equal(framebufferPixelRatio("css", 3), 1);
  assert.equal(framebufferPixelRatio("full", 3), 3);
  assert.equal(framebufferPixelRatio("full", 4), 3);
  assert.equal(framebufferPixelRatio(null, 1.5), 1.5);
  assert.equal(framebufferPixelRatio(null, 0.75), 0.75);
  assert.equal(framebufferPixelRatio("css", 0.75), 0.75);
  ```
- [ ] **Step 2:** `node --test lib/navcore/capture.test.ts` (dari `web/`) → FAIL (bawaan masih 1).
- [ ] **Step 3:** Implementasi; perbarui komentar (alasan dari tabel bukti di atas, default berubah 6 Des).
- [ ] **Step 4:** `node --test lib/navcore/capture.test.ts` → PASS.

### Task 2: Koreksi segera setelah loncatan tracking

**Files:**
- Modify: `web/lib/navcore/capture.ts`, `web/lib/navar/session.ts`
- Test: `web/lib/navcore/capture.test.ts`

**Interfaces:**
- Produces:
  - `TRACKING_JUMP_MIN_GAP_MS = 1000`
  - `nextCaptureAfterTrackingJump(nextCaptureMs: number, nowMs: number, lastCaptureMs: number | null, minGapMs = TRACKING_JUMP_MIN_GAP_MS): number` = `min(nextCaptureMs, max(nowMs, (lastCaptureMs ?? -Infinity) + minGapMs))`.
  - `Run` di `session.ts` mendapat `lastCaptureMs: number | null` (awal `null`), diisi `now` tepat saat pengambilan frame dimulai (tempat `run.busy = true` di `onFrame`).
  - Di cabang `isTrackingJump(...)` pada `onFrame` (yang mencatat `loncatan_pose_dicatat`), tambahkan `run.nextCapture = nextCaptureAfterTrackingJump(run.nextCapture, now, run.lastCaptureMs)`. Perilaku lain di cabang itu (hanya mencatat, tanpa reset penjaga) tidak berubah.

- [ ] **Step 1: Tes gagal** `trackingJumpPullsTheNextCaptureForwardAtMostOncePerSecond`:
  ```ts
  // Jadwal 15 s lagi, pengambilan terakhir 5 s lalu: maju ke sekarang.
  assert.equal(nextCaptureAfterTrackingJump(20_000, 5_000, 0), 5_000);
  // Pengambilan baru 400 ms lalu (loncatan beruntun): tunggu sampai 1 s sejak pengambilan itu.
  assert.equal(nextCaptureAfterTrackingJump(20_000, 5_000, 4_600), 5_600);
  // Jadwal sudah lebih awal: jangan ditunda.
  assert.equal(nextCaptureAfterTrackingJump(4_000, 5_000, 0), 4_000);
  // Belum pernah mengambil: sekarang.
  assert.equal(nextCaptureAfterTrackingJump(20_000, 5_000, null), 5_000);
  ```
- [ ] **Step 2:** `node --test lib/navcore/capture.test.ts` → FAIL (fungsi belum ada).
- [ ] **Step 3:** Implementasi fungsi dan sambungan di `session.ts`.
- [ ] **Step 4:** `npx tsc --noEmit -p .` bersih; `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` → PASS.

### Task 3: Ritme cepat setelah koreksi besar

**Files:**
- Modify: `web/lib/navcore/guard.ts` (`correctionIntervalMs` dan komentarnya)
- Test: `web/lib/navcore/guard.test.ts`

**Interfaces:**
- Produces:
  - `DRIFT_FAST_M = 0.3`
  - `correctionIntervalMs(g: (Pick<GuardResult, "decision" | "fixes"> & { jumpM?: number }) | null): number`: jeda lambat (`STABLE_INTERVAL_MS`) hanya bila keputusan `accepted`/`confirmed`, `fixes >= STABLE_FIXES`, **dan** `(g.jumpM ?? 0) <= DRIFT_FAST_M`; selain itu `FAST_INTERVAL_MS`. Pemanggil di `session.ts` sudah memberi `GuardResult` lengkap (punya `jumpM`), jadi tidak perlu diubah.

- [ ] **Step 1: Tes gagal** `correctionIntervalStaysFastAfterABigCorrection`:
  ```ts
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.84 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.31 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.3 }), 15000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.13 }), 15000);
  ```
  Tes lama `correctionIntervalSlowsDownOnlyOnceTheAnchorIsStable` tidak diubah dan harus tetap lulus.
- [ ] **Step 2:** `node --test lib/navcore/guard.test.ts` → FAIL.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs`, `npx next build` → semua lulus.
- [ ] **Step 5: Replay.** Jalankan `node scripts/replay-logs.ts` pada empat log penyetelan di `docs/research/2026-12-06-bangku-replay.md` dan pastikan angkanya sama persis dengan tabel baseline di dokumen itu (perubahan ini hanya mengubah jadwal, bukan keputusan penjaga).
