# Anonimkan Fixture Lapangan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dua fixture tes yang berasal dari log lapangan tidak lagi memuat jam uji dan koordinat gedung asli, dengan tes replay yang tetap membuktikan perilaku yang sama.

**Architecture:** Fixture diubah sekali lewat skrip sekali pakai di luar repo: jam menjadi waktu relatif dari epoch tetap, dan semua translasi alignment digeser satu offset horizontal yang sama. Penjaga lompatan hanya menghitung selisih antaralignment dengan yaw yang sama, jadi keputusan tidak berubah. Tes yang memakai angka absolut diganti menjadi pernyataan relatif terhadap fix pertama.

**Tech Stack:** Node 26 (`node --test`), Python 3 untuk skrip sekali pakai (di luar repo).

**Spec:** tidak ada spec terpisah. Alasan: repo `eutopos-vps` publik dan template PR-nya mensyaratkan "No building data, field photos or logs ... are added". Fixture `web/lib/navcore/fixtures/field-2026-12-05-2201.json` dan `field-2026-12-05-2237.json` adalah potongan log uji lapangan 5 Des 2026. Bagus memilih anonimisasi (6 Des 2026).

## Global Constraints

- Jam: setiap `time` di fixture diganti `new Date(Date.parse("2000-01-01T00:00:00.000Z") + (t - t0)).toISOString()`, dengan `t0` = jam entri pertama fixture itu. Selisih antarentri harus sama persis.
- Koordinat: setiap `proposed.translation` di kedua fixture mendapat offset yang sama `[dx, 0, dz]` (indeks 0 dan 2 = sumbu horizontal XR, indeks 1 = tinggi, tidak diubah). `dx` dan `dz` dipilih acak oleh pelaksana di rentang 50 sampai 150 m dengan tanda acak, dan **tidak boleh ditulis di repo mana pun** (hanya di laporan yang tidak di-commit). `yawDeg`, pose XR sesi (`pose`, `poses`, `camPosXr`, `rotation`), inlier, latensi, `quality.heightM`, dan field lain tidak diubah.
- Field `source` boleh tetap menyebut tanggal dan tujuan (nama gedung dan lantai sudah ada di dokumen publik), tetapi tanpa jam lengkap.
- Skrip anonimisasi tidak di-commit dan tidak disimpan di worktree.
- Berkas CRLF, komentar bahasa Indonesia, tanpa em dash. Tanpa dependensi baru. Mode ponytail.
- Tidak commit, push, atau PR.

## Review Focus

1. Keputusan penjaga dan metrik replay harus identik sebelum dan sesudah anonimisasi (tes `replayReproducesLoggedDecisionsOf2201`, `replayOf2237HasNoConfirmedJump`, `fieldReplay2237KeepsTheStrongAnchorAtTheLiftPillar` tetap lulus).
2. Tidak ada jejak jam atau koordinat asli yang tertinggal di fixture, tes, atau dokumen (cek pencarian teks atas pola jam dan koordinat asli di berkas yang diizinkan; polanya tidak ditulis di repo).
3. Offset yang sama dipakai untuk kedua fixture, supaya perbandingan antarfixture (bila ada di masa depan) tetap konsisten.

---

### Task 1: Tes relatif, fixture anonim, dokumen tanpa koordinat

**Files:**
- Modify: `web/lib/navcore/guard.test.ts` (tes `fieldReplay2237KeepsTheStrongAnchorAtTheLiftPillar`), `web/lib/navcore/fixtures/field-2026-12-05-2201.json`, `web/lib/navcore/fixtures/field-2026-12-05-2237.json`, `docs/plans/2026-12-05-penyelarasan-stabil-web.md` (bagian "Bukti yang mendasari rencana" baris 15 dan Task 1 Step 2 baris 49)

**Interfaces:**
- Tidak ada interface kode baru.

- [ ] **Step 1: Ubah tes menjadi relatif.** Di `fieldReplay2237KeepsTheStrongAnchorAtTheLiftPillar`, ganti tiga pernyataan angka absolut (yaw dan translasi absolut anchor) dengan pernyataan relatif terhadap `applied` hasil fix pertama (`results[0].applied`): `yawDiffDeg(last.yawDeg, first.yawDeg) <= 2`, dan selisih translasi indeks 0 dan 2 masing-masing `<= 0.3`. Pernyataan lain (tanpa `confirmed`, ada `same_view`) tidak diubah.
- [ ] **Step 2:** `node --test lib/navcore/guard.test.ts` (dari `web/`) → PASS dengan fixture lama (pernyataan relatif setara, dibuktikan sebelum fixture diubah).
- [ ] **Step 3: Tambah tes gagal** `fieldFixturesStartAtTheAnonymousEpoch` di `web/lib/navcore/replay.test.ts`: untuk kedua fixture, jam entri pertama sama dengan `"2000-01-01T00:00:00.000Z"`. Jalankan `node --test lib/navcore/replay.test.ts` → FAIL.
- [ ] **Step 4:** Catat keluaran `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` dan `node scripts/replay-logs.ts` untuk fixture `2201` (sebagai log) sebelum diubah, sebagai pembanding.
- [ ] **Step 5:** Ubah kedua fixture dengan skrip sekali pakai di luar worktree sesuai Global Constraints. Pertahankan format JSON (indentasi 2, CRLF).
- [ ] **Step 6:** Di `docs/plans/2026-12-05-penyelarasan-stabil-web.md`, ganti koordinat absolut alignment A dan B (baris 15) dengan uraian relatif (yaw selisih sekitar 4,8 derajat, jarak sekitar 3,9 m, inlier tetap disebut), dan ganti angka absolut di Task 1 Step 2 (baris 49: yaw dan translasi absolut) dengan uraian pernyataan relatif yang sekarang dipakai tes. Bagian lain tidak diubah.
- [ ] **Step 7:** `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` → semua lulus dan jumlah tes = garis dasar + 1; replay fixture `2201` → metrik sama persis dengan Step 4; pencarian teks Review Focus 2 → nol hasil di berkas yang diizinkan.

### Task 2 (Claude, setelah verifikasi): rapikan riwayat lokal sebelum push

Fixture asli tercatat di commit lokal yang belum pernah di-push (`b6503cc` dan sesudahnya; `origin/feat/web-ar` masih `bae83dc`). Setelah hasil Task 1 diverifikasi, Claude menyusun ulang commit lokal sejak `bae83dc` (reset lunak lalu commit ulang dengan pesan yang sama per kelompok) supaya versi asli fixture tidak ada di riwayat yang di-push. Langkah ini butuh persetujuan Bagus dan tidak dikerjakan agen.
