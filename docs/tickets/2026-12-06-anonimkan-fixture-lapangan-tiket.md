# Brief serah terima: anonimkan fixture lapangan (Task 1)

Ditulis 2026-12-06 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR.

---

## C. Context (konteks)

Cabang `feat/web-ar` akan diajukan sebagai PR ke `main` di repo `eutopos-vps` yang **publik**. Template PR repo
mensyaratkan tidak ada data gedung, foto, atau log lapangan yang ditambahkan. Dua fixture tes adalah potongan log uji
lapangan: `web/lib/navcore/fixtures/field-2026-12-05-2201.json` dan `field-2026-12-05-2237.json`. Isinya jam uji dan
alignment dalam koordinat gedung asli. Fixture itu dipakai tes replay penting (membuktikan lompatan salah 3,9 m tidak
terulang), jadi tidak dihapus, melainkan dianonimkan: jam menjadi relatif, dan semua translasi digeser satu offset tetap.
Keputusan penjaga tidak berubah karena hanya selisih antaralignment yang dihitung.

Worktree: `D:/wt/web-ar`, cabang `feat/web-ar`, HEAD `a8c92cb`. Perintah dijalankan dari `D:/wt/web-ar/web` kecuali
disebut lain.

Dokumen yang mengikat:
- **Rencana:** `docs/plans/2026-12-06-anonimkan-fixture-lapangan.md` (Global Constraints, Review Focus, Task 1). Rencana
  menang atas brief ini. **Task 2 rencana dikerjakan Claude, bukan kamu.**
- Rujukan hanya baca: `web/lib/navcore/guard.ts` (`cameraGapM` lewat `createJumpGuard`), `web/lib/navcore/replay.ts`,
  `web/lib/navcore/replay.test.ts`, `web/lib/navcore/frame.ts` (`yawDiffDeg`).

## O. Objective (tujuan)

Kerjakan Task 1 rencana: tes `fieldReplay2237KeepsTheStrongAnchorAtTheLiftPillar` menjadi relatif, tes baru
`fieldFixturesStartAtTheAnonymousEpoch`, kedua fixture dianonimkan sesuai Global Constraints, dan koordinat absolut di
`docs/plans/2026-12-05-penyelarasan-stabil-web.md` (baris 15 dan 49) diganti uraian relatif. Seluruh tes lulus dan metrik replay identik.

## S. Style (gaya kerja)

- **Superpowers.** Jalankan rencana dengan `superpowers:executing-plans` (ledger di `.superpowers/sdd/`, penyimpangan
  dicatat sebagai `Ruling:`), `superpowers:test-driven-development` (tes baru harus terlihat GAGAL sebelum fixture diubah;
  tes yang dibuat relatif harus terbukti LULUS dengan fixture lama dulu), dan `superpowers:verification-before-completion`.
  Lakukan review akhir executing-plans. Langkah commit dilewati.
- **Ponytail.** Diff sekecil mungkin. Skrip anonimisasi cukup beberapa baris Python, dijalankan dari **luar** worktree
  (misalnya folder sementara sistem), lalu dihapus. Tanpa abstraksi atau berkas tambahan di repo. Jalankan
  `ponytail-review` atas diff sebelum laporan.
- Garis dasar: `node --test lib/navcore/*.test.ts spike-webxr/*.test.mjs` (saat ini 180 lulus) dan SHA-256 berkas yang
  akan diubah.
- Berkas teks CRLF (cek dengan Python `open(p,'rb').read().count(b'\r\n')`), tanpa em dash (cek `chr(0x2014)`).

## T. Tone (nada)

Lugas dan jujur. Sebut persis apa yang dijalankan dan hasilnya. Jangan menulis offset `dx`/`dz` di berkas mana pun di repo.

## A. Audience (pembaca)

Claude memverifikasi ulang (diff penuh, SHA-256, tes, replay, pencarian jejak data asli), lalu merapikan riwayat lokal
sebelum push. Bagus yang memutuskan push dan PR.

## R. Response (format keluaran)

Tulis `D:/wt/web-ar/LAPORAN-ANONIM.md` (jangan di-commit) berisi:
1. Garis dasar: jumlah tes lulus dan SHA-256 sebelum.
2. Bukti Step 2 (tes relatif lulus dengan fixture lama), Step 3 (tes baru GAGAL lalu LULUS), kutipan baris hasilnya.
3. Nilai `dx` dan `dz` yang dipakai (hanya di laporan ini).
4. Metrik replay fixture `2201` sebelum dan sesudah (harus identik), dan hasil `node --test` akhir.
5. Hasil pencarian teks Review Focus 2 (harus nol).
6. Temuan `ponytail-review` dan review akhir; rulings.
7. CRLF dan em dash per berkas; SHA-256 sesudah; `git status --short`.

## Batas

- **Jangan commit, push, PR, merge, rebase, atau reset.** Jangan mengubah riwayat git. Tetap di `D:/wt/web-ar`.
- Jangan menjalankan `adb`, membuka HP, memanggil server, atau menjalankan proxy uji.
- Jangan membaca atau mencetak berkas token atau rahasia apa pun.
- Jangan membaca atau menyalin apa pun dari `D:/spike-lapangan/` (log mentah tidak boleh masuk repo).
- Berkas yang boleh diubah: `web/lib/navcore/fixtures/field-2026-12-05-2201.json`,
  `web/lib/navcore/fixtures/field-2026-12-05-2237.json`, `web/lib/navcore/guard.test.ts`, `web/lib/navcore/replay.test.ts`,
  `docs/plans/2026-12-05-penyelarasan-stabil-web.md`. Keluaran tidak di-commit: `.superpowers/`, `LAPORAN-ANONIM.md`.
  Perlu berkas lain? Berhenti dan tulis alasannya di laporan.
- Jangan melemahkan tes lain. Satu-satunya tes lama yang diubah adalah tiga pernyataan angka absolut yang disebut
  rencana.

## Kriteria selesai

- Tes relatif terbukti lulus dengan fixture lama; tes baru terbukti gagal lalu lulus.
- 181 tes lulus, `tsc` bersih, metrik replay `2201` identik.
- Tidak ada jam atau koordinat asli di berkas yang diizinkan; offset tidak tertulis di repo.
- Hanya lima berkas yang diizinkan berubah; CRLF utuh; tanpa em dash. Laporan lengkap.

## Perintah peluncuran (dijalankan Bagus, pilih salah satu)

Codex:

```powershell
Get-Content -Raw "D:\wt\web-ar\docs\tickets\2026-12-06-anonimkan-fixture-lapangan-tiket.md" | codex exec -s workspace-write -C "D:\wt\web-ar" -o "D:\wt\web-ar\LAPORAN-ANONIM-codex.md" -
```

Antigravity (`agy`) atau agen lain: buka sesi dengan direktori kerja `D:\wt\web-ar`, lalu tempel seluruh isi berkas ini
sebagai prompt.
