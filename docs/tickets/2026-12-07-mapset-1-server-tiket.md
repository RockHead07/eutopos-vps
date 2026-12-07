# Brief serah terima: MapSet rencana 1, server dan registrasi (Task 1 sampai 7)

Ditulis 2026-12-07 untuk agen pelaksana (Codex, Antigravity, atau agen lain). Kerangka CO-STAR.

---

## C. Context (konteks)

eutopos adalah layanan VPS (lokalisasi visual dalam gedung) dengan dashboard. Server: FastAPI, SQLModel, Alembic,
hloc/pycolmap. Saat ini tiap area (denah satu lantai) punya peta dan kerangka koordinat G sendiri, dan server hanya
melayani satu area. Bagus akan memetakan dua lantai yang tumpang tindih di tangga. MapSet menyatukan beberapa area dalam
satu kerangka: area induk terkunci, anggota lain punya pose 4-DoF terhadapnya, dan pose itu diusulkan otomatis oleh
registrasi dari tumpang tindih. Rencana ini hanya bagian server: data, API admin, aturan terbit dan kalibrasi, serta
registrasi. Lokalisasi multi-peta, endpoint v2, rute, dan editor web adalah rencana lain. Jangan dikerjakan.

Worktree: `D:/wt/mapset-server`, cabang `feat/mapset-server`, HEAD `cdf1088`, working tree bersih. Semua perintah
dijalankan dari `D:/wt/mapset-server`.

Dokumen yang mengikat:
- **Rencana:** `docs/plans/2026-12-07-mapset-1-server-registrasi.md` (Global Constraints, Review Focus, Task 1 sampai 7,
  nama, signature, nilai, dan tes persis). Rencana menang atas brief ini.
- **Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` (bagian 5 sampai 8). Spec menang atas rencana bila
  keduanya bertentangan. Catat sebagai `Ruling:`.
- Rujukan hanya baca untuk pola: `server/buildings_api.py` (admin dan 415), `server/calibration_api.py` (`_install`,
  riwayat applied dan superseded), `server/candidate_map.py`, `server/active_map.py` (`publish_loop`, `load_localizer`),
  `server/mesh_jobs.py` (`align_hash`), `server/gpu_lock.py`, `server/localizer.py`, `tests/test_buildings_api.py`,
  `tests/test_multi_localize_r5.py` (jaringan palsu), `tests/test_server.py` (`needs_map`).

## O. Objective (tujuan)

Kerjakan Task 1 sampai 7 berurutan, persis seperti rencana:

1. Model data dan migrasi `0012`
2. `server/mapset_math.py`: `Pose4` dan `register_pairs`
3. Layanan dan API admin MapSet, anggota, dan pose
4. API penghubung
5. Aturan terbit dan kalibrasi untuk area anggota
6. `server/map_frames.py` dan `Localizer.localize_features` / `global_scores`
7. Pekerjaan registrasi, antrean, pemulihan saat start, dan ganti versi

Selesai berarti:
- Setiap tes rencana ditulis dulu dan terlihat GAGAL dengan alasan yang benar, lalu LULUS.
- Tes lama lulus tanpa diubah. Kalau sebuah tes lama memang harus berubah karena perilaku yang diminta rencana, catat
  sebagai `Ruling:` dengan alasannya.
- `uv run pytest -q` lulus semua, dan `uv run --locked ruff check .` serta `uv run --locked ruff format --check .` bersih.

## S. Style (gaya kerja)

- **Superpowers.**
  - Jalankan rencana dengan `superpowers:executing-plans`. Ledger di `.superpowers/sdd/`, satu baris per task, setiap
    penyimpangan dicatat sebagai `Ruling:`.
  - Pakai `superpowers:test-driven-development` di setiap langkah: tulis tes, jalankan, lihat GAGAL, baru implementasi.
  - Pakai `superpowers:verification-before-completion` sebelum mengklaim apa pun selesai.
  - Tes gagal yang tidak dimengerti: pakai `superpowers:systematic-debugging`, jangan menambal gejala.
  - Review akhir seluruh cabang sesuai executing-plans.
- **Ponytail.** Mode lazy senior dev:
  - Baca dulu kode nyata yang disebut di atas, lalu pakai ulang yang sudah ada (`_admin_json`, pola `_install`,
    `align_hash`, `gpu_lock`, `version_alignment`, `DbAlign`, `MIN_ARCORE_FRAMES`, `MAX_ARCORE_MEDIAN_RESIDUAL_M`,
    `MIN_HORIZONTAL_FRACTION`, pola fixture tes).
  - Tanpa dependensi baru. Tanpa abstraksi atau berkas di luar yang diminta rencana. Diff sekecil mungkin yang tetap
    benar.
  - Jalan pintas yang disengaja diberi komentar `ponytail:` beserta batas dan jalur perbaikannya.
  - Jalankan `ponytail-review` atas diff sebelum menulis laporan dan catat temuannya.
- **Lingkungan.** Jalankan `uv sync --locked` sekali di worktree ini. Kalau gagal karena jaringan atau sandbox, berhenti
  dan laporkan perintah serta pesannya. Jangan memasang paket dengan cara lain.
- **Garis dasar sebelum mulai.** Catat keluaran ringkas `uv run pytest -q` (jumlah lulus, gagal, dan dilewati) dan
  SHA-256 berkas yang akan diubah. Kalau ada tes yang sudah gagal sebelum kamu menyentuh apa pun, catat namanya dan
  jangan diperbaiki.
- **Commit.** Commit lokal satu per task di cabang `feat/mapset-server`, dengan pesan dari langkah commit rencana. Tanpa
  atribusi AI apa pun (tidak ada `Co-Authored-By`, tidak ada tautan sesi). Jangan push, jangan buat PR, jangan rebase,
  jangan ubah cabang lain.
- **Berkas teks.**
  - Berkas di worktree ini ber-EOL CRLF dan harus tetap CRLF, termasuk berkas baru. Cek dengan Python
    `open(p,'rb').read().count(b'\r\n')`. Jangan pakai `sed -i`.
  - Komentar dan docstring bahasa Indonesia, identifier bahasa Inggris, pesan galat API bahasa Inggris.
  - Tanpa em dash. Cek dengan `chr(0x2014)`.
- **Repo publik.** Jangan menaruh data gedung, foto, log lapangan, alamat internal, token, atau path lokal pribadi di
  kode, tes, fixture, maupun laporan yang ikut di-commit. Peta mini untuk tes dibuat sintetis di `tmp_path`.
- **Batas.**
  - Jangan menyentuh `web/`, `deploy/`, `spike/`, dan berkas `.env` apa pun.
  - Jangan menjalankan `docker compose config`.
  - Jangan menghubungi server lab atau layanan produksi.

## T. Tone (nada)

Lugas dan jujur. Pisahkan tiga tingkat bukti:
- **diuji otomatis**: tes unit dengan localizer palsu
- **dibuktikan dengan peta asli**: tes `needs_map`, hanya bila `EUTOPOS_MAP_DIR` tersedia di mesinmu
- **belum dibuktikan**: registrasi pada data lapangan dua lantai, perilaku GPU dan memori

Registrasi pada data lapangan nyata **tidak bisa** kamu buktikan. Jangan menulis seolah sudah. Laporan berbahasa
Indonesia, istilah teknis boleh Inggris.

## A. Audience (pembaca)

Claude memverifikasi ulang semua klaim: SHA-256 terhadap garis dasar, awalan byte tes lama, diff penuh per commit,
menjalankan tes dan ruff sendiri, dan membaca ledger Ruling. Setelah itu Bagus memutuskan push dan PR.

## R. Response (format keluaran)

Tulis `D:/wt/mapset-server/LAPORAN-MAPSET-1.md`. Berkas ini jangan di-commit. Isinya:

1. **Garis dasar:** perintah `uv sync`, jumlah tes lulus, gagal, dan dilewati, serta SHA-256 berkas sebelum diubah.
2. **Per task:**
   - commit (hash pendek) dan berkas yang diubah
   - nama tes baru, dengan kutipan baris hasil saat GAGAL dan saat LULUS
   - `Ruling:` beserta alasan dan biayanya bila salah
3. **Hasil akhir:** `uv run pytest -q` (ringkasan), `ruff check`, dan `ruff format --check`.
4. **Tes `needs_map` Task 6:** dijalankan atau dilewati, beserta alasannya.
5. **Temuan:** hasil `ponytail-review` dan review akhir executing-plans. Mana yang diperbaiki, mana yang ditunda.
6. **Pemeriksaan berkas:** CRLF dan em dash per berkas yang diubah atau dibuat, SHA-256 sesudah, `git status --short`,
   dan `git log --oneline cdf1088..HEAD`.
7. **Belum dibuktikan:** daftar hal yang belum dibuktikan dan saran langkah verifikasi untuk Claude dan Bagus.
