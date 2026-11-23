# Brief serah terima: paket foto berpose dan penyelarasan otomatis (Fase C-server)

Ditulis 2026-11-19 untuk agen pelaksana. Kerangka CO-STAR. Diperiksa terhadap `origin/main` di `ea5a00d` (PR #107
gerbang dan #108 quick-align sudah masuk). Bila `origin/main` sudah maju, periksa ulang rujukan baris sebelum mulai.

Spesifikasi (wajib dibaca, belum ter-commit, baca dari checkout utama dengan path absolut, hanya baca):
`D:/Dev/Projects/eutopos-vps/docs/specs/2026-11-19-paket-foto-berpose-design.md`. Bila brief dan spesifikasi
bertentangan, spesifikasi menang; catat di laporan.

---

## C. Context (konteks)

eutopos-vps adalah VPS lokal untuk navigasi indoor: FastAPI, SQLModel, PostgreSQL, unggah resumable lewat tusd,
pekerja pembangun peta (hloc, pycolmap), dashboard Next.js static export. Production di PC lab **auto-deploy dari
`main`**, jadi apa pun yang di-merge langsung berjalan.

Keadaan kode yang relevan (sudah diverifikasi):
- `server/uploads.py`: `VideoIn` (`name`, `role` `"peta"|"uji"`, `size` <= `MAX_VIDEO_BYTES`), `JobIn` (maks
  `MAX_VIDEOS = 4`), `POST /api/jobs`. Hook tus `_pre_create` memberi ID unggahan buatan server dan path
  `UPLOADS / upload_id` (tanpa ekstensi); `_pre_finish` memeriksa ukuran di disk.
- `server/pipeline.py`: `ROLES = {"peta": ("mapping", 2.0), "uji": ("query", 0.5)}`; `extract_commands` memproses
  semua entri yang berupa berkas sebagai video; `copy_frame_dirs` menyalin entri folder (dari CLI).
- `server/worker.py` `process()`: `extract` (memanggil `stamp_recorded`, `copy_frame_dirs`, `extract_commands`,
  `delete_uploaded_videos`), `build`, `inspect`, `register`, `gate`, `finish`, `queue_splat`. Saat gagal,
  `delete_uploaded_videos` juga dipanggil (aturan privasi).
- `server/quick_align.py` (#108): `load_model`, `read_frames`, `from_arcore`, `warnings`,
  `MAX_ARCORE_MEDIAN_RESIDUAL_M = 0.25`. `server/alignment.py`: `install`, `validate_align` per metode.
- Dashboard `web/app/new/page.tsx` sekitar baris 65: Uppy `restrictions.allowedFileTypes: ["video/*"]`; sekitar baris
  454 membangun `videos` (`name`, `size`, `role`) untuk `api.createJob` (`web/lib/api.ts`). Tahap pipeline di
  `web/components/PipelineStageIndicator.tsx` (`PIPELINE_STAGES`, sudah memuat `gate` lewat i18n). Halaman job:
  `web/app/job/page.tsx`. i18n: `web/lib/i18n/id.ts` dan `en.ts`.
- Paket nyata untuk dicontoh (jangan disalin ke repo, berisi foto orang dan gedung): keluaran APK spike, folder
  `images/000001.jpg ...`, `frames.jsonl`, `meta.json`, `configs.json`.

## O. Objective (tujuan)

Terapkan spesifikasi bagian 3 sampai 6:

1. **Modul murni baru `server/frame_package.py`**:
   - `MAX_IMAGES = 1500`, `MAX_IMAGE_BYTES = 20 * 1024**2`, `MAX_TOTAL_BYTES = 3 * 1024**3`,
     `MAX_JSON_BYTES = 10 * 1024**2`.
   - `class PackageError(ValueError)` dengan atribut `code` (misalnya `unsafe_path`, `symlink`, `duplicate`,
     `unexpected_entry`, `not_jpeg`, `too_many_images`, `too_large`, `bad_frames`, `no_images`, `nested_folder`).
   - `extract(zip_path: Path, dest_images: Path, dest_meta: Path | None, require_frames: bool) -> int`: periksa semua
     entri dulu, baru menulis; tulis gambar ke `dest_images/NNNNNN.jpg`, JSON yang ada ke `dest_meta` (bila
     `dest_meta` tidak `None`); kembalikan jumlah gambar. Batas ukuran dihitung dari byte yang benar-benar dibaca
     saat menyalin (stream berpotongan), bukan dari header zip. Bila gagal di tengah, hapus berkas yang sudah
     ditulis olehnya. Pakai `zipfile` dan `shutil` dari stdlib.
2. **API** (`server/uploads.py`): `VideoIn.kind: Literal["video", "frames"] = "video"`. Di `create`: tolak (422)
   lebih dari satu entri `frames` per peran, dan campuran `frames` dengan `video` di peran yang sama. `VideoOut`
   ikut menampilkan `kind` (bawaan `"video"` untuk job lama).
3. **Pekerja** (`server/worker.py`, `server/pipeline.py`):
   - `extract_commands` dan `stamp_recorded` melewati entri `kind == "frames"`.
   - Fungsi baru (di `pipeline.py` atau `worker.py`) mengekstrak entri `frames` lewat `frame_package.extract` ke
     `dataset/<sub peran>`; paket peta wajib `frames.jsonl` dan JSON-nya ke `<map_dir>/capture/`; paket uji tidak
     wajib `frames.jsonl` dan JSON-nya tidak disimpan. `PackageError` menjadi galat tahap `extract` yang pesannya
     menyebut aturan yang dilanggar.
   - `delete_uploaded_videos` tetap menghapus berkas zip, termasuk saat gagal.
   - Tahap baru `align` setelah `register` dan **sebelum** `gate`, persis spesifikasi bagian 5. Semua galat di tahap
     ini ditangkap di dalam tahap itu sendiri dan dicatat di `summary["align"]`; job tetap lanjut.
4. **Dashboard**: halaman unggah menerima `.zip` selain video (`allowedFileTypes` ditambah `.zip` dan
   `application/zip`), mengirim `kind: "frames"` untuk `.zip`. Tahap `align` di `PIPELINE_STAGES` (label lewat i18n).
   Halaman job menampilkan `summary["align"]` (status, alasan, skala, foto cocok, residu, peringatan) tanpa angka
   karangan. Semua teks baru di `id.ts` dan `en.ts`.

## S. Style (gaya kerja)

- TDD per bagian: tes gagal dulu, lalu implementasi. Ikuti skill `superpowers:executing-plans` atau
  `superpowers:subagent-driven-development`.
- Baca `CLAUDE.md` repo lebih dulu (aturan 1 sampai 10: tanpa data karangan, verifikasi sebelum klaim, tanpa
  dependensi baru, kerjakan tepat yang diminta, aturan worktree).
- Pakai ulang `quick_align`, `alignment.install`, `run_dir`, dan pola tes yang ada. Jangan menulis penaksir Sim3 atau
  validator `frames.jsonl` kedua.
- Pemeriksa zip adalah kode keamanan: utamakan menolak daripada menebak.

Tes wajib:
- `tests/test_frame_package.py` (baru): paket sah (dengan dan tanpa satu folder pembungkus); satu tes penolakan untuk
  tiap kode `PackageError`, termasuk `../`, path absolut, backslash, entri symlink (atur `external_attr`), nama kembar,
  nama di luar pola, bukan JPEG, gambar melebihi batas, total melebihi batas dengan ukuran header yang dipalsukan
  lebih kecil (zip bomb), `frames.jsonl` merujuk gambar yang tidak ada, dua folder pembungkus. Tes bahwa paket yang
  ditolak tidak meninggalkan berkas di tujuan. Batas besar boleh diuji dengan `monkeypatch` pada konstanta.
- `tests/test_uploads.py`: `kind` bawaan `video`; dua paket `frames` untuk satu peran ditolak; campuran ditolak;
  `VideoOut` job lama tanpa `kind` tetap terbaca.
- `tests/test_worker.py`: job dengan paket peta dan uji (zip sintetis berisi JPEG kecil) mengisi `dataset/mapping`
  dan `dataset/query`, menyalin `capture/frames.jsonl`, menghapus zip; urutan tahap kini
  `[..., "register", "align", "gate"]` (perbarui assert daftar tahap yang ada dengan tepat, jangan dilonggarkan);
  `align` dilewati tanpa `frames.jsonl`; `from_arcore` yang melempar galat menghasilkan `status: "failed"` dan job
  tetap `done`; residu di atas ambang tidak memasang `align.json`; residu di bawah ambang memasangnya. `load_model`
  dan `from_arcore` boleh di-`monkeypatch` di tes pekerja (fungsi aslinya sudah dites di #108).

## T. Tone (nada)

Lugas dan jujur. Pisahkan "diuji unit" dari "dibuktikan dengan data nyata". Bahasa Indonesia, istilah teknis bahasa
Inggris, **tanpa em dash**.

## A. Audience (pembaca)

Bagus (pemilik repo) yang memutuskan commit, lalu Claude yang memverifikasi ulang secara mandiri (diff penuh, tes
sendiri, lalu uji paket spike nyata lewat dashboard di PC lab).

## R. Response (format keluaran)

Tulis `D:/wt/frame-package/LAPORAN-PAKET-FOTO.md` (jangan di-commit):
1. Garis dasar tes sebelum perubahan (perintah, `PYTHONPATH` bila perlu, output ringkas).
2. Per bagian (modul, API, pekerja, dashboard): berkas yang diubah, tes yang ditambah, output gagal lalu lulus.
3. Hasil akhir: `uv run ruff check .`, `uv run ruff format --check .`, `uv run pytest -q`, `npm run build` di `web/`.
4. Pemeriksaan browser: halaman unggah menerima `.zip` dan menolak tipe lain; halaman job menampilkan tahap dan
   `summary["align"]` (data SQLite sementara di luar repo, dibersihkan sesudahnya). Bila tidak bisa, tulis
   "TIDAK dibuktikan di browser".
5. Penyimpangan dari brief atau spesifikasi dan alasannya; usulan di luar lingkup.
6. SHA-256 semua berkas yang berubah; draf pesan commit (belum dijalankan).
7. Daftar yang tidak terbukti (unggahan paket nyata ke production pasti termasuk).

## Batas

- **Jangan commit, push, PR, atau merge.** Worktree baru:
  `git fetch && git worktree add -b feat/frame-package D:/wt/frame-package origin/main`. Jangan berpindah cabang atau
  mengubah berkas di checkout utama `D:/Dev/Projects/eutopos-vps`.
- **Jangan menyentuh PC lab** (ssh, docker, systemd), production, Cloudflare, tusd config, atau rahasia.
- Tanpa dependensi Python atau npm baru, tanpa migrasi Alembic, tanpa perubahan `deploy/`.
- Jangan mengubah `server/gate.py`, `server/active_map.py`, `server/quick_align.py`, atau `server/alignment.py`
  (hanya dipakai). Bila tampaknya perlu, berhenti dan tulis alasannya.
- Berkas yang boleh diubah: `server/frame_package.py` (baru), `server/uploads.py`, `server/pipeline.py`,
  `server/worker.py`, `tests/test_frame_package.py` (baru), `tests/test_uploads.py`, `tests/test_worker.py`,
  `web/app/new/page.tsx`, `web/lib/api.ts`, `web/components/PipelineStageIndicator.tsx`, `web/app/job/page.tsx`,
  `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`. Perlu berkas lain? Berhenti dan tulis alasannya.
- Jangan melonggarkan, menghapus, atau melewati (`skip`, `xfail`) tes lama. Assert lama yang berubah karena perilaku
  baru yang sah (daftar tahap) diganti nilai baru yang tepat dan disebut di laporan.
- Jangan menaruh foto nyata apa pun di repo; tes memakai JPEG sintetis kecil.

## Kriteria selesai

- Paket sah diproses menjadi peta lewat pipeline yang sama dengan video; paket jahat ditolak tanpa menulis di luar
  folder tujuan dan tanpa sisa berkas.
- Versi dari paket peta dengan `frames.jsonl` mendapat `align.json` `arcore_pose` bila residu di bawah ambang;
  kegagalan penyelarasan tidak menggagalkan job.
- Job video lama dan baru berperilaku sama seperti sebelumnya selain tahap `align` yang dilewati.
- Seluruh suite, `ruff`, dan `npm run build` hijau; laporan lengkap sesuai bagian R.
