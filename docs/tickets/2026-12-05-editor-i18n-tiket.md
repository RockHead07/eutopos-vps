# Brief serah terima: i18n editor 3D merata, plus audit pendekatan i18n

Ditulis 2026-12-05 untuk agen pelaksana (Codex). Kerangka CO-STAR.

---

## C. Context (konteks)

Dashboard eutopos-vps (Next.js 16, React 19, TypeScript 5.9, PlayCanvas, `node --test` dengan type stripping Node 24)
punya i18n buatan sendiri di `web/lib/i18n/`: `en.ts` adalah sumber kunci (`TranslationKey`), `id.ts` bertipe
`Record<TranslationKey, string>` sehingga kesetaraan kunci dijaga kompiler, `context.tsx` menyediakan `useT()`,
interpolasi `{nama}`, locale default `id`, disimpan di `localStorage` (`eutopos-locale`). Saat ini 987 kunci di tiap
kamus.

Editor 3D (`web/components/editor3d/`, logika di `web/lib/navbake/` dan `web/lib/editorUi.ts`) sebagian besar sudah
memanggil `t()`, tetapi pemilik proyek (Bagus) melihat bahasanya belum merata. Temuan Claude (diperiksa di `origin/main`
`b61f421`, belum lengkap, jadikan titik awal audit):

1. **Istilah campur dalam locale `id`.** `editor3d.ui.undo` = "Urungkan (Ctrl+Z)" tetapi `editor3d.undo` = "Undo";
   `editor3d.move/rotate/scale` = "Move/Rotate/Scale", `editor3d.hierarchy` = "Hierarchy", `editor3d.inspector` =
   "Inspector", sementara panel lain sudah "Lapisan", "Area jalan", "Penghalang otomatis". 29 kunci di seluruh kamus
   bernilai sama persis di `id` dan `en`; sebagian wajar (Status, Model, Mesh), sebagian tidak.
2. **Nama bawaan objek dikunci bahasa Indonesia.** `web/lib/navbake/editorLogic.ts` punya `labels` sendiri ("Tambal
   lantai", "Penghalang", "Zona larangan", "Abaikan serpihan", "Penutup oklusi") untuk `presetObject`, padahal kunci
   `editor3d.preset.*` untuk menu Tambah sudah ada di kamus. Di locale `en` objek baru tetap bernama Indonesia.
3. **Label riwayat (undo) berupa kalimat Indonesia lalu diurai ulang.** `web/lib/navbake/commands.ts` membuat label
   `Tambah ${name}`, `Ubah ${name}`, `Hapus ${name}`, `Ganti nama ${name}`; `Editor3D.tsx` (`historyPrefixes`,
   `historyLabel`) mencocokkan awalan string itu untuk menerjemahkan. Rapuh: mengganti satu kata memutus terjemahan,
   dan nama objek yang kebetulan diawali kata itu ikut terpotong.
4. **Pesan galat mentah.** `Editor3D.tsx` menampilkan `err.message` langsung (`setError`, `setBakeError`,
   `setCheckError`). Sumbernya pesan teknis Inggris dari `bake.ts` ("createHeightfield failed"), `glb.ts` ("not a GLB v2
   file"), atau API, tanpa kalimat yang bisa dipahami pengguna di kedua locale.
5. **Kunci dinamis.** Contoh `t(\`editor3d.issue.${issue.kind}\`)` dan `t(\`editor3d.preset.${kind}\`)`; periksa apakah
   tipe menjamin semua kemungkinan kunci ada.

Aturan proyek yang mengikat (CLAUDE.md repo): istilah teknis tetap bahasa Inggris (mesh, bake, NavMesh, POI, gizmo, grid,
keypoint); satu sesi satu worktree; jangan commit atau push tanpa perintah.

Worktree: `D:/wt/editor-i18n`, cabang `fix/editor-i18n` dari `origin/main` `b61f421`. `npm ci` sudah dijalankan di
`web/`. Garis dasar Claude: 142 tes `node --test` lulus, `tsc --noEmit` bersih, SHA-256 42 berkas lingkup disimpan di
luar repo.

## O. Objective (tujuan)

Dua bagian, berurutan.

**Bagian 1, audit (tulis dulu, sebelum mengubah kode).** Nilai pendekatan i18n dashboard terhadap best practice dari
sumber primer, lalu tulis temuan ke laporan. Minimal periksa:
- struktur kamus dan keamanan tipe kunci, termasuk kunci dinamis dan kunci yang tidak terpakai atau hilang;
- interpolasi, bentuk jamak, format angka, satuan, dan tanggal (apakah lewat `Intl` dan mengikuti locale aktif);
- hidrasi: default `id` saat render statis lalu berganti dari `localStorage` (kedip bahasa? `document.documentElement.lang`?);
- data pengguna versus teks UI (nama objek tersimpan di server; apakah nama bawaan sebaiknya dilokalkan saat dibuat);
- pesan galat (teknis versus untuk pengguna) dan teks aksesibilitas (`aria-label`, `title`);
- cara mencegah regresi (tes penjaga).
Bandingkan dengan dokumentasi resmi pustaka i18n React/Next.js yang umum (misalnya next-intl, react-i18next, FormatJS),
lewat context7 atau situs resminya. Untuk tiap celah tulis: bukti (berkas:baris), dampak ke pengguna, perbaikan minimal,
dan apakah dikerjakan di tiket ini atau ditunda. **Jangan mengganti pustaka i18n** dan jangan menambah dependensi;
rekomendasi besar cukup dicatat.

**Bagian 2, perbaikan editor 3D (lingkup tiket ini).**
- Seluruh teks yang terlihat atau dibacakan di editor 3D mengikuti locale aktif, memakai glosarium di bawah.
- `presetObject` memakai label dari kamus (`editor3d.preset.*`), bukan `labels` sendiri. Nama objek yang sudah tersimpan
  tidak diubah atau dimigrasi.
- Label riwayat disimpan terstruktur (jenis aksi + nama), diterjemahkan saat ditampilkan; `historyPrefixes` hilang.
- Galat yang tampil ke pengguna memakai kalimat dari kamus per lokasi kegagalan (muat mesh, bake, cek rute, simpan,
  terbit), dengan detail teknis tetap terlihat sebagai keterangan kecil atau di konsol.
- Tes penjaga: (a) tiap kunci `editor3d.*` bernilai beda antara `id` dan `en`, kecuali daftar izin yang sama dengan
  glosarium istilah teknis; (b) `presetObject` memakai label yang diberikan; (c) label riwayat terstruktur tetap benar
  untuk nama yang diawali kata aksi; (d) pemetaan galat.

### Glosarium locale `id` (ditetapkan, ubah hanya bila Bagus mengubahnya)

| Kunci / istilah | `id` | `en` |
|---|---|---|
| move, rotate, scale | Pindah, Putar, Skala | Move, Rotate, Scale |
| undo, redo | Urungkan, Ulangi (satu bentuk saja, dengan atau tanpa pintasan, konsisten di semua tempat) | Undo, Redo |
| hierarchy, inspector | Hierarki, Inspektor | Hierarchy, Inspector |
| perspective | Persp | Persp |
| Istilah teknis tetap Inggris di kedua locale | mesh, bake, NavMesh, POI, gizmo, grid, GLB | sama |

## S. Style (gaya kerja)

- **Superpowers.** Mulai dengan `superpowers:brainstorming` hanya untuk menyusun audit (tanpa menunggu persetujuan:
  keputusan desain sudah ada di brief ini), lalu `superpowers:writing-plans` untuk rencana singkat Bagian 2 yang ditulis
  ke `docs/plans/2026-12-05-editor-i18n.md`, lalu `superpowers:executing-plans` dengan
  `superpowers:test-driven-development` di setiap langkah (tes ditulis dan dilihat gagal sebelum implementasi) dan
  `superpowers:verification-before-completion` sebelum mengklaim selesai. Tes gagal yang tidak dimengerti:
  `superpowers:systematic-debugging`, jangan menambal gejala. Langkah commit di rencana **dilewati**; catat SHA-256 berkas
  di ledger sebagai gantinya.
- **Ponytail.** Kerja dengan mode ponytail (lazy senior dev): pakai ulang yang sudah ada (`useT`, kunci
  `editor3d.preset.*`, `formatNumber`, pola tes `node:test` yang ada), tanpa pustaka baru, tanpa abstraksi atau berkas di
  luar kebutuhan, diff sekecil mungkin yang tetap benar. Jalan pintas yang disengaja diberi komentar `ponytail:` beserta
  batas dan jalur perbaikannya. Jalankan `ponytail-review` atas diff sebelum laporan dan catat temuannya. Ponytail tidak
  membatalkan kewajiban brief ini (audit, tes penjaga, glosarium).
- Komentar kode bahasa Indonesia, identifier Inggris. Pertahankan akhir baris berkas yang ada (cek dengan Python
  `b.count(b'\r\n')`, jangan `sed -i`). Tanpa em dash di teks baru (cek `chr(0x2014)`).
- Perintah (dari `web/`):
  - tes: `node --test $(git ls-files 'lib/*.test.ts' 'lib/**/*.test.ts' 'components/**/*.test.ts*' | sort -u)` dan tes
    baru Anda;
  - tipe: `npx tsc --noEmit -p .`;
  - build: `npm run build`.

## T. Tone (nada)

Lugas dan jujur. Pisahkan "diuji otomatis", "diperiksa manual", dan "belum dibuktikan". Audit menyebut sumber untuk tiap
klaim best practice; tandai yang belum terverifikasi. Laporan bahasa Indonesia, istilah teknis Inggris.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim (diff penuh, SHA-256 terhadap garis dasar, tes, tipe, build) lalu memeriksa
editor di browser pada server dev lokal dalam dua locale. Bagus memutuskan commit, PR, dan rekomendasi audit mana yang
dikerjakan berikutnya.

## R. Response (format keluaran)

Tulis `D:/wt/editor-i18n/LAPORAN-EDITOR-I18N.md` (jangan di-commit) berisi:
1. Garis dasar: jumlah tes lulus, hasil `tsc`, SHA-256 sebelum.
2. **Audit:** tabel celah (bukti berkas:baris, dampak, sumber best practice, perbaikan minimal, dikerjakan/ditunda) dan
   kesimpulan singkat: pendekatan sekarang layak dipertahankan atau tidak, beserta alasannya.
3. Daftar semua teks editor yang diubah (kunci, `id` lama, `id` baru, `en`).
4. Per langkah rencana: berkas diubah, tes gagal lalu lulus (kutip baris hasil), rulings dan penyimpangan.
5. Hasil akhir tes, `tsc`, dan `npm run build` (kutip baris akhir).
6. Temuan `ponytail-review` dan review akhir executing-plans, mana yang diperbaiki dan mana yang ditunda.
7. Pemeriksaan akhir baris dan em dash per berkas; SHA-256 sesudah; `git status --short`.
8. Draf pesan commit (`fix(web): ...`, **tanpa atribusi AI apa pun**) dan daftar yang belum dibuktikan.

## Batas

- **Jangan commit, push, PR, atau merge.** Tetap di `D:/wt/editor-i18n`. Jangan menyentuh checkout atau worktree lain.
- Jangan memanggil server sungguhan, jangan membaca atau mencetak rahasia (`deploy/.env`, token).
- Berkas yang boleh diubah: `web/lib/i18n/en.ts`, `web/lib/i18n/id.ts`, `web/lib/i18n/context.tsx` (hanya bila audit
  menemukan cacat yang perlu untuk editor), `web/components/editor3d/**`, `web/lib/navbake/editorLogic.ts`,
  `web/lib/navbake/commands.ts`, `web/lib/editorUi.ts`, tes yang sesuai (`*.test.ts` di samping berkas itu, atau tes baru
  `web/lib/i18n/i18n.test.ts`), plus `docs/plans/2026-12-05-editor-i18n.md`, `LAPORAN-EDITOR-I18N.md`, folder ledger
  `.superpowers/`. Halaman dashboard di luar editor 3D: catat di audit, jangan diubah.
  Perlu berkas lain? Berhenti dan tulis alasannya di laporan.
- Jangan mengubah `server/`, `package.json`, `package-lock.json`, konfigurasi build, atau format data yang dikirim ke
  server. Perubahan label riwayat hanya di memori klien.
- Jangan menghapus atau melemahkan tes lama; penyesuaian karena label riwayat terstruktur boleh, catat alasannya.

## Kriteria selesai

- Audit lengkap di laporan sebelum perubahan kode pertama (urutan terlihat di ledger).
- Editor 3D tidak lagi mencampur bahasa dalam satu locale, sesuai glosarium; nama bawaan objek baru mengikuti locale.
- `historyPrefixes` hilang; galat tampil dalam kalimat kamus beserta detail teknis.
- Tes penjaga (a) sampai (d) ada dan terbukti gagal sebelum perbaikan; semua tes, `tsc`, dan build lulus.
- Laporan lengkap sesuai bagian R.

## Perintah peluncuran (contoh, dijalankan Bagus)

```powershell
Get-Content -Raw "D:\wt\editor-i18n\docs\tickets\2026-12-05-editor-i18n-tiket.md" | codex exec -s workspace-write -C "D:\wt\editor-i18n" -o "D:\wt\editor-i18n\LAPORAN-EDITOR-I18N-codex.md" -
```
