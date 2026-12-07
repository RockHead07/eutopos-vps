# Brief serah terima: MapSet 1c, jejak acuan pose, kalibrasi anggota, dan penjaga CLI

Ditulis 2026-12-07 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR. Tiket ini berdiri
sendiri: rincian di bawah adalah rencananya. Tidak ada berkas rencana terpisah.

---

## C. Context (konteks)

eutopos adalah layanan VPS dalam gedung. MapSet (sudah di `main`, PR #139) menyatukan beberapa area (lantai) dalam
satu kerangka M. M adalah kerangka G area induk, pose induk selalu identitas, dan anggota lain punya pose 4-DoF
terhadap M. Pose anggota diusulkan oleh registrasi terhadap satu anggota acuan (induk atau anggota lain yang posenya
segar), lalu diterapkan admin. Status per anggota dibaca lewat `mapset.freshness`.

Tabel siklus hidup (spec bagian 18) menemukan empat hal. Keputusan Bagus 7 Des:

1. **Celah lama untuk semua area.** Saat alignment versi terbit berganti (kalibrasi), `content_migration.migrate`
   memindahkan `Room`, `RouteEdit`, dan `WalkableStroke`, tetapi tidak `NavObject`. Draf bake (`NavBake`) yang dibuat
   di G lama tetap dianggap segar sampai mesh dibangun ulang.
2. **K2: kalibrasi anggota diizinkan lagi.** Sekarang kalibrasi dan revert alignment pada versi terbit anggota MapSet
   dijawab 409. Akibatnya induk yang meleset hanya bisa dibetulkan lewat CLI atau dengan menghapus MapSet. Keputusan:
   izinkan. Pose anggota itu menjadi `alignment_changed`. Induk dipulihkan dengan endpoint `origin-version` yang
   sudah ada (versi sama, sidik baru). Anggota dipulihkan dengan registrasi ulang lalu apply.
3. **K1: pose tidak tahu acuannya berubah.** Pose anggota C yang disusun lewat acuan B tetap `ok` walau pose B
   kemudian diganti, dan pose manual tetap `ok` walau induk berganti versi atau alignment. Keputusan: setiap pose
   mencatat pose acuan yang dipakainya. `freshness` mendapat nilai baru `reference_changed` (peringatan, bukan
   pemblokir).
4. **CLI tanpa penjaga.** `manage publish`, `manage register --publish`, `manage align --align`, dan
   `manage quick-align --install` bisa mengubah versi atau alignment anggota MapSet tanpa peringatan. Keputusan
   (panggilan Claude): untuk area anggota, perintah itu menolak kecuali diberi `--force`.

Worktree: `D:/wt/mapset-1c`, cabang `feat/mapset-1c`, HEAD `269a56b` (`main`), working tree bersih. Semua perintah
dijalankan dari `D:/wt/mapset-1c`.

Baca dulu (kode nyata, bukan ringkasan ini): `server/content_migration.py`, `server/calibration_api.py` (`_install`,
`_migrate`, `_check_map_set`), `server/area_api.py` (`bake_state`), `server/nav_api.py` (`_bump_revision`),
`server/mapset.py` (`freshness`, `install_pose`), `server/mapset_api.py` (`save_pose`, `apply_pose`, `revert_pose`,
`switch_origin_version`), `server/mapset_registration.py` (`Target`, `_targets`, `_report`), `server/manage.py`,
serta tes `tests/test_content_migration.py`, `tests/test_calibration_api.py`, `tests/test_mapset_*.py`,
`tests/test_manage_building.py` (pola tes CLI).

## O. Objective (tujuan)

Empat task, satu commit per task, urut A sampai D.

### Task A: NavObject ikut pindah dan bake menjadi basi saat alignment berganti

**Berkas:** `server/content_migration.py`, `server/calibration_api.py`, tes di `tests/test_content_migration.py`.

- Di `migrate`, saat `old_align` ada:
  - Setiap `NavObject` area itu dipindah dengan Sim3 penuh (bukan bidang pada tinggi ponsel): pusat
    `(cx, cy, cz)` lewat kebalikan Sim3 lama lalu Sim3 baru, ukuran `(sx, sy, sz)` dikali `skala_baru / skala_lama`,
    dan `yaw_deg` ditambah selisih arah yang didapat dengan memindahkan titik `pusat + (cos yaw, sin yaw, 0)` lalu
    mengambil `atan2` selisihnya. Kemiringan hasil transformasi dibuang. Beri komentar `ponytail:` soal batas itu.
  - `AreaNav.nav_revision` area itu dinaikkan satu (buat baris `AreaNav` bila belum ada, dengan
    `nav_revision = 1`). Dengan begitu `area_api.bake_state` langsung melaporkan bake `stale` tanpa logika baru.
    Klien editor yang memegang revisi lama akan menerima 409 `stale revision` dan memuat ulang. Itu perilaku yang
    diinginkan karena kontennya memang berpindah.
  - Keluaran `migrate` menambah `"objects": <jumlah>` dan `"rebake_required": <NavBake area itu ada>`.
- `calibration_api`: `NO_MOVE` ikut mendapat `"objects": 0`. `rebake_required` dikeluarkan dari `moved` dan
  ditaruh di tingkat atas respons, sama seperti `republish_required`.

**Tes:**
- `test_nav_object_moves_with_alignment`: alignment lama identitas, alignment baru putaran 90 derajat pada sumbu Z
  dan translasi `(2, 0, 0)`, skala 1. NavObject di `(1, 0, 0.5)`, ukuran `(1, 2, 3)`, yaw 0 menjadi `(2, 1, 0.5)`,
  ukuran tetap, yaw 90.
- `test_nav_object_size_scales_with_alignment`: skala lama 1, baru 2, tanpa putaran. Pusat `(1, 1, 1)` menjadi
  `(2, 2, 2)`, ukuran dikali 2.
- `test_alignment_change_makes_bake_stale`: area dengan `NavBake` dan `AreaNav.nav_revision = r`. Setelah `migrate`,
  revisi `r + 1` dan `rebake_required` benar.
- `test_first_alignment_moves_nothing`: `old_align` None tidak memindahkan apa pun dan tidak menaikkan revisi.

**Tes lama yang boleh diubah:** hanya dua kesetaraan `r.json()["moved"] == {...}` di `tests/test_calibration_api.py`
(sekitar baris 311 dan 332), dengan menambah `"objects": 0`. Tidak ada perubahan lain.

Commit: `fix(content): NavObject ikut pindah dan bake basi saat alignment berganti`.

### Task B: kalibrasi anggota MapSet diizinkan (K2)

**Berkas:** `server/calibration_api.py`, tes di `tests/test_mapset_guards.py`.

- `_check_map_set` tidak lagi menolak. Kunci area dan refresh versi tetap (untuk urutan transaksi). Fungsi
  mengembalikan `{"id": ..., "slug": ...}` MapSet bila versinya terbit dan areanya anggota, selain itu `None`.
- Respons `apply` dan `revert` menambah `"map_set": <nilai itu>` supaya dashboard bisa menautkan ke editor MapSet.
- Jalur terbit (`POST /api/versions/{id}/publish`, `publish_ready`) tetap menolak anggota. Jangan diubah.

**Tes:**
- `test_calibration_apply_on_published_member_marks_pose_stale`: 200, `map_set` berisi id dan slug, lalu `freshness`
  anggota itu `alignment_changed`.
- `test_alignment_revert_on_published_member_marks_pose_stale`: sama untuk revert.
- `test_calibration_apply_allowed_for_candidate_version_of_member` yang lama tetap lulus. `map_set` bernilai null
  karena versinya kandidat.

**Tes lama yang boleh diubah:** `test_calibration_apply_refuses_published_member_version` dan
`test_alignment_revert_refuses_published_member_version` dihapus, karena aturannya diganti keputusan Bagus. Dua tes
baru di atas menggantikannya. Tidak ada perubahan lain di berkas itu.

Commit: `feat(mapset): izinkan kalibrasi anggota, pose ditandai basi`.

### Task C: jejak acuan pose dan `reference_changed` (K1)

**Berkas:** `server/mapset.py`, `server/mapset_api.py`, `server/mapset_registration.py`, tes baru
`tests/test_mapset_reference.py`.

- Setiap pose anggota bukan induk mencatat acuannya di `stats`: `reference_entry_id` dan `reference_pose_id`.
  - Registrasi: `Target` menambah `entry_id` dan `pose_id`. `_report` menaruh keduanya di tingkat atas `summary`
    untuk target yang dipilih. Usulan pose memakai `summary` sebagai `stats`, dan `apply_pose` menyalin `stats`
    usulan, jadi pose applied ikut membawanya.
  - Simpan manual (`save_pose`): acuannya entri induk dan pose applied induk saat itu, karena pose manual dinyatakan
    langsung di M.
  - Revert menyalin `stats` pose lama, termasuk acuan lamanya. Bila acuan itu sudah berganti, hasilnya langsung
    `reference_changed`. Itu benar.
  - Pose induk tidak punya acuan.
- `mapset.freshness`: setelah semua pemeriksaan yang ada lolos (calon `ok`), bila `stats` pose applied punya
  `reference_pose_id`, bandingkan dengan pose applied entri acuan saat ini. Berbeda, atau entri acuan sudah tidak
  ada, menghasilkan `reference_changed`. Pose tanpa kunci itu (data dari sebelum perubahan ini) tetap `ok`.
- `_targets` melewati anggota yang `freshness`-nya `reference_changed`, supaya pose yang diragukan tidak menjadi
  acuan baru. Daftar `skipped` pada `no_ready_target` menampilkannya dengan nilai itu.
- Tanpa migrasi database. Semuanya di kolom JSON `stats` yang sudah ada.

**Tes:**
- `test_registered_pose_records_reference`: setelah registrasi dan apply, `stats` pose applied berisi
  `reference_entry_id` dan `reference_pose_id` milik acuan yang dipakai.
- `test_manual_pose_references_origin`: PUT pose menyimpan acuan entri induk dan pose applied induk.
- `test_reference_change_marks_dependent_stale`: C diregistrasi lewat B. Setelah pose B disimpan ulang, C
  `reference_changed` dan B tetap `ok`.
- `test_origin_switch_marks_members_reference_changed`: setelah `origin-version` ganti versi, anggota dengan pose
  manual dan anggota dengan pose hasil registrasi sama-sama `reference_changed`.
- `test_origin_calibration_then_acknowledge_flags_members`: kalibrasi versi terbit induk, induk
  `alignment_changed`. `origin-version` dengan versi yang sama memulihkan induk menjadi `ok`, dan anggota
  menjadi `reference_changed`.
- `test_reference_changed_member_is_not_a_registration_target`: satu-satunya acuan lain berstatus
  `reference_changed` dan induk basi, sehingga registrasi gagal `no_ready_target`, dan `skipped` memuat anggota itu
  dengan `reference_changed`.
- `test_pose_without_reference_stays_ok`: pose applied yang `stats`-nya tanpa kunci acuan tetap `ok`.

Commit: `feat(mapset): catat acuan pose dan tandai reference_changed`.

### Task D: penjaga CLI untuk anggota MapSet

**Berkas:** `server/manage.py`, tes baru `tests/test_manage_mapset.py`.

- Satu pemeriksa bersama dipakai oleh `publish`, `register --publish`, `align` (hanya bila `--align` diberikan,
  `--navgraph` saja tidak dijaga), dan `quick-align --install`. Bila area versi itu anggota MapSet, keluar dengan
  kode bukan nol dan pesan berbahasa Indonesia yang menyebut slug MapSet, akibatnya (pose menjadi basi), jalur yang
  dianjurkan (editor MapSet), dan `--force`.
- Dengan `--force`, perintah jalan seperti biasa dan mencetak peringatan yang sama.
- Area bukan anggota tidak berubah perilakunya.

**Tes:**
- `test_cli_publish_refuses_member_without_force`: kode keluar bukan nol, versi tidak terbit, pesan memuat slug dan
  `--force`.
- `test_cli_publish_member_with_force`: versi terbit dan peringatan tercetak.
- `test_cli_align_refuses_member_without_force`: `align --align` ditolak, alignment tidak berubah.
- Tes CLI lama tetap lulus tanpa diubah.

Commit: `feat(manage): penjaga --force untuk area anggota MapSet`.

### Selesai berarti

- Semua tes baru terlihat GAGAL dengan alasan yang benar, lalu LULUS.
- Tes lama lulus. Yang boleh diubah hanya yang disebut di Task A dan B. Kalau ada tes lain yang harus berubah,
  berhenti dan laporkan.
- `uv run pytest -q`, `uv run --locked ruff check .`, dan `uv run --locked ruff format --check .` bersih.

### Di luar cakupan

- Editor web, endpoint v2, rute lintas lantai.
- Registrasi ulang otomatis saat acuan berubah. Itu sengaja tidak dibuat. Editor (Rencana 2) yang menawarkan tombol.
- Migrasi Alembic baru. Kalau ternyata perlu, berhenti dan laporkan.

## S. Style (gaya kerja)

- **Superpowers.** `superpowers:test-driven-development` di setiap langkah,
  `superpowers:verification-before-completion` sebelum klaim selesai, `superpowers:systematic-debugging` untuk tes
  gagal yang tidak dimengerti. Ledger di `.superpowers/sdd/2026-12-07-mapset-1c/progress.md`. Setiap penyimpangan
  dicatat sebagai `Ruling: <keputusan>, <alasan>, <biaya bila salah>`.
- **Ponytail.** Pakai ulang yang sudah ada (`plane_transform` dan `sim3`, `bake_state`, pola `_bump_revision`,
  `freshness`, `applied_pose`, `origin-version`, fixture tes yang ada). Tanpa dependensi baru, tanpa abstraksi baru,
  diff sekecil mungkin yang tetap benar. Jalan pintas yang disengaja diberi komentar `ponytail:`. Jalankan
  `ponytail-review` atas diff sebelum menulis laporan.
- **Lingkungan.** Jalankan `uv sync --locked` sekali di worktree ini. Kalau gagal karena jaringan atau sandbox,
  berhenti dan laporkan. Untuk tes, pakai cara yang sama dengan laporan MapSet sebelumnya: `PYTHONPATH` ke
  `D:/Dev/Projects/eutopos-vps/.venv/Lib/site-packages` dan
  `D:/Dev/Projects/eutopos-vps/third_party/Hierarchical-Localization`, serta Git Bash di awal `PATH` hanya untuk proses
  tes. Catat garis dasar `uv run pytest -q` sebelum mengubah apa pun.
- **Commit.** Commit lokal satu per task di `feat/mapset-1c`, pesan seperti di atas. Tanpa atribusi AI apa pun.
  Jangan push, jangan buat PR, jangan rebase, jangan ubah cabang lain.
- **Berkas teks.** CRLF untuk semua berkas, termasuk berkas baru (cek `open(p,'rb').read().count(b'\r\n')`, jangan
  pakai `sed -i`). Komentar dan docstring bahasa Indonesia, identifier dan pesan galat API bahasa Inggris, pesan CLI
  bahasa Indonesia seperti pesan CLI yang ada. Tanpa em dash (cek `chr(0x2014)`).
- **Repo publik.** Tanpa data gedung, log lapangan, alamat internal, token, atau path lokal pribadi di berkas yang
  di-commit.
- **Batas.** Jangan menyentuh `web/`, `deploy/`, `spike/`, `server/migrations/`, dan berkas `.env` apa pun. Jangan
  menjalankan `docker compose config`. Jangan menghubungi server lab atau layanan produksi.

## T. Tone (nada)

Lugas dan jujur. Pisahkan **diuji otomatis** (SQLite, localizer palsu) dari **belum dibuktikan** (penguncian
PostgreSQL dua koneksi, kalibrasi dan registrasi pada data lapangan). Jangan menulis seolah yang kedua sudah terbukti.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim: SHA-256 tes lama terhadap garis dasar, diff penuh per commit, menjalankan
tes dan ruff sendiri, dan membaca setiap `Ruling:`. Setelah itu Bagus memutuskan push dan PR.

## R. Response (format keluaran)

Tulis `D:/wt/mapset-1c/LAPORAN-MAPSET-1C.md`. Jangan di-commit. Isinya:

1. **Garis dasar:** `uv sync`, ringkasan `uv run pytest -q` sebelum mulai, dan SHA-256 berkas yang akan diubah.
2. **Per task:** commit (hash pendek), berkas yang diubah, nama tes baru dengan kutipan baris hasil GAGAL dan LULUS,
   tes lama yang diubah beserta diff-nya, dan `Ruling:`.
3. **Hasil akhir:** `uv run pytest -q`, `ruff check`, `ruff format --check`, dan `git diff --check 269a56b..HEAD`.
4. **Temuan `ponytail-review`:** mana yang diperbaiki, mana yang ditunda.
5. **Pemeriksaan berkas:** CRLF dan em dash per berkas yang diubah atau dibuat, SHA-256 sesudah, `git status --short`,
   dan `git log --oneline 269a56b..HEAD`.
6. **Belum dibuktikan:** daftar beserta saran langkah verifikasi.
