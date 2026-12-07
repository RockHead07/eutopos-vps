# Brief serah terima: MapSet 1b, induk bisa ganti versi dan alasan registrasi tanpa acuan

Ditulis 2026-12-07 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR. Tiket ini susulan
Rencana 1 (`feat/mapset-server`, commit `cb57245` sampai `cf4758a`) dan berdiri sendiri: rincian di bawah adalah
rencananya. Tidak ada berkas rencana terpisah.

---

## C. Context (konteks)

MapSet menyatukan beberapa area (lantai) dalam satu kerangka M. M adalah kerangka G area induk, jadi pose induk selalu
identitas. Rencana 1 sudah selesai dan diverifikasi (1234 lulus, 9 dilewati). Verifikasi menemukan celah desain:

1. **Induk tidak bisa ganti versi.** Area anggota tidak bisa diterbitkan lewat `POST /api/versions/{id}/publish` (409)
   dan dilewati terbit otomatis. Untuk anggota biasa, versi baru masuk lewat registrasi lalu apply. Induk tidak bisa
   diregistrasi (409), tidak punya usulan pose, dan `mapset.install_pose` menolak pose kedua untuk induk. Akibatnya
   induk beku selamanya. Kalau versi induk diterbitkan lewat CLI, `freshness` induk menjadi `version_changed`
   permanen tanpa jalan perbaikan lewat API.
2. **Induk hampir pasti area yang sedang dilayani** (`active_map.serving_area()`). Kontrak v1 tetap melayani area
   induk supaya APK lama jalan. Jalur apply dengan ganti versi menolak area yang dilayani (409, Ruling Task 7). Jadi
   ganti versi induk harus memakai muat ulang di latar, sama seperti publish biasa
   (`active_map.reload_in_background`): peta baru dimuat dulu, baru diterbitkan dan ditukar.
3. **Alasan registrasi menyesatkan.** Kalau tidak ada anggota lain yang posenya segar (misalnya induk basi), `_targets`
   kosong dan registrasi gagal dengan `no_overlap`. Admin mengira datanya tidak tumpang tindih, padahal acuannya
   yang belum siap.

Keputusan Bagus (7 Des): **Opsi A.** Induk boleh ganti versi. Posenya tetap identitas, hanya versi dan sidik
alignment-nya yang diperbarui. Pose anggota lain dipertahankan. Pose itu hanya tetap benar kalau versi baru induk
diselaraskan ke kerangka gedung yang sama, jadi respons API membawa peringatan untuk editor.

Worktree: `D:/wt/mapset-server`, cabang `feat/mapset-server`, HEAD `cf4758a`. `LAPORAN-MAPSET-1.md` yang untracked
adalah laporan lama. Jangan diubah, jangan dihapus. Semua perintah dijalankan dari `D:/wt/mapset-server`.

Baca dulu (kode nyata, bukan ringkasan ini): `server/mapset.py`, `server/mapset_api.py` (`_install`, `_testable`,
`apply_pose`), `server/active_map.py` (`reload_in_background`, `serving_area`), `server/maps_api.py`
(`publish_version`, pola `reload: "started"`), `server/mapset_registration.py` (`_targets`, `run_registration`),
`tests/test_mapset_registration.py` dan `tests/test_mapset_api.py` (fixture dan pola localizer palsu),
serta ledger lama `.superpowers/sdd/2026-12-07-mapset-1-server-registrasi/progress.md` (Ruling Task 7).

## O. Objective (tujuan)

Dua task, satu commit per task.

### Task A: ganti versi induk

**Berkas:** `server/mapset.py`, `server/active_map.py`, `server/mapset_api.py`, tes baru `tests/test_mapset_origin.py`.

1. `mapset.install_pose`, aturan induk diganti menjadi:
   - Entri induk: hanya `source == "origin"` dengan `pose == IDENTITY`. Pose induk yang sudah ada tidak lagi
     menghalangi. Selain itu `ValueError("origin")`.
   - Entri bukan induk dengan `source == "origin"`: `ValueError("origin")`.
   - Pemeriksaan revisi bersyarat dan penggantian `applied`/`proposed` menjadi `superseded` tetap seperti sekarang.
2. `active_map.reload_in_background(state, engine, version_id, by, on_error=None, install=None)`, dengan
   `install: Callable[[Session, MapVersion], None] | None`:
   - `install is None`: perilaku sekarang tidak berubah, termasuk penjaga anggota (area anggota tidak diterbitkan).
   - `install` diberikan: setelah peta dimuat, dalam satu sesi: `lock_area`, `publish(s, version_id, by=by,
     commit=False)`, `install(s, v)`, lalu `s.commit()`. Baca `area_id` dan `version` ke variabel lokal sebelum sesi
     ditutup (setelah commit atribut kedaluwarsa). Exception dari `install` (misalnya revisi basi) masuk jalur galat
     yang sudah ada: `state.reload_error` terisi, transaksi tidak di-commit, peta lama tetap dilayani.
3. Endpoint baru `POST /api/map-set-entries/{entry_id}/origin-version`, `dependencies=WRITE`, isi
   `OriginVersionIn {map_version_id: int, revision: int (ge=0)}`. Respons 200
   `{"entry": <_entry_out>, "reload": "not_needed" | "started", "warning": <string atau null>}`. Urutan:
   - Entri bukan induk: 409 `only the origin switches versions here; register other members instead`.
   - `lock_area(entry.area_id)`, lalu `_testable(s, entry, map_version_id, require_files=<versi belum published>)`.
     Galatnya dipakai apa adanya (409 area beda, versi tidak bisa diuji, `version has no alignment`).
   - `entry.revision != body.revision`: 409 `stale revision`. Dicek di awal karena jalur latar tidak bisa menjawab.
   - **Versi sudah published** (misalnya diterbitkan lewat CLI): kalau pose induk yang applied sudah memakai versi
     dan sidik yang sama, 409 `origin already uses this version and alignment`. Selain itu pasang identitas lewat
     `_install(...)` tanpa publish. `reload: "not_needed"`.
   - **Versi belum published, area tidak dilayani:** kunci baris `MapJob` versi itu seperti `apply_pose`, lalu
     `_install(..., switch=True)`. `reload: "not_needed"`.
   - **Versi belum published, area dilayani:** `request.app.state.reloading` benar: 409
     `a map is still loading; try again shortly`. Akhiri transaksi request (commit kosong) supaya kunci area tidak
     ditahan, lalu `reload_in_background(..., install=...)`. Callback-nya menghitung ulang sidik dengan
     `mapset.version_hash`, menolak bila `None` atau berbeda dari sidik saat request (`ValueError("alignment")`), lalu
     `install_pose(identitas, source="origin", base_revision=body.revision)`. `reload: "started"`.
   - `stats` pose induk baru: `{"previous_version_id": ..., "previous_align_hash": ...}` dari pose applied sebelumnya.
   - `warning` untuk tiga jalur yang memasang versi atau sidik baru:
     `other members keep their poses; they stay correct only if the new version is aligned to the same building frame`.
   - `PUT .../pose`, `register`, dan `apply` untuk induk tetap 409 `origin is locked`. Jangan diubah.

**Tes** (tulis dulu, lihat GAGAL, baru implementasi):
- `test_origin_switch_publishes_and_reinstalls_identity`: area tidak dilayani, kandidat v2 beralignment. 200,
  `reload == "not_needed"`, v2 published dan v1 retired, pose applied induk identitas dengan `map_version_id` v2 dan
  `source == "origin"`, pose lama `superseded`, `stats["previous_version_id"]` = id v1, `freshness == "ok"`, revisi
  naik satu, `warning` tidak null.
- `test_origin_switch_for_serving_area_reloads_then_publishes`: `serving_area` dipalsukan ke induk,
  `load_localizer` dipalsukan. `reload == "started"`. Tunggu thread selesai, lalu: v2 published, pose induk identitas
  untuk v2, `state.localizer` adalah localizer palsu, `state.map_version == 2`.
- `test_origin_switch_serving_stale_revision_keeps_old_map`: `load_localizer` palsu menaikkan revisi entri di database
  sebagai efek samping. Setelah thread selesai: v1 tetap published, `state.reload_error` terisi, `state.localizer`
  tidak berubah, tidak ada pose applied baru.
- `test_origin_switch_acknowledges_cli_publish`: v2 diterbitkan langsung dengan `db.publish`, `freshness` induk
  `version_changed`. POST dengan v2: 200, `reload == "not_needed"`, `freshness == "ok"`.
- `test_origin_switch_rejects_member_same_version_and_stale_revision`: entri anggota 409, versi dan sidik yang sama
  409, revisi basi 409 `stale revision`.
- `test_origin_switch_rejects_version_without_alignment`: 409 `version has no alignment`.
- `test_install_pose_refuses_origin_source_on_member`: `install_pose` pada anggota dengan `source="origin"` melempar
  `ValueError("origin")`.

Tes lama yang harus tetap lulus tanpa diubah, antara lain `test_origin_pose_cannot_be_changed`,
`test_register_rejects_origin_and_duplicate_active`, `test_apply_with_version_switch_refused_for_serving_area`, dan
`test_slow_reload_cannot_publish_after_area_joins_map_set`.

Commit: `feat(mapset): induk bisa ganti versi lewat muat ulang`.

### Task B: alasan `no_ready_target`

**Berkas:** `server/mapset_registration.py`, tes di `tests/test_mapset_registration.py` (tambah fungsi baru saja,
jangan ubah yang lama).

- Di `run_registration`, setelah alignment sumber ada dan `_targets` mengembalikan daftar kosong:
  `_finish(error="no_ready_target", summary={"skipped": [{"area_id": ..., "freshness": ...}, ...]})`, berisi semua
  anggota lain urut `MapSetEntry.id`, dengan `freshness` dari `mapset.freshness`. Hitung di sesi pertama.
- `no_overlap` tetap untuk kasus acuan ada tetapi lokalisasi tidak menghasilkan pasangan yang lolos.

**Tes:**
- `test_registration_without_ready_target_reports_skipped_members`: versi induk diganti lewat `db.publish` sehingga
  basi, lalu anggota ditambahkan dan registrasinya dijalankan. Hasil: `status == "failed"`,
  `error == "no_ready_target"`, `summary["skipped"] == [{"area_id": "origin", "freshness": "version_changed"}]`.
- `test_registration_without_overlap_fails_with_reason` yang lama tetap lulus dengan `no_overlap`.

Commit: `fix(mapset): bedakan registrasi tanpa acuan siap dari tanpa tumpang tindih`.

### Selesai berarti

- Semua tes baru terlihat GAGAL dengan alasan yang benar, lalu LULUS.
- Tes lama lulus tanpa diubah. Kalau sebuah tes lama memang harus berubah, berhenti dan laporkan. Jangan diubah sendiri.
- `uv run pytest -q`, `uv run --locked ruff check .`, dan `uv run --locked ruff format --check .` bersih.

### Di luar cakupan

- Ganti versi untuk anggota bukan induk yang sedang dilayani tetap 409. Itu urusan mode MapSet di Rencana 3.
- Migrasi baru tidak diperlukan. Kalau ternyata perlu, berhenti dan laporkan.
- Editor web, endpoint v2, dan rute tidak dikerjakan.

## S. Style (gaya kerja)

- **Superpowers.** `superpowers:test-driven-development` di setiap langkah,
  `superpowers:verification-before-completion` sebelum klaim selesai, `superpowers:systematic-debugging` untuk tes gagal
  yang tidak dimengerti. Ledger baru di `.superpowers/sdd/2026-12-07-mapset-1b/progress.md`, setiap penyimpangan dicatat
  sebagai `Ruling: <keputusan>, <alasan>, <biaya bila salah>`.
- **Ponytail.** Pakai ulang yang sudah ada (`_install`, `_testable`, `lock_area`, `reload_in_background`,
  `version_hash`, `freshness`, fixture tes yang ada). Tanpa dependensi baru, tanpa abstraksi baru, diff sekecil mungkin
  yang tetap benar. Jalan pintas yang disengaja diberi komentar `ponytail:`. Jalankan `ponytail-review` atas diff
  sebelum menulis laporan.
- **Lingkungan.** `.venv` sudah ada. Pakai cara menjalankan tes yang sama dengan Laporan MapSet 1 (`PYTHONPATH` ke
  paket dan hloc yang sudah terpasang, Git Bash di awal `PATH` hanya untuk proses tes). Catat garis dasar
  `uv run pytest -q` sebelum mengubah apa pun.
- **Commit.** Commit lokal satu per task di `feat/mapset-server`, pesan seperti di atas. Tanpa atribusi AI apa pun.
  Jangan push, jangan buat PR, jangan rebase, jangan ubah atau tulis ulang commit lama.
- **Berkas teks.** CRLF untuk semua berkas, termasuk berkas baru (cek `open(p,'rb').read().count(b'\r\n')`, jangan
  pakai `sed -i`). Komentar dan docstring bahasa Indonesia, identifier dan pesan galat API bahasa Inggris. Tanpa em
  dash (cek `chr(0x2014)`).
- **Repo publik.** Tanpa data gedung, log lapangan, alamat internal, token, atau path lokal pribadi di berkas yang
  di-commit.
- **Batas.** Jangan menyentuh `web/`, `deploy/`, `spike/`, `server/migrations/`, dan berkas `.env` apa pun. Jangan
  menjalankan `docker compose config`. Jangan menghubungi server lab atau layanan produksi.

## T. Tone (nada)

Lugas dan jujur. Pisahkan **diuji otomatis** (SQLite, localizer palsu) dari **belum dibuktikan** (penguncian
PostgreSQL dua koneksi, muat ulang peta asli di GPU). Jangan menulis seolah yang kedua sudah terbukti.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim: SHA-256 tes lama terhadap garis dasar, diff penuh per commit, menjalankan
tes dan ruff sendiri, dan membaca setiap `Ruling:`. Setelah itu Bagus memutuskan push dan PR.

## R. Response (format keluaran)

Tulis `D:/wt/mapset-server/LAPORAN-MAPSET-1B.md`. Jangan di-commit. Isinya:

1. **Garis dasar:** ringkasan `uv run pytest -q` sebelum mulai dan SHA-256 berkas yang akan diubah.
2. **Per task:** commit (hash pendek), berkas yang diubah, nama tes baru dengan kutipan baris hasil GAGAL dan LULUS,
   serta `Ruling:`.
3. **Hasil akhir:** `uv run pytest -q`, `ruff check`, `ruff format --check`, dan `git diff --check cf4758a..HEAD`.
4. **Temuan `ponytail-review`:** mana yang diperbaiki, mana yang ditunda.
5. **Pemeriksaan berkas:** CRLF dan em dash per berkas yang diubah atau dibuat, SHA-256 sesudah, `git status --short`,
   dan `git log --oneline cf4758a..HEAD`.
6. **Belum dibuktikan:** daftar beserta saran langkah verifikasi.
