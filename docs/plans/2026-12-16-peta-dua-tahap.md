# Peta berpose dua tahap dan deteksi lompatan visual (rencana implementasi)

**Status:** dieksekusi, merged sebagai PR #157 (2026-12-17) dan ter-deploy. Dibangun ulang di PC lab: dua peta yang dulu ditolak kini lolos.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Koreksi kecil ARCore saat memindai diperbaiki oleh rekonstruksi, dan lompatan posisi yang nyata selalu ditolak.

**Architecture:** `reconstruct_posed` berjalan dua kali: verifikasi longgar untuk memperbaiki pose, lalu verifikasi ketat seperti sekarang. Pemeriksa baru mengukur posisi tiap foto menurut titik 3D foto sebelumnya pada peta akhir. Gerbang memakai ukuran itu, dan enam pemindaian nyata menjadi uji regresi.

**Tech Stack:** Python 3.12, pycolmap 4.2.1, hloc, NumPy, pytest. Tanpa dependensi baru.

## Masalah dan bukti

ARCore mengoreksi posisinya sambil berjalan. `frames.jsonl` menyimpan pose saat foto diambil, jadi foto sebelum dan sesudah koreksi berselisih 1 sampai 4 derajat. Verifikasi pertama memakai pose itu apa adanya dengan batas 4 px, sehingga semua titik bersama dibuang sebelum bundle adjustment sempat memperbaikinya. Peta lalu terlihat terputus dan gerbang menolaknya dengan `posed_inconsistent_block`.

Pada satu pemindaian, 657 dari 677 cocokan pasangan batas sah secara visual, tetapi tidak satu pun berada dalam 4 px menurut pose ARCore (median 20,6 px). Waktu fotonya sama dengan waktu koreksi ARCore di log ponsel.

Pengukuran 16 Des 2026 pada fitur dan cocokan asli enam pekerjaan (laptop, CPU):

| Pekerjaan | Komponen sekarang | Komponen dua tahap | Selisih posisi terbesar | Selisih putaran terbesar |
| --- | --- | --- | --- | --- |
| 38 | 557 | 561 | 0,33 m | 3,6 derajat |
| 39 | 616 | 612 | 0,55 m | 2,9 derajat |
| 40 | 259 | 260 | 0,22 m | 3,0 derajat |
| 41 (rusak) | 602 dan 23 | 600 dan 24 | **1,80 m** | 8,1 derajat |
| 42 | 180, 10, 20 | 201 | 0,24 m | **14,0 derajat** |
| 43 | 135 dan 83 | 217 | 0,13 m | 2,8 derajat |

Dua temuan yang membentuk rencana ini:

- **Foto dengan sedikit titik terputar bebas di tahap pertama.** Satu foto dengan 9 titik melenceng 9 derajat dan kesalahannya terbawa ke tahap kedua. Dengan mengikuti tetangga yang kuat, kesalahan itu hilang.
- **Dua tahap saja membuat pekerjaan 41 hampir lolos.** Batasnya berubah dari `inconsistent` menjadi `visual_gap`, yang hanya peringatan, dan lompatan 1,8 m di tempat lain tidak pernah dilaporkan. Karena itu Task 1 dan Task 2 harus masuk bersama.

## Global Constraints

- Angka yang dipatok: `COARSE_VERIFY_MAX_ERROR_PX = 16.0`, `VERIFY_MAX_ERROR_PX = 4.0` tetap, `WEAK_FRAME_POINTS = 50` tetap, `VISUAL_JUMP_M = 1.0`, `PHOTO_ROTATION_WARN_DEG = 10.0`, `MIN_JUMP_INLIERS = 30`. Tidak disetel ulang selama pengerjaan.
- Prior posisi di kedua tahap adalah posisi ARCore asli, bukan hasil tahap pertama.
- `pose_shift_m` tetap diukur terhadap pose ARCore asli.
- Jalur SfM inkremental (`posed_fallback`) dan keputusan gerbang untuk peta non-berpose tidak berubah.
- Pekerjaan lama tanpa kunci baru di `summary.json` tetap terbaca oleh gerbang dan dashboard.
- Repo publik: tanpa foto, data, atau nama gedung. Data uji nyata hanya dirujuk lewat variabel lingkungan `EUTOPOS_REGRESSION_DIR`.
- Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Lompatan nyata di pasangan yang gambarnya mirip: ditolak dengan nama fotonya. Task 2.
2. Foto lemah di awal, di akhir, dan beberapa berurutan: semuanya mengikuti tetangga kuat terdekat. Task 1.
3. Semua foto lemah di tahap pertama: pose ARCore asli dipakai, tanpa galat. Task 1.
4. Pergantian segmen (ARCore memulai kerangka baru): tidak dilaporkan sebagai lompatan. Task 2.
5. Tahap pertama gagal atau tidak konvergen: pekerjaan jatuh ke satu tahap seperti sekarang, dan alasannya tercatat. Task 1.

---

### Task 1: Rekonstruksi dua tahap

**Files:**
- Modify: `spike/posed_sfm.py`
- Test: `tests/test_posed_sfm.py` (tambah)

**Interfaces:**
- `reconstruct_posed(...)` mempertahankan tanda tangannya. Isi sekarang dipindah ke `_reconstruct_once(..., initial_poses, prior_poses, max_error)`.
- Produces: `def propagate_weak(refined: dict, arcore: dict, points: dict[str, int], refs: list[str], min_points: int = WEAK_FRAME_POINTS) -> dict` (murni). Untuk foto lemah `i` dan foto kuat terdekat `k` dalam urutan `refs`: `T_i = T_arcore_i * T_arcore_k^-1 * T_refined_k`. Jarak sama memilih foto sebelumnya.
- `stats` mendapat `"stages": {"coarse_weak_frames": int, "coarse_seconds": float, "fallback": str | None}`.

- [ ] **Step 1: Tulis tes yang gagal.**
  - `propagate_weak`: foto kuat tidak berubah. Foto lemah di awal, tengah, akhir, dan tiga berurutan mengikuti pose relatif ARCore terhadap foto kuat terdekat. Semua lemah mengembalikan pose ARCore. Pemilihan tetangga tidak melintasi pergantian segmen bila segmen diberikan.
  - Koridor sintetis dengan koreksi ARCore: sejak foto ke-6, seluruh pose ARCore diputar 2,2 derajat terhadap sumbu tegak dan digeser 7 cm. Hasilnya satu komponen tanpa batas. Pastikan tes ini gagal dengan kode sekarang.
  - Koridor sintetis dengan derau putar 1,0 derajat per foto (nilai bawaan `_build_synthetic_corridor`): `weak_frames_count == 0`. Kasus ini pernah dihindari dengan menurunkan derau menjadi 0,2 derajat. **Jangan menurunkan derau atau melonggarkan syaratnya.** Kalau tetap gagal setelah implementasi benar, berhenti dan laporkan angkanya.
  - Galat buatan di tahap pertama: hasil sama dengan satu tahap, `fallback` terisi.
- [ ] **Step 2:** `uv run pytest tests/test_posed_sfm.py -q` gagal.
- [ ] **Step 3:** Implementasi. Berkas sementara tahap pertama di folder sementara, bukan di `sfm/`.
- [ ] **Step 4:** Tes lulus, termasuk semua tes lama tanpa diubah.
- [ ] **Step 5: Commit** `feat(peta): rekonstruksi berpose dua tahap`

### Task 2: Deteksi lompatan visual dan gerbang

**Files:**
- Create: `spike/visual_jump.py`, `tests/test_visual_jump.py`
- Modify: `spike/run.py`, `spike/posed_sfm.py` (klasifikasi batas), `server/gate.py`
- Test: `tests/test_gate.py`, `tests/test_posed_sfm.py` (tambah)

**Interfaces:**
- Produces: `def check(model, features: Path, matches: Path, refs: list[str], segments: dict[str, object] | None) -> dict`:

```json
{"measured": 619, "skipped": 8, "max_position_m": 1.80, "max_rotation_deg": 8.1,
 "jumps": [{"frame_a": "000591.jpg", "frame_b": "000592.jpg", "position_m": 1.8, "rotation_deg": 8.1, "inliers": 534}],
 "rotation_outliers": []}
```

- Untuk tiap pasangan berurutan satu segmen: ambil cocokan yang titiknya di foto pertama punya titik 3D, hitung PnP foto kedua, bandingkan dengan posenya di peta. Lakukan dua arah dan ambil selisih posisi yang lebih kecil. Pasangan dengan kurang dari `MIN_JUMP_INLIERS` inlier dihitung di `skipped`. Acuan yang sudah dicoba: `acuan-claude/lompat.py` di folder data regresi.
- Disimpan di `summary["posed"]["visual_jump"]`.
- Gerbang: ada `jumps` berarti `reject` dengan kode `visual_jump` dan nama fotonya. Ada `rotation_outliers` berarti peringatan `photo_rotation_outlier`.
- Klasifikasi batas di `covisibility_split`: `raw_matches` adalah nilai terbesar dari pasangan mana pun yang melintasi batas dalam tiga foto di kedua sisi, termasuk foto yang jatuh di luar komponen besar. Sekarang satu foto yang terlepas di batas cukup untuk mengubah `inconsistent` menjadi `visual_gap`.

- [ ] **Step 1: Tulis tes yang gagal.** Koridor sintetis dengan geseran 2 m sejak foto ke-6 yang tidak bisa diperbaiki: `jumps` berisi pasangan itu. Geseran 0,3 m: kosong. Lompatan di pergantian segmen: kosong. Satu foto diputar 15 derajat: `rotation_outliers`. Gerbang: reject, peringatan, dan ringkasan lama tanpa kunci baru. Batas dengan satu foto terlepas tetap `inconsistent`.
- [ ] **Step 2:** Gagal.
- [ ] **Step 3:** Implementasi. Galat di pemeriksa tidak menggagalkan pekerjaan: dicatat sebagai `{"error": "..."}` dan gerbang memberi peringatan `visual_jump_unchecked`.
- [ ] **Step 4:** Tes lulus.
- [ ] **Step 5: Commit** `feat(gate): tolak lompatan posisi yang terlihat di foto`

### Task 3: Regresi dengan pemindaian nyata

**Files:**
- Create: `spike/regression_scans.py`, `tests/test_regression_scans.py`
- Modify: `docs/ci-cd.md`

**Interfaces:**
- `python spike/regression_scans.py [--jobs 43,42] [--out FOLDER]` membaca `EUTOPOS_REGRESSION_DIR`. Tiap pekerjaan berisi `capture/frames.jsonl`, `pairs-sfm.txt`, `kp1024-r1024/features.h5`, `matches.h5`, `summary.json`, dan `inspect.json`. Harapan ada di `harapan.json` (`keputusan`, `alasan`, `peringatan`). `keputusan` harus sama. `alasan` dan `peringatan` adalah kode yang wajib ada, kode lain boleh muncul.
- Menjalankan rekonstruksi dan pemeriksa yang sama dengan produksi, memanggil `gate.evaluate` dengan `inspect.json` yang ada, lalu mencetak tabel. Kode keluar 1 bila ada keputusan atau kode alasan yang berbeda, 2 bila data tidak ada.

- [ ] **Step 1: Tulis tes yang gagal** untuk pembanding harapan (murni) dan kode keluarnya, dengan data buatan.
- [ ] **Step 2:** Gagal.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Jalankan pada keenam pekerjaan. Semua harus sesuai harapan. **Kalau ada yang berbeda, jangan mengubah `harapan.json` atau ambang. Laporkan angkanya.**
- [ ] **Step 5:** Tulis di `docs/ci-cd.md`: perintah ini wajib dijalankan sebelum mengubah `spike/posed_sfm.py`, `spike/visual_jump.py`, atau `server/gate.py`, dan kenapa CI tidak menjalankannya (data gedung tidak boleh ada di repo publik).
- [ ] **Step 6: Commit** `test(peta): regresi dengan pemindaian nyata`

### Task 4: Bangun ulang pekerjaan dari foto yang sudah ada

**Files:**
- Modify: `server/manage.py`, `deploy/README.md`
- Test: `tests/test_manage_rebuild.py` (baru)

**Interfaces:**
- `python -m server.manage rebuild <job_id> [--name NAMA]` membuat pekerjaan baru di area yang sama dari `jobs/<id>/dataset` dan `capture/` peta lama, lewat format paket foto yang sama dengan unggahan aplikasi (`server/frame_package.py`), sehingga pose ikut dipakai. Pekerjaan lama, peta, dan fotonya tidak diubah.
- Ditolak dengan pesan jelas bila foto atau `frames.jsonl` sudah tidak ada, atau pekerjaan itu masih antre atau berjalan.

- [ ] **Step 1: Tulis tes yang gagal:** paket hasil terbaca oleh `frame_package.extract`, jumlah foto peta dan uji sama, `frames.jsonl` sama byte demi byte, pekerjaan lama tidak berubah, dan ketiga penolakan di atas.
- [ ] **Step 2:** Gagal.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** Tes lulus, lalu seluruh suite, `uv run ruff check .`, dan `uv run ruff format --check .`.
- [ ] **Step 5:** Tambahkan perintahnya ke `deploy/README.md`.
- [ ] **Step 6: Commit** `feat(manage): bangun ulang peta dari pekerjaan lama`

## Yang tidak diselesaikan rencana ini

- Peta yang bengkok perlahan (pekerjaan 39) tetap lolos. Itu butuh loop closure atau titik acuan terukur.
- Akurasi dalam meter tetap belum diukur.
- Peringatan titik fitur rendah di aplikasi Capture adalah pekerjaan terpisah.
