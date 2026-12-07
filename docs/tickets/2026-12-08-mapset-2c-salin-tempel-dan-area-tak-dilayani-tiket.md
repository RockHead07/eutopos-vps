# Brief serah terima: MapSet 2c, perbaikan salin/tempel, pita MapSet, dan editor area untuk lantai yang tidak dilayani

Ditulis 2026-12-08 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR. Tiket ini susulan
2B dan berdiri sendiri: rincian di bawah adalah rencananya.

---

## C. Context (konteks)

Tiket 2B (poros putar dan salin/potong/tempel) sudah selesai di `feat/mapset-editor` (terakhir `bb21373`) dan diuji
Claude di browser pada server dev lokal dengan dua lantai. Uji itu menemukan empat hal:

1. **Nama salinan bertumpuk.** `copyName` selalu menambah ` N` di belakang nama. "Tangga 1" disalin menjadi
   "Tangga 1 2", lalu "Tangga 1 2 2". Nama bawaan objek ("Penghalang 1") kena masalah yang sama.
2. **Tempel setelah potong tidak mengembalikan.** Di editor MapSet, Ctrl+X menampilkan "Dipotong. Tekan Ctrl+V untuk
   mengembalikan", tetapi Ctrl+V menaruh penghubung bergeser 0,5 m dengan nama baru. Editor area mengalami hal sama
   (hanya Ctrl+Z yang benar-benar mengembalikan). Editor seperti Unity dan Figma menaruh tempel pertama setelah
   potong di tempat dan dengan nama aslinya.
3. **Pita MapSet di editor area tidak terlihat.** Pita dipasang di dalam toolbar atas yang bisa digulir mendatar. Pada
   lebar 1440 px, pita mulai di x 1389 dan tingginya terpotong, jadi praktis tidak terlihat.
4. **Editor area hanya bekerja untuk area yang sedang dilayani.**
   - `area_api._area` menolak area lain dengan 409 `area not served`, dan `area_api.active_mesh` mencari mesh lewat
     nomor versi yang sedang dilayani. Akibatnya, selama lantai 9 dilayani, ruangan, objek, dan area jalan lantai 10
     tidak bisa disunting sama sekali, dan tempel lintas lantai tidak bisa dipakai.
   - Padahal endpoint editor area hanya butuh tiga hal dari localizer: `loc.align`, `loc.model.images`, dan
     `loc.model.points3D`, yaitu rekonstruksi SfM dan alignment area itu. Fitur, deskriptor global, dan GPU tidak
     diperlukan.
   - Keputusan Bagus (8 Des): diperbaiki di tiket ini, tidak ditunda ke Rencana 3.

Worktree: `D:/wt/mapset-editor`, cabang `feat/mapset-editor`, HEAD `bb21373`. `LAPORAN-MAPSET-2.md` dan
`LAPORAN-MAPSET-2B.md` adalah laporan lama: jangan diubah, jangan dihapus.

Baca dulu (kode nyata, bukan ringkasan ini):
- `web/lib/editorClipboard.ts` dan tesnya
- `web/components/editor3d/Editor3D.tsx` (`copySelection`, `pasteSelection`, `toolbar`, wadah `editor-view-notices`)
- `web/components/mapset/MapSetEditor.tsx`
- `web/app/area/page.tsx`
- `server/area_api.py` (`_area`, `_aligned`, `active_mesh`, `_cache`, semua pemanggil)
- `server/nav_api.py` (pemanggil `_aligned` dan `active_mesh`), `server/occluder.py`
- `server/mapset_api.py` (`_published_mesh`, `get_entry_assets`, `get_entry_mesh`)
- `server/alignment.py` (`version_alignment`), `server/pipeline.py` (`run_dir`), `server/localizer.py` (cara `model`
  dimuat)
- `tests/test_area_api.py` (fixture `client`, `fake_localizer`)
- `tests/test_map_frames.py` (pola rekonstruksi sintetis di `tmp_path`)

## O. Objective (tujuan)

Empat task, satu commit per task, urut A sampai D.

### Task A: nama salinan menaikkan angka di belakang

**Berkas:** `web/lib/editorClipboard.ts` dan tesnya.

- `copyName` dan penamaan penghubung: bila nama berakhir dengan spasi lalu bilangan bulat positif, dasar namanya adalah
  bagian sebelum angka itu, dan pencarian dimulai dari angka itu ditambah satu. Selain itu perilaku sekarang tetap
  (mulai dari 2). Batas panjang nama tetap dihormati.
- Tes baru:
  - `copyName("Tangga 1", ["Tangga 1"])` menjadi `"Tangga 2"`
  - `copyName("Tangga 1", ["Tangga 1", "Tangga 2"])` menjadi `"Tangga 3"`
  - `copyName("Penghalang 9", ["Penghalang 9", "Penghalang 10"])` menjadi `"Penghalang 11"`
  - `copyName("Lantai 10 B", ["Lantai 10 B"])` menjadi `"Lantai 10 B 2"`
  - `pasteLink` atas "Tangga 1" dengan nama terpakai `["Tangga 1"]` memberi `"Tangga 2"`
- Tes lama `copyName skips taken numbers` tetap lulus tanpa diubah.

Commit: `fix(web): nama salinan menaikkan nomor yang sudah ada`.

### Task B: tempel pertama setelah potong mengembalikan

**Berkas:** `web/lib/editorClipboard.ts` dan tesnya, `web/components/editor3d/Editor3D.tsx`,
`web/components/mapset/MapSetEditor.tsx`.

- `ClipboardItem` mendapat bidang opsional `cut?: boolean`. Validasi menerima `true`, `false`, atau tidak ada. Isi
  lama tanpa bidang itu tetap sah.
- `pasteObject`, `pasteRoom`, dan `pasteLink`: bila `item.cut` dan target sama dengan sumber (area yang sama, atau
  MapSet yang sama untuk penghubung), tidak ada pergeseran, dan nama asli dipakai kecuali sudah terpakai (bila
  terpakai, lewat `copyName`).
- Fungsi baru `afterPaste(item: ClipboardItem): ClipboardItem`, yang mengembalikan isi yang sama dengan `cut: false`.
  Kedua editor menulis hasil ini ke papan salin setelah tempel yang berhasil, sehingga tempel berikutnya bergeser
  seperti salinan biasa.
- Ctrl+X dan tombol Potong menulis `cut: true`. Ctrl+C dan tombol Salin menulis `cut: false`.
- Tes baru:
  - `cut item pastes back in place with its name` (objek, ruangan, penghubung)
  - `cut item renames when the name is taken`
  - `cut item pasted in another area behaves like a copy`
  - `afterPaste clears the cut flag`
  - `read accepts items with and without cut`

Commit: `fix(web): tempel setelah potong mengembalikan ke tempat semula`.

### Task C: pita MapSet terlihat, dan label versi untuk area yang tidak dilayani

**Berkas:** `web/components/editor3d/Editor3D.tsx`, `web/app/area/page.tsx`, CSS editor bila perlu, i18n.

- Pita MapSet dipindah dari `toolbar` ke wadah `editor-view-notices` di atas viewport, tempat pemberitahuan lain
  sudah tampil. Pada keadaan tanpa data (`!data`), pita tampil di atas pesan kosong atau galat. Pita tidak boleh
  terpotong pada lebar minimum editor (1024 px).
- `web/app/area/page.tsx`: bila area tidak sedang dilayani, label versi di toolbar memakai nomor versi terbit area itu
  (sudah dicari untuk `calibrationHref`), bukan kosong.

Commit: `fix(web): pita MapSet di wadah pemberitahuan dan versi area tak dilayani`.

### Task D: editor area untuk area yang tidak sedang dilayani

**Berkas:** `server/area_api.py`, `server/nav_api.py`, `server/occluder.py`, `server/mapset_api.py`, tes baru
`tests/test_area_unserved.py`.

- Tipe baru di `area_api.py`: `@dataclass(frozen=True) class AreaModel: model: pycolmap.Reconstruction;
  align: dict | None; version_id: int | None`.
- `_area(request, s, area_id) -> AreaModel` dan `_aligned(request, s, area_id) -> AreaModel` (tambah parameter sesi).
  Semua pemanggil diperbarui.
  - **Area yang dilayani:** pakai localizer yang sedang dimuat, sama seperti sekarang (`model=loc.model`,
    `align=loc.align`, `version_id` = id versi yang dilayani). Tidak ada pembacaan disk tambahan.
  - **Area lain:**
    - Pakai versi terbit area itu (`active_version`).
    - Model dimuat dari `run_dir(version.path) / "sfm"` dengan `pycolmap.Reconstruction`. Hasil muatnya disimpan di
      cache berkunci `(version.id, mtime berkas model)`, paling banyak 2 entri. Beri komentar `ponytail:` soal batas
      dan jalur perbaikannya.
    - `align` dibaca tiap permintaan lewat `alignment.version_alignment(s, version, navgraph.maps_root())`, supaya
      kalibrasi langsung berlaku.
  - Area tanpa versi terbit dijawab 409 `area has no published version`. Folder model yang hilang dijawab 409
    `map files are missing`. Alignment kosong pada `_aligned` tetap 409 `map version not aligned`.
- Semua kunci `_cache` di `area_api.py` yang sekarang berisi `area_id` ditambah `version_id`, supaya pergantian versi
  tidak memakai graf atau adegan versi lama.
- `active_mesh(request, s, area_id)`:
  - **Area yang dilayani:** tetap seperti sekarang.
  - **Area lain:** mesh versi terbitnya. Penjaga jalur dan keberadaan berkas dipindah dari `mapset_api._published_mesh`
    menjadi fungsi bersama di `area_api.py` (satu pemilik). `mapset_api` memakai fungsi itu tanpa perubahan perilaku.
- `/navgraph` publik (`server/navgraph.py`) tidak diubah: tetap hanya area yang dilayani.
- Tes baru di `tests/test_area_unserved.py` (rekonstruksi sintetis kecil di `tmp_path`, pola `tests/test_map_frames.py`):
  - `test_unserved_area_graph_uses_its_published_version`: area B terbit dan beralignment, sementara yang dilayani
    area A. `GET /api/areas/B/graph` 200, dan tambah ruangan di B berhasil.
  - `test_unserved_area_without_published_version_is_409`
  - `test_unserved_area_unaligned_is_409`
  - `test_unserved_area_mesh_is_its_published_mesh`: `nav-settings` B melaporkan mesh tersedia dengan sha mesh B,
    dan `mesh.glb` B tersaji.
  - `test_unserved_model_cache_follows_new_version`: setelah B v2 diterbitkan, graf memakai model v2.
  - `test_served_area_does_not_read_model_from_disk`: `pycolmap.Reconstruction` dipalsukan untuk melempar galat, dan
    endpoint area yang dilayani tetap 200.
- **Tes lama yang boleh diubah:** hanya `test_other_area_is_409` di `tests/test_area_api.py`. Area `lain` di sana tidak
  punya versi terbit, jadi teks yang diharapkan berubah dari `not served` menjadi `no published version`. Status 409
  tetap. Kalau ternyata area `lain` punya versi terbit, berhenti dan laporkan. Tidak ada perubahan lain di berkas itu.

Commit: `feat(area): editor area membaca versi terbit untuk area yang tidak dilayani`.

### Selesai berarti

- Semua tes baru terlihat GAGAL dengan alasan yang benar, lalu LULUS.
- Tes lama lulus. Yang boleh diubah hanya yang disebut di Task D. Kalau ada tes lain yang harus berubah, berhenti dan
  laporkan.
- Akhir: `uv run pytest -q`, `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, dan dari `web/`
  `node --test lib/*.test.ts lib/**/*.test.ts`, `npx tsc --noEmit`, `npm run build` lulus.

### Di luar cakupan

- Lokalisasi multi-peta, endpoint v2, dan `/navgraph` untuk area yang tidak dilayani (Rencana 3).
- Undo di editor MapSet, pilih banyak objek, clipboard sistem operasi.
- Migrasi database.

## S. Style (gaya kerja)

- **Superpowers.** `superpowers:test-driven-development` di setiap task yang punya tes,
  `superpowers:verification-before-completion` sebelum klaim apa pun, `superpowers:systematic-debugging` untuk galat
  yang tidak dimengerti. Ledger di `.superpowers/sdd/2026-12-08-mapset-2c/progress.md`. Setiap penyimpangan dicatat
  sebagai `Ruling: <keputusan>, <alasan>, <biaya bila salah>`.
- **Ponytail.** Pakai ulang yang sudah ada (`active_version`, `version_alignment`, `run_dir`, `mesh_sha`,
  `mesh_response`, fixture tes, papan salin dari 2B). Tanpa dependensi baru, tanpa abstraksi di luar yang diminta, diff
  sekecil mungkin yang tetap benar. Jalan pintas yang disengaja diberi komentar `ponytail:`. Jalankan `ponytail-review`
  atas diff sebelum menulis laporan.
- **Lingkungan.** `node_modules` dan `.venv` sudah ada di worktree ini. Untuk pytest, pakai cara yang sama dengan
  laporan sebelumnya (`PYTHONPATH` ke paket dan hloc yang sudah terpasang, Git Bash di awal `PATH` hanya untuk proses
  tes). Bila perlu memasang ulang dan gagal karena jaringan, berhenti dan laporkan.
- **Commit.** Commit lokal satu per task di `feat/mapset-editor`, pesan seperti di atas. Tanpa atribusi AI apa pun.
  Jangan push, jangan buat PR, jangan rebase, jangan ubah atau tulis ulang commit lama.
- **Berkas teks.** CRLF untuk semua berkas yang diubah atau dibuat (cek `open(p,'rb').read().count(b'\r\n')`, jangan
  pakai `sed -i`). Komentar bahasa Indonesia, identifier dan pesan galat API bahasa Inggris, teks UI lewat i18n.
  Tanpa em dash (cek `chr(0x2014)`).
- **Repo publik.** Tanpa data gedung, nama area nyata, log lapangan, alamat internal, token, atau path lokal pribadi.
- **Batas.** Jangan menyentuh `deploy/`, `spike/`, `server/migrations/`, `server/navgraph.py`, `web/app/nav/`,
  `web/spike-webxr/`, dan berkas `.env`. Jangan menjalankan server dev untuk uji browser. Pemeriksaan browser
  dikerjakan Claude.

## T. Tone (nada)

Lugas dan jujur. Pisahkan **diuji otomatis**, **dibuktikan kompilasi**, dan **belum dibuktikan** (perilaku di browser,
memuat model SfM berukuran lapangan, pemakaian memori). UI yang hanya lulus kompilasi tidak boleh ditulis seolah sudah
berjalan.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim: diff penuh per commit, tes lama terhadap commit `bb21373`, menjalankan tes,
ruff, `tsc`, dan build sendiri, membaca setiap `Ruling:`, lalu mencoba editor area lantai yang tidak dilayani, tempel
lintas lantai, potong lalu tempel, dan pita MapSet di browser. Setelah itu Bagus memutuskan push dan PR.

## R. Response (format keluaran)

Tulis `D:/wt/mapset-editor/LAPORAN-MAPSET-2C.md`. Jangan di-commit. Isinya:

1. **Garis dasar:** ringkasan `uv run pytest -q`, `node --test`, `tsc`, dan `build` sebelum mulai.
2. **Per task:** commit (hash pendek), berkas yang diubah, nama tes dengan kutipan baris hasil GAGAL dan LULUS, tes lama
   yang diubah beserta diff-nya, dan `Ruling:`.
3. **Hasil akhir:** semua perintah di "Selesai berarti" beserta baris ringkasannya.
4. **Temuan `ponytail-review`:** mana yang diperbaiki, mana yang ditunda.
5. **Pemeriksaan berkas:** CRLF dan em dash per berkas, `git status --short`, `git log --oneline bb21373..HEAD`.
6. **Panduan uji browser untuk Claude.**
7. **Belum dibuktikan:** daftar dan saran langkah verifikasi.
