# Brief serah terima: rasio framebuffer berangka dan pelacak macet /nav/ (Task 1 dan 2)

Ditulis 2026-12-06 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR.

---

## C. Context (konteks)

`/nav/` adalah halaman navigasi AR WebXR di dashboard eutopos (Next.js 16 ekspor statis, PlayCanvas 2.23.3, Chrome
Android). Uji HP Bagus 6 Des 2026 malam:

1. Framebuffer bawaan 2x (720x1624) tajam dengan FPS 29 sampai 30. `?fb=full` (3x, 1080x2436) paling tajam, tetapi FPS
   turun ke 9 sampai 20, frame lambat sampai 133 per jeda, dan readback kamera melambat dari 33 ke 63 ms. Perlu cara
   menguji titik tengah seperti 2,5.
2. Di sesi 2x ada satu frame macet 1 463 ms tepat setelah fix pertama diterima. Penyebabnya belum terbukti. Penghitung
   kompilasi shader PlayCanvas tidak terisi di build rilis, jadi perlu pengukur sendiri di titik yang dicurigai.

Worktree: `D:/wt/web-ar`, cabang `feat/web-ar`, HEAD `27d0702`, working tree bersih. Perintah dijalankan dari
`D:/wt/web-ar/web` kecuali disebut lain.

Dokumen yang mengikat:
- **Rencana:** `docs/plans/2026-12-06-fb-angka-dan-pelacak-macet.md` (bukti, Global Constraints, Review Focus, Task 1 dan
  2, nama, nilai, label, dan tes persis). Rencana menang atas brief ini.
- Rujukan hanya baca: `web/lib/navar/session.ts` (fungsi `onFrame`, `captureFrame`, `placeMarkers`, `applyGuard`,
  `updateChevrons`, `renderTick`), `web/lib/navcore/logview.ts`, `web/lib/navcore/capture.ts`, tes yang ada,
  `docs/research/2026-12-06-bangku-replay.md` (tabel baseline replay).

## O. Objective (tujuan)

1. `framebufferPixelRatio` menerima `?fb=<angka 1..3, maks 2 desimal>`; nilai tidak sah memakai bawaan 2.
2. `web/lib/navcore/hitch.ts` baru (`createWorkTimer`, konstanta), dipakai di sembilan titik berlabel di `session.ts`,
   entri log `macet` untuk frame di atas 500 ms, dan barisnya di panel log.

Semua tes rencana ditulis dulu dan terlihat gagal, lalu lulus; tes lama lulus tanpa diubah; `tsc`, `node --test`,
`next build` lulus; replay sama dengan baseline.

## S. Style (gaya kerja)

- **Superpowers.** Jalankan rencana dengan `superpowers:executing-plans` (ledger di `.superpowers/sdd/`, satu baris per
  task, setiap penyimpangan dicatat sebagai `Ruling:`), `superpowers:test-driven-development` di setiap langkah (tulis tes,
  jalankan, lihat GAGAL dengan alasan yang benar, baru implementasi), `superpowers:verification-before-completion` sebelum
  mengklaim selesai, dan `superpowers:systematic-debugging` untuk tes gagal yang tidak dimengerti. Lakukan review akhir
  executing-plans. Langkah commit di rencana **dilewati** (lihat Batas).
- **Ponytail.** Mode lazy senior dev: baca alur nyata `session.ts` dulu, pakai ulang yang ada, tanpa abstraksi, berkas,
  atau dependensi di luar yang diminta rencana. Pembungkusan `work.measure` harus sesempit mungkin dan tidak mengubah
  perilaku (dipanggil sekali, nilai balik dan galat sama). Jalan pintas yang disengaja diberi komentar `ponytail:`.
  Jalankan `ponytail-review` atas diff sebelum menulis laporan dan catat temuannya.
- Garis dasar sebelum mulai: `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` (catat jumlah lulus, saat ini
  174) dan SHA-256 berkas yang akan diubah.
- Berkas teks CRLF (cek dengan Python `open(p,'rb').read().count(b'\r\n')`, jangan `sed -i`), komentar bahasa Indonesia,
  identifier Inggris, tanpa em dash (cek `chr(0x2014)`).

## T. Tone (nada)

Lugas dan jujur. Pisahkan "diuji otomatis", "dibuktikan dengan menjalankan" (build, replay), dan "belum dibuktikan (perlu
HP)". FPS, ketajaman `?fb=2.5`, dan isi entri `macet` di HP **tidak bisa** kamu buktikan; jangan menulis seolah sudah.
Laporan bahasa Indonesia, istilah teknis Inggris.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim (diff penuh, SHA-256 terhadap garis dasar, tes, build, replay), lalu Bagus menguji
di HP. Bagus yang memutuskan commit.

## R. Response (format keluaran)

Tulis `D:/wt/web-ar/LAPORAN-FB-MACET.md` (jangan di-commit) berisi:
1. Garis dasar: jumlah tes lulus dan SHA-256 berkas sebelum diubah.
2. Per task: berkas diubah atau dibuat, nama tes baru, kutipan baris hasil saat GAGAL dan saat LULUS, rulings beserta
   alasannya.
3. Daftar titik `work.measure` yang dipasang (label, fungsi, nomor baris) dan bukti bahwa perilakunya tidak berubah.
4. Hasil akhir: `npx tsc --noEmit -p .`, `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` (jumlah lulus), baris
   akhir `npx next build`.
5. Replay empat log penyetelan dibandingkan dengan baseline.
6. Temuan `ponytail-review` dan review akhir executing-plans: mana yang diperbaiki, mana yang ditunda.
7. Pemeriksaan CRLF dan em dash per berkas; SHA-256 sesudah; `git status --short`.
8. Draf pesan commit (`feat(web): ...`, **tanpa atribusi AI apa pun**) dan daftar yang belum dibuktikan.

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
- Berkas yang boleh diubah atau dibuat: `web/lib/navcore/capture.ts`, `web/lib/navcore/capture.test.ts`,
  `web/lib/navcore/hitch.ts` (baru), `web/lib/navcore/hitch.test.ts` (baru), `web/lib/navcore/logview.ts`,
  `web/lib/navcore/logview.test.ts`, `web/lib/navar/session.ts`. Keluaran yang boleh dibuat dan tidak di-commit:
  `web/out/`, `web/.next/`, `.superpowers/`, `LAPORAN-FB-MACET.md`. Perlu berkas lain? Berhenti dan tulis alasannya di
  laporan.
- Jangan mengubah atau melemahkan tes lama. Jangan mengubah `package.json`, lockfile, `spike-webxr/`, atau `node_modules/`.
- Jangan menghapus rencana, laporan riset, atau brief ini.

## Kriteria selesai

- Task 1 dan 2 selesai sesuai rencana; semua tes baru pernah terlihat GAGAL lalu LULUS.
- `tsc` bersih, seluruh tes lulus (garis dasar 174 + tes baru), `next build` lulus.
- Replay empat log penyetelan sama persis dengan baseline.
- Hanya tujuh berkas yang diizinkan berubah atau dibuat; CRLF utuh; tanpa em dash.
- Laporan lengkap sesuai bagian R.

## Perintah peluncuran (dijalankan Bagus, pilih salah satu)

Codex:

```powershell
Get-Content -Raw "D:\wt\web-ar\docs\tickets\2026-12-06-fb-angka-dan-pelacak-macet-tiket.md" | codex exec -s workspace-write -C "D:\wt\web-ar" -o "D:\wt\web-ar\LAPORAN-FB-MACET-codex.md" -
```

Antigravity (`agy`) atau agen lain: buka sesi dengan direktori kerja `D:\wt\web-ar`, lalu tempel seluruh isi berkas ini
sebagai prompt.
