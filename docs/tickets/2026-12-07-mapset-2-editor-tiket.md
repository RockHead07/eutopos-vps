# Brief serah terima: MapSet Rencana 2, editor MapSet di dashboard (Task 1 sampai 10)

Ditulis 2026-12-07 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR.

---

## C. Context (konteks)

eutopos adalah layanan VPS (lokalisasi visual dalam gedung) dengan dashboard Next.js. MapSet menyatukan beberapa area
(lantai) dalam satu kerangka M: area induk terkunci sebagai M, anggota lain punya pose 4-DoF terhadapnya, pose
diusulkan oleh registrasi otomatis lalu diterapkan admin, dan penghubung (tangga, lift) menyambung area jalan
antarlantai. Server dan API-nya sudah lengkap di `main` (PR #139 dan #140). Yang belum ada adalah tampilan untuk
admin. Rencana 2 membangun editor MapSet di dashboard dengan memakai ulang kerangka editor 3D area.

Worktree: `D:/wt/mapset-editor`, cabang `feat/mapset-editor`, HEAD `2b67adc` (`main`), working tree bersih. Semua
perintah dijalankan dari `D:/wt/mapset-editor` (perintah web dari `D:/wt/mapset-editor/web`).

Dokumen yang mengikat (baca saja, jangan diubah, belum ada di cabangmu):
- **Rencana:** `D:/wt/mapset-2/docs/plans/2026-12-07-mapset-2-editor.md`. Berisi Global Constraints, Keputusan
  perencana, Review Focus, dan Task 1 sampai 10 dengan nama, signature, tipe, dan tes persis. Rencana menang atas
  brief ini.
- **Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` di cabangmu (bagian 5, 6, 8, 9, 18). Spec menang
  atas rencana bila keduanya bertentangan. Catat sebagai `Ruling:`.

Rujukan hanya baca untuk pola, wajib dibaca sebelum menulis kode:
- `server/mapset_api.py`, `server/mapset.py` (bentuk respons persis)
- `web/app/area/page.tsx` (rute `?id=`, `Suspense`, `canEdit`)
- `web/components/editor3d/EditorWorkspace.tsx`, `Hierarchy.tsx`, `Inspector.tsx`, `ProblemsPanel.tsx`,
  `PublishDialog.tsx` (dialog), `editor3d/ui/*`
- `web/components/editor3d/Viewport.tsx` (kamera, picker `pc.Picker`, gizmo `TranslateGizmo`/`RotateGizmo`,
  `applyTransform`, `transformPatch`, pembersihan saat unmount)
- `web/components/editor3d/Editor3D.tsx` (memuat mesh dengan progres dan cache sha)
- `web/lib/api.ts` (`call`, `post`, `navApi`, `areaApi`), `web/lib/splatAxes.ts`, `web/lib/walkable.ts`,
  `web/lib/links.ts`, `web/lib/i18n/*` (termasuk `i18n.test.ts`), `web/app/maps/page.tsx` (pola galat)

## O. Objective (tujuan)

Kerjakan Task 1 sampai 10 berurutan, persis seperti rencana. Ringkasnya:

1. Server: `applied_at` di riwayat pose dan `GET /api/areas/{area_id}/map-set`
2. `web/lib/mapset/pose.ts`
3. `web/lib/mapset/status.ts`, `web/lib/mapset/links.ts`, tipe dan `mapsetApi` di `web/lib/api.ts`
4. Halaman daftar `/mapsets/` dan entri navigasi
5. Editor `/mapset/?id=`: kerangka, viewport banyak lantai, Hierarchy
6. Gizmo 4-DoF dan Inspector anggota
7. Registrasi, ganti versi, dan laporan mutu
8. Penghubung dan panel Masalah
9. Pita MapSet di editor area
10. Verifikasi akhir

Selesai berarti:
- Task 1 sampai 3: setiap tes rencana ditulis dulu dan terlihat GAGAL dengan alasan yang benar, lalu LULUS.
- Task 4 sampai 9 (UI): `npx tsc --noEmit`, `npm run build`, dan tes `node --test` yang disebut di langkah
  verifikasi tiap task lulus. Logika baru yang bisa diuji tanpa browser ditaruh di `web/lib/mapset/` dan diberi tes,
  bukan disembunyikan di komponen.
- Tes lama lulus tanpa diubah. Satu-satunya pengecualian: entri tambahan di `sharedLabels` pada
  `web/lib/i18n/i18n.test.ts` untuk label teknis yang memang sama di kedua bahasa (misalnya simbol sumbu). Setiap
  tambahan dicatat sebagai `Ruling:`. Kalau tes lain harus berubah, berhenti dan laporkan.
- Akhir: `uv run pytest -q`, `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, dan dari `web/`:
  `node --test lib/*.test.ts lib/**/*.test.ts`, `npx tsc --noEmit`, `npm run build`, semuanya lulus.

Di luar cakupan:
- Uji rute lintas lantai di editor, layanan multi-peta, endpoint v2, klien `/nav/` (Rencana 3 dan 4).
- Mengubah `web/components/editor3d/Viewport.tsx`. Viewport MapSet dibuat terpisah (rencana, Architecture).
- `Editor3D.tsx` hanya boleh mendapat satu prop opsional dan satu elemen pita (Task 9).

## S. Style (gaya kerja)

- **Superpowers.**
  - Jalankan rencana dengan `superpowers:executing-plans`. Ledger di `.superpowers/sdd/`, satu baris per task, setiap
    penyimpangan dicatat sebagai `Ruling: <keputusan>, <alasan>, <biaya bila salah>`.
  - `superpowers:test-driven-development` untuk Task 1 sampai 3 dan untuk setiap fungsi murni baru di task UI.
  - `superpowers:verification-before-completion` sebelum klaim apa pun. `superpowers:systematic-debugging` untuk galat
    yang tidak dimengerti, jangan menambal gejala.
  - Review akhir seluruh cabang sesuai executing-plans. Review Focus rencana diperiksa satu per satu.
- **Ponytail.** Mode lazy senior dev:
  - Baca dulu kode rujukan di atas, lalu pakai ulang yang sudah ada (`EditorWorkspace`, `editor3d/ui`, `AxisField`,
    `TreeRow`, `Foldout`, `IconButton`, `EditorCameraControls`, `readWithProgress`, `glbTriangles`,
    `buildingToPlayCanvas`, `decodeBits`, `cellOn`, `usePoll`, pola dialog dan galat yang ada).
  - Tanpa dependensi baru. Tanpa abstraksi di luar yang diminta rencana. Diff sekecil mungkin yang tetap benar.
  - Jalan pintas yang disengaja diberi komentar `ponytail:` beserta batas dan jalur perbaikannya.
  - Jalankan `ponytail-review` atas diff sebelum menulis laporan dan catat temuannya.
- **Lingkungan.**
  - Jalankan `uv sync --locked` di akar worktree dan `npm ci` di `web/`, masing-masing sekali. Kalau salah satunya
    gagal karena jaringan atau sandbox, berhenti dan laporkan perintah serta pesannya. Jangan memasang paket dengan
    cara lain, dan jangan menyalin atau menautkan `node_modules` dari checkout lain.
  - Untuk pytest, pakai cara yang sama dengan laporan MapSet sebelumnya: `PYTHONPATH` ke
    `D:/Dev/Projects/eutopos-vps/.venv/Lib/site-packages` dan
    `D:/Dev/Projects/eutopos-vps/third_party/Hierarchical-Localization`, serta Git Bash di awal `PATH` hanya untuk
    proses tes.
- **Garis dasar sebelum mulai.** Catat ringkasan `uv run pytest -q`, `node --test lib/*.test.ts lib/**/*.test.ts`,
  `npx tsc --noEmit`, dan `npm run build`. Kalau ada yang sudah gagal sebelum kamu menyentuh apa pun, catat namanya
  dan jangan diperbaiki.
- **Commit.** Commit lokal satu per task di `feat/mapset-editor`, dengan pesan dari langkah commit rencana. Tanpa
  atribusi AI apa pun. Jangan push, jangan buat PR, jangan rebase, jangan ubah cabang lain.
- **Berkas teks.**
  - CRLF untuk semua berkas yang diubah atau dibuat (cek `open(p,'rb').read().count(b'\r\n')`, jangan pakai
    `sed -i`).
  - Komentar bahasa Indonesia, identifier bahasa Inggris. Teks UI lewat i18n, dengan kunci `editor3d.mapset.*` untuk
    editor dan `mapsets.*` untuk halaman daftar, isi `en.ts` dan `id.ts` bersamaan.
  - Tanpa em dash (cek `chr(0x2014)`), termasuk di teks UI berbahasa Indonesia.
- **Repo publik.** Jangan menaruh data gedung, nama area nyata, foto, log lapangan, alamat internal, token, atau path
  lokal pribadi di kode, tes, maupun fixture. Data tes dibuat sintetis.
- **Batas.**
  - Jangan menyentuh `deploy/`, `spike/`, `server/migrations/`, `web/spike-webxr/`, `web/app/nav/`, dan berkas `.env`
    apa pun.
  - Jangan menjalankan `docker compose config`. Jangan menghubungi server lab atau layanan produksi.
  - Jangan menjalankan server dev untuk uji browser. Pemeriksaan browser dikerjakan Claude setelah serah terima.

## T. Tone (nada)

Lugas dan jujur. Pisahkan tiga tingkat bukti:
- **diuji otomatis**: pytest dan `node --test`
- **dibuktikan kompilasi**: `tsc` dan `npm run build`
- **belum dibuktikan**: perilaku di browser (gizmo, picker, viewport, alur klik), registrasi pada data lapangan

UI yang hanya lulus kompilasi tidak boleh ditulis seolah sudah berjalan. Laporan berbahasa Indonesia, istilah teknis
boleh Inggris.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim: diff penuh per commit, tes lama terhadap commit `2b67adc`, menjalankan tes,
ruff, `tsc`, dan build sendiri, membaca ledger Ruling, lalu memeriksa editor di browser pada server dev lokal. Setelah
itu Bagus memutuskan push dan PR.

## R. Response (format keluaran)

Tulis `D:/wt/mapset-editor/LAPORAN-MAPSET-2.md`. Berkas ini jangan di-commit. Isinya:

1. **Garis dasar:** `uv sync`, `npm ci`, dan ringkasan keempat perintah garis dasar.
2. **Per task:**
   - commit (hash pendek) dan berkas yang diubah atau dibuat
   - untuk Task 1 sampai 3 dan fungsi murni baru: nama tes dengan kutipan baris hasil GAGAL dan LULUS
   - untuk task UI: hasil `tsc` dan `build`, serta daftar perilaku rencana yang diimplementasikan dan yang tidak
   - `Ruling:` beserta alasan dan biayanya bila salah
3. **Hasil akhir:** semua perintah di "Selesai berarti" beserta baris ringkasannya.
4. **Review Focus:** untuk tiap butir di rencana, di mana ditangani dan tes mana yang menjaganya.
5. **Temuan:** hasil `ponytail-review` dan review akhir. Mana yang diperbaiki, mana yang ditunda.
6. **Pemeriksaan berkas:** CRLF dan em dash per berkas yang diubah atau dibuat, `git status --short`, dan
   `git log --oneline 2b67adc..HEAD`.
7. **Panduan uji browser untuk Claude:** rute, urutan klik, dan hal yang perlu dilihat untuk tiap task UI.
8. **Belum dibuktikan:** daftar dan saran langkah verifikasi.
