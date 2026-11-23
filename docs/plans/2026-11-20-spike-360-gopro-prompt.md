# Prompt agen: Spike peta 360 GoPro Max, Task 1 dan Task 2

Kerjakan **hanya Task 1 dan Task 2** dari rencana
`D:/Dev/Projects/eutopos-vps/docs/plans/2026-11-20-spike-360-gopro.md` (belum ter-commit; baca dari path absolut itu,
hanya baca). Task 3 bukan tugasmu. Bila prompt ini dan rencana bertentangan, rencana menang; catat di laporan.

## C. Context
eutopos-vps adalah VPS lokal untuk navigasi indoor. Peta dibangun `spike/run.py` (hloc ALIKED + LightGlue, pycolmap)
dari folder frame; `spike/extract_frames.py` memilih frame tertajam per jendela waktu; `server/pipeline.py` memakai
pasangan berurutan `SEQ = 10` yang mengikuti urutan nama berkas. Foto uji dilokalisasi ke `results.csv` (kolom
`query`, `ok`, `inliers`, `center_xyz_model`; pembaca: `server/calibration.parse_results_csv`). `server/quick_align.py`
punya `read_frames` dan `from_arcore` (Sim3 dari pusat kamera ke pose ARCore, keluaran `align.json` metode
`arcore_pose`). pycolmap terpasang (4.2) membawa modul resmi `pycolmap.panorama` (`create_virtual_camera`,
`get_virtual_rotations`, `get_virtual_camera_rays`, `spherical_img_from_cam`, `PanoRenderType`), sama dengan
`python/pycolmap/panorama.py` di repo COLMAP. Pembimbing (Bu Evi) meminta kamera 360 dicoba; peta video ponsel sering
putus di tikungan menghadap dinding polos.

## O. Objective
- Task 1: `spike/pano_to_perspective.py` (pemotong video equirectangular menjadi pandangan perspektif, nama
  `fNNNNN_vKK.jpg`, `rig.json`, buang pandangan yang mengarah ke bawah secara bawaan, tolak masukan bukan 2:1).
- Task 2: `spike/scale_from_localized.py` (pusat kamera foto uji dari `results.csv` dipasangkan dengan `frames.jsonl`
  ARCore lewat `quick_align.from_arcore`).
Keduanya punya `--self-test` sintetis persis rencana.

## S. Style
Throwaway tapi jujur: sederhana, tanpa abstraksi. TDD per task. Baca dan ikuti `CLAUDE.md` repo. Pakai ulang
`pycolmap.panorama`, `extract_frames`, `calibration.parse_results_csv`, dan `quick_align`; jangan menulis ulang
geometri panorama atau Sim3.

## T. Tone
Lugas. Pisahkan "diuji unit" dari "dibuktikan dengan rekaman nyata". Bahasa Indonesia, istilah teknis Inggris, tanpa
em dash.

## A. Audience
Bagus yang merekam dengan GoPro Max, dan Claude yang memverifikasi kode lalu menjalankan Task 3 di PC lab.

## R. Response
Tulis `D:/wt/spike-360/LAPORAN-SPIKE-360.md` (jangan di-commit): berkas yang dibuat, output self-test gagal lalu
lulus, `uv run ruff check` dan `uv run ruff format --check` untuk kedua berkas, SHA-256, draf pesan commit, dan daftar
yang tidak terbukti (semua yang menyangkut rekaman GoPro nyata termasuk di sini).

## Batas
- Jangan commit, push, PR, atau merge. Worktree: `git fetch && git worktree add -b spike/gopro-360 D:/wt/spike-360
  origin/main`. Jangan berpindah cabang atau mengubah berkas di checkout utama.
- Berkas yang boleh dibuat: `spike/pano_to_perspective.py` dan `spike/scale_from_localized.py`. Perlu berkas lain?
  Berhenti dan tulis alasannya.
- Jangan mengubah `server/`, `web/`, `deploy/`, `pyproject.toml`, atau `uv.lock`. Tanpa dependensi baru.
- Jangan menyentuh PC lab, production, Cloudflare, atau rahasia.
- Jangan menaruh rekaman atau gambar nyata di repo; self-test memakai data sintetis.
