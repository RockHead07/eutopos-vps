# Rapikan Temuan, Bangku Replay, dan Gerbang Cahaya untuk /nav/ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merapikan empat temuan kecil review terakhir, membuat bangku uji replay dari log lapangan untuk menyetel `/nav/` tanpa HP, dan menangani cahaya gelap berdasarkan data frame yang sudah tersimpan.

**Architecture:** Logika murni di `web/lib/navcore/` dengan tes `node --test`. Bangku replay = modul murni `replay.ts` (normalisasi log spike dan `/nav/`, lalu jalankan aturan kualitas dan guard yang sama dengan sesi) ditambah skrip CLI `web/scripts/replay-logs.ts` yang membaca log lokal dan mencetak tabel. Kajian cahaya = skrip Python sekali jalan di scratchpad (tidak masuk repo), dengan kriteria yang dikunci sebelum data dilihat. Implementasi di HP hanya mengikuti hasil kriteria itu.

**Tech Stack:** Next.js 16 (ekspor statis), PlayCanvas 2.23.3, Node 26 (`node --test` dan skrip `.ts` langsung), Python 3 + Pillow 12 (kajian cahaya, di luar repo).

**Spec:** tidak ada spec terpisah. Rencana ini berargumen dari review akhir plan `docs/plans/2026-12-05-penyelarasan-stabil-web.md` (temuan minor di ledger `.superpowers/sdd/2026-12-05-penyelarasan-stabil-web/progress.md`), keluhan Bagus 5 Des ("poi sering drifting ketika di pencahayaan buruk atau gelap"), dan persetujuan urutan pekerjaan 1 sampai 3 oleh Bagus 6 Des 2026.

## Global Constraints

- Berkas CRLF, komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash.
- Tanpa dependensi baru di `web/package.json`. Mode ponytail: diff terpendek, pakai fungsi yang sudah ada (`fixQuality`, `median`, `createJumpGuard`, `headingDeg`, `xrForward`), penyederhanaan sengaja diberi komentar `ponytail:`.
- Tidak commit, push, atau PR tanpa perintah eksplisit Bagus.
- Log lapangan dan frame JPEG tetap di `D:/spike-lapangan/` (di luar repo). Repo publik hanya menerima kode, tes, fixture angka (tanpa gambar), dan laporan ringkas tanpa data pribadi.
- Aturan evaluasi (memori "eval set burns on reuse"): log 22.37 sudah dipakai merancang perbaikan guard, jadi bukan bukti independen. Log `uji-v6` dan `uji-v7` adalah **data tahan** untuk penyetelan Task 2: tidak dibaca saat memilih parameter, hanya dipakai sekali untuk memeriksa hasil akhir.
- Kriteria gerbang cahaya Task 3 dikunci di rencana ini sebelum frame dianalisis. Bila data tidak memenuhinya, gerbang tidak dibuat dan hasil negatif dilaporkan apa adanya.

## Review Focus

1. Petunjuk HUD "geser 1 m atau putar HP" hanya muncul untuk penahanan `same_view`, bukan untuk kandidat lompatan biasa (Task 1, tes `sameViewHint`).
2. Entri `layar` tidak boleh tercatat lebih dari sekali per sesi walau kamera baru tersedia di frame ke-N (Task 1, tes `screenLogDueWaitsForCameraThenGivesUp`).
3. Bangku replay harus mereproduksi keputusan yang tercatat di log bila perilakunya tidak berubah. Log 22.37 tidak bisa dipakai (guard sudah sengaja diubah), jadi reproduksi diuji pada log `/nav/` 22.01 yang keputusannya tidak tersentuh perubahan guard (Task 2, tes `replayReproducesLoggedDecisionsOf2201`).
4. Log spike lama (v4) tidak punya `quality`: replay tidak boleh melempar galat, tinggi kamera dianggap tidak diketahui seperti di sesi (Task 2, tes `normalizesSpikeEntriesWithoutQuality`).
5. Gerbang cahaya tidak boleh menahan frame terang yang biasanya berhasil: bila gerbang dibuat, tidak ada satu pun frame di data dengan inlier >= 100 yang berada di bawah ambang (Task 3, tes ambang dari data).

---

### Task 1: Rapikan empat temuan kecil review

**Files:**
- Modify: `web/lib/navcore/depth.ts`, `web/lib/navcore/depth.test.ts`, `web/lib/navcore/logview.ts`, `web/lib/navcore/capture.ts`, `web/lib/navcore/capture.test.ts`, `web/lib/navar/session.ts`, `web/lib/navar/chevrons.ts`

**Interfaces:**
- Produces:
  - `occlusionStatus(info: DepthInfo, userEnabled: boolean, requested?: boolean): OcclusionStatus`: `requested === false` menghasilkan `"dimatikan"` bila `info` bukan null (sesi `?depth=off`). Default `requested = true`, jadi pemanggil lama tidak berubah.
  - `screenLogDue(frameIndex: number, cameraKnown: boolean, maxWaitFrames = 30): boolean` di `capture.ts`: benar bila kamera sudah diketahui, atau `frameIndex >= maxWaitFrames`.
  - `sameViewHint(reason: string | null): string` di `logview.ts`: `"same_view"` menghasilkan `" Geser 1 m atau putar HP 30 derajat untuk memastikan."`, selain itu `""`.

- [ ] **Step 1: Tes gagal**:
  - `depthOffReadsAsSwitchedOff`: `occlusionStatus({supported:true, available:false, format:null}, true, false) === "dimatikan"`; `occlusionStatus(null, true, false) === "memeriksa"`.
  - `screenLogDueWaitsForCameraThenGivesUp`: `screenLogDue(0, false) === false`, `screenLogDue(5, true) === true`, `screenLogDue(30, false) === true`.
  - `sameViewHint`: `sameViewHint("same_view")` memuat `Geser 1 m`; `sameViewHint(null) === ""`; `sameViewHint("ambiguous") === ""`.
- [ ] **Step 2:** `node --test lib/navcore/*.test.ts` → tiga tes FAIL.
- [ ] **Step 3:** Implementasi. Di `session.ts`: `refreshOcclusion` dan entri `kedalaman` memakai `requestDepth` sebagai argumen ketiga; `logScreen` dipanggil sekali per sesi saat `screenLogDue(framesSinceStart, cameraImage !== null)` pertama kali benar (simpan hitungan frame per sesi); catatan `applyGuard` untuk keputusan `candidate` menambahkan `sameViewHint(g.reason)`. Rapikan: komentar `chevrons.ts` yang menyebut "bias kedalaman 0,20 m" diganti "0,20 sampai 1,50 m"; komentar `DEPTH_BIAS_M` menjadi "bias minimum (native _DepthBiasMinM)"; ganti nama variabel `camera` di `logScreen` menjadi `cameraSize` dan `mode` di kasus `kedalaman` logview menjadi `depthMode`.
- [ ] **Step 4:** `npx tsc --noEmit -p .` bersih; `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` → PASS.

### Task 2: Bangku replay log lapangan

**Files:**
- Create: `web/lib/navcore/replay.ts`, `web/lib/navcore/replay.test.ts`, `web/scripts/replay-logs.ts`, `docs/research/2026-12-06-bangku-replay.md`
- Create (fixture): `web/lib/navcore/fixtures/field-2026-12-05-2201.json` (bentuk sama dengan fixture 2237, dibuat dari `D:/spike-lapangan/webxr-isolasi-2026-12-05/nav-ar-log-2202.json`, semua entri `single`/`multi` termasuk yang tanpa `guard`, ditambah `quality.heightM`, `strongestAgrees`, `latencyMs`, `status`)

**Interfaces:**
- Consumes: `fixQuality`, `QUALITY`, `median`, `createJumpGuard`, `GUARD_DEFAULTS` (`guard.ts`); `headingDeg`, `xrForward` (`frame.ts`).
- Produces:
  - `type ReplayFix = { tMs: number; mode: "single" | "multi"; status: string; inliers: number | null; latencyMs: number | null; heightM: number | null; proposed: Alignment | null; camPosXr: Vec3; camYawDeg: number | null; ambiguous: boolean; outsidePrior: boolean; framesAgreeing: number; viewDiverse: boolean; strongestAgrees: boolean | null; loggedDecision: string | null }`
  - `type ReplayEvent = ReplayFix | { tMs: number; mode: "reset" }`
  - `normalizeLog(entries: readonly Record<string, unknown>[]): ReplayEvent[]`: menerima format spike (`web/spike-webxr`) dan `/nav/`. Entri `tracking` berstatus `tracking_hilang` atau `reset_ruang_referensi` menjadi `reset`. Pose multi = pose frame terakhir. `heightM` dari `quality.heightM` bila ada, selain itu null.
  - `type ReplayMetrics = { fixes: number; accepted: number; held: number; rejected: number; firstPinS: number | null; confirmedJumps: number; anchorSwitches: number; contentMoves: number }`
  - `replaySession(events: readonly ReplayEvent[], options?: { guard?: Partial<typeof GUARD_DEFAULTS>; quality?: Partial<typeof QUALITY> }): { metrics: ReplayMetrics; decisions: (string | null)[] }`: urutan sama dengan sesi: status bukan `ok` atau tanpa `proposed` → ditolak; `fixQuality` dengan tinggi acuan = median tinggi fix diterima bila sudah ada 3 (jendela 15, seperti `qualityOf`/`rememberHeight`; tinggi null → `cameraHeightM: 1.5`); multi dengan `strongestAgrees === false` → ditolak; lalu `evaluateMulti`/`evaluate`. `firstPinS` = (waktu fix diterima pertama + latensinya) dikurangi waktu fix pertama, dalam detik. `confirmedJumps` = keputusan `confirmed` dengan `jumpM > 3`. `anchorSwitches` = jumlah `confirmed`. `contentMoves` = keputusan diterima/terkonfirmasi yang `applied`-nya melewati `exceedsDeadband` terhadap `applied` sebelumnya.
  - CLI: `node scripts/replay-logs.ts <log.json>... [--guard key=value]... [--quality key=value]...` mencetak satu baris per log: nama, fixes, diterima, ditahan, ditolak, pin pertama, lompatan terkonfirmasi, pergantian anchor, perpindahan konten.

- [ ] **Step 1:** Buat fixture 2201.
- [ ] **Step 2: Tes gagal**:
  - `normalizesNavAndSpikeEntries`: entri `/nav/` single dan multi menghasilkan `ReplayFix` dengan `camYawDeg` dari `headingDeg(xrForward(rotation))`; entri `{mode:"tracking", status:"tracking_hilang"}` menjadi `reset`; entri `{mode:"tracking", status:"loncatan_pose_dicatat"}` diabaikan.
  - `normalizesSpikeEntriesWithoutQuality`: entri tanpa `quality` → `heightM === null`, tanpa galat.
  - `replayReproducesLoggedDecisionsOf2201`: `replaySession(normalizeLog(fixture2201)).decisions` sama dengan `loggedDecision` setiap fix yang punya keputusan tercatat.
  - `replayOf2237HasNoConfirmedJump`: fixture 2237 (bentuknya sudah per fix, jadi `ReplayFix` dibangun langsung dari field-nya dengan `status: "ok"`, `heightM: null`, `strongestAgrees: null`, `latencyMs: 0`) → `confirmedJumps === 0`, `anchorSwitches === 0`.
  - `resetClearsTheAnchor`: dua fix sepakat, `reset`, lalu fix 5 m jauhnya → keputusan terakhir `"accepted"`.
- [ ] **Step 3:** `node --test lib/navcore/replay.test.ts` → FAIL (modul belum ada).
- [ ] **Step 4:** Implementasi `replay.ts` dan `scripts/replay-logs.ts`.
- [ ] **Step 5:** `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` → PASS; `npx tsc --noEmit -p .` bersih.
- [ ] **Step 6: Baseline.** Jalankan CLI pada log penyetelan (`uji-v4-1222/spike-log.json`, `uji-v5/spike-log.json`, `nav-ar-log-2202.json`, `nav-ar-log-2239.json` di `D:/spike-lapangan/webxr-isolasi-2026-12-05/`) dengan pengaturan sekarang. Tulis tabelnya ke `docs/research/2026-12-06-bangku-replay.md` beserta cara menjalankan dan aturan data tahan.
- [ ] **Step 7: Penyetelan (bersyarat).** Hanya bila baseline menunjukkan masalah nyata di log penyetelan (`confirmedJumps > 0`, atau `firstPinS` lebih dari 10 s karena fix bagus ditolak aturan). Coba paling banyak tiga perubahan parameter lewat `--guard`/`--quality`. Pilih satu bila memperbaiki log penyetelan tanpa memperburuk metrik lain. Setelah itu baru jalankan sekali pada data tahan (`uji-v6`, `uji-v7`). Ubah default di `guard.ts` hanya bila data tahan tidak memburuk. Tulis semua angka, termasuk yang ditolak, ke laporan. Bila baseline tidak menunjukkan masalah, catat "tidak disetel" dan alasannya.

### Task 3: Cahaya gelap: kajian data, petunjuk HUD, dan gerbang bersyarat

**Files:**
- Create (scratchpad, tidak masuk repo): `kajian-cahaya.py`
- Modify: `web/lib/navcore/capture.ts`, `web/lib/navcore/capture.test.ts`, `web/lib/navar/session.ts`, `docs/research/2026-12-06-bangku-replay.md` (bagian cahaya)

**Interfaces:**
- Produces:
  - `meanLuma(gray: ArrayLike<number>): number` di `capture.ts` (rata-rata 0 sampai 255).
  - `sharpnessOf` di `session.ts` menjadi `frameStatsOf(rgba, width, height): { sharpness: number; luma: number }` (satu lintasan abu-abu yang sama); `Captured` mendapat `luma`; entri log lokalisasi mendapat `luma`.
  - `LOW_LIGHT_STREAK = 3`: setelah 3 fix berturut-turut ditolak `inlier_rendah`, catatan HUD "Inlier rendah berturut-turut. Arahkan HP ke area yang lebih terang dan bertekstur."
  - Bila kriteria terpenuhi: `MIN_LUMA` (angka dari data) dan `lightingAllowsCapture(luma: number, minLuma = MIN_LUMA): boolean`; frame di bawah ambang tidak dikirim, dihitung `lightSkips` di log, dan catatan HUD "Cahaya kurang untuk lokalisasi."

**Kriteria gerbang (dikunci sebelum analisis):**
- Data: frame di `D:/spike-lapangan/webxr-isolasi-2026-12-05/frames/` (inlier dari pasangan `*-resp.json`, terkompresi zstd), `ekstrak/` dan `uji-guard-1150/ekstrak/` (inlier dicocokkan ke entri log `titik1-setelah-fix/spike-log-1055.json` dan `uji-guard-1150/spike-log-single.json` dengan selisih waktu paling banyak 3 s; frame multi memakai `frameInliers[i]`). Frame `sebelum-fix/` TIDAK dipakai (readback terpotong). Frame tanpa pasangan inlier dibuang dan jumlahnya dilaporkan.
- Gerbang dibuat hanya bila: (a) T = 0,8 x luma terendah di antara frame dengan inlier >= 100, (b) paling sedikit 5 frame punya luma < T, dan (c) semua frame dengan luma < T punya inlier < 100. Bila salah satu gagal: tanpa gerbang, hanya petunjuk HUD dan pencatatan luma.

- [ ] **Step 1: Kajian.** Tulis dan jalankan `kajian-cahaya.py`: per frame hitung luma rata-rata dan variansi Laplacian (abu-abu yang sama dengan aplikasi: `(77R + 150G + 29B) >> 8`, ukuran 454 x 1024), gabungkan dengan inlier, cetak tabel terurut menurut luma, dan nilai kriteria (a) sampai (c). Ringkasan (jumlah frame, sebaran luma, hasil kriteria, tanpa gambar) masuk ke laporan riset.
- [ ] **Step 2: Tes gagal** `meanLumaAveragesGray` (`[0, 255, 255, 0]` → 127,5), ditambah `lightingAllowsCaptureRespectsTheThreshold` hanya bila kriteria terpenuhi. Hitungan beruntun `LOW_LIGHT_STREAK` cukup penghitung di `session.ts` (ponytail: tanpa fungsi murni terpisah).
- [ ] **Step 3:** `node --test lib/navcore/capture.test.ts` → FAIL.
- [ ] **Step 4:** Implementasi sesuai hasil kriteria.
- [ ] **Step 5:** `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs`, `npx next build` → semua lulus.
