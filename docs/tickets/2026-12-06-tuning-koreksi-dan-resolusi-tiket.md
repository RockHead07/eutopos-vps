# Brief serah terima: tuning koreksi dan resolusi /nav/ (Task 1 sampai 3)

Ditulis 2026-12-06 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR.

---

## C. Context (konteks)

`/nav/` adalah halaman navigasi AR WebXR di dashboard eutopos (Next.js 16 ekspor statis, PlayCanvas 2.23.3, Chrome
Android). HP melokalisasi lewat VPS, penjaga lompatan (`web/lib/navcore/guard.ts`) memutuskan koreksi, lalu pin dan
chevron digambar di kerangka gedung. Uji lapangan Bagus 6 Des 2026 menunjukkan navigasi sudah stabil (tanpa lompatan
salah), dengan dua sisa masalah:

1. **Tampilan AR buram.** PlayCanvas bawaan menggambar framebuffer XR pada resolusi CSS: 360x812 di layar 1080x2436.
   `?fb=native` (720x1624) dinilai Bagus lebih baik dengan FPS 27 sampai 30. Gambar kamera Chrome 851x1920 dan tidak
   berubah dengan atau tanpa kedalaman, jadi itu plafon WebXR.
2. **Pin terlambat dikoreksi.** Setelah anchor stabil, koreksi dijadwalkan tiap 15 s. Setelah tracking WebXR meloncat
   (18,2 s), koreksi berikutnya baru datang 4 sampai 11 s kemudian dengan geser 0,38 sampai 0,84 m. Setelah koreksi besar
   pun jadwal tetap 15 s.

Worktree: `D:/wt/web-ar`, cabang `feat/web-ar`, HEAD `0de4b57`, working tree bersih. Semua perintah dijalankan dari
`D:/wt/web-ar/web` kecuali disebut lain.

Dokumen yang mengikat:
- **Rencana:** `docs/plans/2026-12-06-tuning-koreksi-dan-resolusi.md` (bukti, Global Constraints, Review Focus, Task 1
  sampai 3, nilai dan tes persis). Rencana menang atas brief ini.
- Rujukan hanya baca: `web/lib/navar/session.ts` (fungsi `onFrame`, `localize`, `applyGuard`), `web/lib/navcore/guard.ts`,
  `web/lib/navcore/capture.ts`, tes yang ada, `docs/research/2026-12-06-bangku-replay.md` (tabel baseline replay).

## O. Objective (tujuan)

Kerjakan Task 1, 2, dan 3 dari rencana:
1. `framebufferPixelRatio`: default `min(dpr, 2)`, `?fb=css` perilaku lama, `?fb=full` sampai 3.
2. `nextCaptureAfterTrackingJump` + `Run.lastCaptureMs`, dipanggil di cabang loncatan tracking `onFrame`.
3. `correctionIntervalMs` tetap cepat bila `jumpM > 0.3` (`DRIFT_FAST_M`).

Semua tes rencana ditulis dulu dan terlihat gagal, lalu lulus; tes lama lulus tanpa diubah (kecuali satu tes yang
rencana ganti secara eksplisit di Task 1); `tsc`, `node --test`, dan `next build` lulus; angka replay sama dengan baseline.

## S. Style (gaya kerja)

- **Superpowers.** Jalankan rencana dengan `superpowers:executing-plans` (ledger di `.superpowers/sdd/`, satu baris per
  task, setiap penyimpangan dicatat sebagai `Ruling:`), `superpowers:test-driven-development` di setiap langkah (tulis tes,
  jalankan, lihat GAGAL dengan alasan yang benar, baru implementasi), dan `superpowers:verification-before-completion`
  sebelum mengklaim apa pun selesai. Tes gagal yang tidak dimengerti: `superpowers:systematic-debugging`, jangan menambal
  gejala. Langkah commit di rencana **dilewati** (lihat Batas).
- **Ponytail.** Mode lazy senior dev: baca dulu alur nyata di `session.ts`, lalu pakai ulang yang sudah ada
  (`FAST_INTERVAL_MS`, `STABLE_INTERVAL_MS`, `STABLE_FIXES`, `isTrackingJump`, pola tes yang ada). Tanpa abstraksi, berkas,
  atau dependensi baru di luar yang diminta rencana. Diff sekecil mungkin yang tetap benar. Jalan pintas yang disengaja
  diberi komentar `ponytail:` beserta batas dan jalur perbaikannya. Jalankan `ponytail-review` atas diff sebelum menulis
  laporan dan catat temuannya.
- Garis dasar sebelum mulai: `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` (catat jumlah lulus, saat ini
  171) dan SHA-256 berkas yang akan diubah.
- Berkas teks tetap CRLF (cek dengan Python `open(p,'rb').read().count(b'\r\n')`, jangan `sed -i` yang bisa membuang CR),
  komentar bahasa Indonesia, identifier Inggris, tanpa em dash (cek `chr(0x2014)`).

## T. Tone (nada)

Lugas dan jujur. Pisahkan "diuji otomatis", "dibuktikan dengan menjalankan" (build, replay), dan "belum dibuktikan (perlu
HP)". Perilaku di HP (ketajaman, FPS, waktu koreksi nyata) **tidak bisa** kamu buktikan; jangan menulis seolah sudah.
Laporan bahasa Indonesia, istilah teknis Inggris.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim: diff penuh, SHA-256 terhadap garis dasar, tes, build, replay, lalu Bagus menguji
di HP lantai 10. Bagus yang memutuskan commit.

## R. Response (format keluaran)

Tulis `D:/wt/web-ar/LAPORAN-TUNING-KOREKSI.md` (jangan di-commit) berisi:
1. Garis dasar: jumlah tes lulus dan SHA-256 berkas sebelum diubah.
2. Per task: berkas diubah, nama tes baru, kutipan baris hasil saat GAGAL dan saat LULUS, rulings beserta alasannya.
3. Hasil akhir: `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` (jumlah lulus),
   baris akhir `npx next build`.
4. Replay: keluaran `node scripts/replay-logs.ts` untuk empat log penyetelan (path di bawah), dibandingkan dengan tabel
   baseline.
5. Temuan `ponytail-review` dan review akhir executing-plans: mana yang diperbaiki, mana yang ditunda.
6. Pemeriksaan CRLF dan em dash per berkas yang diubah; SHA-256 sesudah; `git status --short`.
7. Draf pesan commit (`feat(web): ...`, **tanpa atribusi AI apa pun**) dan daftar yang belum dibuktikan.

Log penyetelan untuk replay (hanya baca, di luar repo):
- `D:/spike-lapangan/webxr-isolasi-2026-12-05/uji-v4-1222/spike-log.json`
- `D:/spike-lapangan/webxr-isolasi-2026-12-05/uji-v5/spike-log.json`
- `D:/spike-lapangan/webxr-isolasi-2026-12-05/nav-ar-log-2202.json`
- `D:/spike-lapangan/webxr-isolasi-2026-12-05/nav-ar-log-2239.json`

Jangan menjalankan replay pada `uji-v6` atau `uji-v7` (data tahan).

## Batas

- **Jangan commit, push, PR, atau merge.** Tetap di `D:/wt/web-ar`. Jangan menyentuh checkout atau worktree lain.
- Jangan menjalankan `adb`, membuka HP, memanggil server eutopos, atau menjalankan proxy uji `spike-webxr/proxy.mjs`.
- Jangan membaca, menyalin, atau mencetak berkas token atau rahasia apa pun (misalnya `vps-token.local.json`, `.env`).
- Berkas yang boleh diubah: `web/lib/navcore/capture.ts`, `web/lib/navcore/capture.test.ts`, `web/lib/navcore/guard.ts`,
  `web/lib/navcore/guard.test.ts`, `web/lib/navar/session.ts`. Keluaran yang boleh dibuat dan tidak di-commit:
  `web/out/` dan `web/.next/` (hasil build), `.superpowers/` (ledger), `LAPORAN-TUNING-KOREKSI.md`.
  Perlu berkas lain? Berhenti dan tulis alasannya di laporan.
- Jangan mengubah atau melemahkan tes lama selain penggantian yang disebut rencana Task 1. Jangan mengubah `package.json`,
  lockfile, `spike-webxr/`, atau `node_modules/`.
- Jangan menghapus rencana, laporan riset, atau brief ini.

## Kriteria selesai

- Task 1 sampai 3 selesai sesuai rencana; semua tes baru pernah terlihat GAGAL lalu LULUS.
- `tsc` bersih, seluruh tes lulus (garis dasar 171 + tes baru), `next build` lulus.
- Replay empat log penyetelan sama persis dengan baseline.
- Hanya lima berkas yang diizinkan berubah; CRLF utuh; tanpa em dash.
- Laporan lengkap sesuai bagian R.

## Perintah peluncuran (dijalankan Bagus, pilih salah satu)

Codex:

```powershell
Get-Content -Raw "D:\wt\web-ar\docs\tickets\2026-12-06-tuning-koreksi-dan-resolusi-tiket.md" | codex exec -s workspace-write -C "D:\wt\web-ar" -o "D:\wt\web-ar\LAPORAN-TUNING-KOREKSI-codex.md" -
```

Antigravity (`agy`) atau agen lain: buka sesi dengan direktori kerja `D:\wt\web-ar`, lalu tempel seluruh isi berkas ini
sebagai prompt.
