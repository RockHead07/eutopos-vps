# Batas Waktu Permintaan Lokalisasi /nav/ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permintaan lokalisasi yang macet di jaringan dibatalkan setelah batas waktu, supaya HP segera mengirim frame segar alih-alih menunggu sampai 23 detik.

**Architecture:** `postForm` di `web/lib/navar/session.ts` menggabungkan sinyal batal sesi dengan `AbortSignal.timeout`. Status kegagalan ditentukan fungsi murni di `web/lib/navcore/capture.ts`, dan panel log menampilkan status baru `batas_waktu` secara terpisah dari `galat_permintaan`.

**Tech Stack:** Next.js 16, PlayCanvas 2.23.3, WebXR Chrome Android (mendukung `AbortSignal.any` dan `AbortSignal.timeout`), `node --test`.

**Spec:** tidak ada spec terpisah. Bukti: log server PC lab 5 Des (`localize_request`, dibaca saja) menunjukkan total di server 0,18 sampai 0,70 s, sedangkan permintaan uji 22.01 tiba di server 3,4 s, 23 s, 13 s, dan 10 s setelah meninggalkan proxy laptop. Bolak-balik normal di uji lain 0,4 sampai 1,1 s. Native memakai 15 s (single) dan 30 s (multi) di `VpsClient.cs`. Disetujui Bagus 6 Des ("lanjut task 2").

## Global Constraints

- Berkas CRLF, komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash. Mode ponytail. Tanpa dependensi baru.
- Tidak commit, push, atau PR tanpa perintah Bagus.
- Batas: single 6 000 ms, multi 10 000 ms (multi mengunggah 3 gambar). Lebih ketat dari native karena bolak-balik normal web paling lama 1,1 s; ponytail: nilai tetap, bukan adaptif.

## Review Focus

1. Sesi yang diakhiri pengguna tetap tercatat `sesi_berakhir`, bukan `batas_waktu`, walau keduanya membatalkan permintaan (tes `requestFailureStatusPrefersSessionEnd`).
2. `batas_waktu` tidak menambah hitungan inlier rendah, jadi petunjuk cahaya tidak muncul karena jaringan (sudah dijamin `nextLowInlierStreak`; tes `lowInlierStreakIgnoresTimeouts`).
3. Setelah batas waktu, jeda pengambilan berikutnya kembali ke 3 s, seperti kegagalan lain (alur `finally` yang ada; dicek lewat baca kode di review).

---

### Task 1: Batas waktu dan status `batas_waktu`

**Files:**
- Modify: `web/lib/navcore/capture.ts`, `web/lib/navcore/capture.test.ts`, `web/lib/navcore/logview.ts`, `web/lib/navcore/logview.test.ts`, `web/lib/navar/session.ts`

**Interfaces:**
- Produces:
  - `LOCALIZE_TIMEOUT_MS = { single: 6000, multi: 10000 }` di `capture.ts`.
  - `requestFailureStatus(sessionEnded: boolean, timedOut: boolean): "sesi_berakhir" | "batas_waktu" | "galat_permintaan"`.
  - `postForm(url, form, run, timeoutMs)` memakai `AbortSignal.any([run.abort.signal, AbortSignal.timeout(timeoutMs)])`; catch di `localize` dan `localizeMulti` memakai `requestFailureStatus(run.abort.signal.aborted, timeoutSignal.aborted)`.
  - Panel log: status `batas_waktu` bernada `bad` dengan teks `batas waktu habis`; catatan HUD "Server tidak menjawab dalam batas waktu. Mencoba frame baru."

- [ ] **Step 1: Tes gagal**:
  - `requestFailureStatusPrefersSessionEnd`: `(true, true)` → `"sesi_berakhir"`; `(false, true)` → `"batas_waktu"`; `(false, false)` → `"galat_permintaan"`.
  - `localizeTimeoutsAreTighterThanNative`: `LOCALIZE_TIMEOUT_MS.single === 6000`, `.multi === 10000`.
  - `lowInlierStreakIgnoresTimeouts`: `nextLowInlierStreak(2, "batas_waktu", null) === 2`.
  - `timeoutLineIsBad`: `formatLogEntry({time, mode: "single", status: "batas_waktu", latencyMs: 6000}, T0)` bernada `bad` dan memuat `batas waktu habis`.
- [ ] **Step 2:** `node --test lib/navcore/capture.test.ts lib/navcore/logview.test.ts` → FAIL.
- [ ] **Step 3:** Implementasi sesuai Interfaces.
- [ ] **Step 4:** `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs`, `npx next build` → semua lulus.
- [ ] **Step 5:** Bukti langsung tanpa HP: jalankan `node` kecil yang memanggil `fetch` dengan `AbortSignal.any([new AbortController().signal, AbortSignal.timeout(200)])` ke server lokal yang sengaja tidak menjawab, dan pastikan `timeoutSignal.aborted === true` di catch (membuktikan cara mendeteksi batas waktu yang dipakai `postForm`).
