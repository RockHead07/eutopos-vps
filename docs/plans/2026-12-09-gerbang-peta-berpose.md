# Gerbang Publish untuk Peta Berpose ARCore, Rencana Implementasi (revisi 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Peta yang dibangun dari pose ARCore (`mapper: arcore_posed`) ditolak bila pose ARCore-nya melompat atau ada blok foto yang tidak konsisten dengan tetangganya. Sambungan yang hanya bertumpu pada ARCore (misalnya tangga) diberi peringatan.

**Architecture:** `spike/posed_sfm.py` menghitung dua jenis bukti dan menyimpannya di `summary.json` (`posed`):

1. **Lompatan ARCore**, dari `frames.jsonl` saja: kecepatan langkah antar-frame berurutan dalam satu segmen.
2. **Pecahan kovisibilitas peta akhir:**
   - Komponen terhubung dibentuk dari graf "dua foto berbagi >= 15 titik 3D".
   - Setiap batas antarkomponen diklasifikasikan memakai jumlah cocokan mentah antara frame yang bersebelahan:
     - cocokan banyak berarti foto-foto itu saling melihat tetapi posenya tidak cocok, jadi **tidak konsisten**;
     - cocokan sedikit berarti memang tidak ada jembatan visual, jadi **celah visual** (contoh: tangga).

`gate.evaluate` membaca bukti itu bila `mapper == "arcore_posed"`.

**Tech Stack:** Python 3.12, pycolmap 4.2.1, h5py, numpy, pytest.

**Spec:** tidak ada dokumen spec. Acuannya PR #143 dan pengukuran D1 (bagian Latar).

## Latar

**Revisi 1 gagal.** Rencana revisi 1 memakai "foto yang digeser BA > 1 m". Sinyal itu tidak bisa bekerja:
- Verifikasi dan triangulasi memakai pose ARCore tetap dengan batas 4 px.
- Akibatnya, track yang melintasi lompatan sudah terbuang sebelum BA, sehingga BA tidak pernah menggeser foto.

**Pengukuran D1** pada data nyata membandingkan job 30 bersih, job 30 dengan frame 192 sampai 218 digeser 3 m, dan job 29 bersih:

- **Statistik lama tidak menangkap apa pun.** Pergeseran BA, foto lemah, galat reproyeksi, residu ARCore, dan foto uji pada run rusak semuanya sama dengan run bersih. Gerbang memutuskan `publish`.
- **Rasio inlier per pasangan berurutan tidak memisahkan bersih dari rusak.**
  - Di data bersih pun, 11 sampai 17 pasangan bersebelahan (cocokan mentah >= 200) punya rasio pasca-BA di bawah 0,10.
  - Ringkasan global run bersih dan rusak nyaris identik.
- **Kecepatan langkah ARCore dalam satu segmen memisahkan dengan jelas.** Scan bersih: maksimum 0,29 sampai 0,31 m/s. Run rusak: tepat 3,2 dan 3,4 m/s di kedua batas blok.
- **Kovisibilitas akhir memisahkan dengan jelas.**
  - Blok rusak membentuk 3.470 titik "hantu" yang hanya dilihat blok itu.
  - Hanya 3 titik campuran yang menghubungkannya ke foto lain.
  - Frame bersebelahan di batasnya (191/192 dengan 448 cocokan mentah, 218/219 dengan 344) berbagi 0 titik 3D.
  - Celah tangga asli job 29 (frame 430/431) hanya punya 2 cocokan mentah.

**Ambang tidak disetel dari D1:**
- 2 m/s berasal dari batas fisik orang berjalan sambil memindai (6x di atas maksimum data bersih).
- 15 titik bersama mengikuti ambang umum COLMAP untuk keterhubungan.
- 200 cocokan mentah dan 10 frame per komponen adalah angka awal yang berada jauh dari kedua sisi data D1.

## Global Constraints

- **Lompatan ARCore:**
  - Frame diurutkan menurut `t_ns`. Hanya pasangan berurutan **dalam segmen yang sama** yang dihitung.
  - `speed = jarak 3D posisi / (selisih t_ns / 1e9)`. Pasangan dengan selisih waktu <= 0 dilewati.
  - Disebut lompatan bila `speed > 2,0` m/s.
- **Kovisibilitas:**
  - Dua foto terhubung bila berbagi >= 15 titik 3D di model akhir. Komponen kecil (< 10 foto) diabaikan.
  - Batas antarkomponen diperiksa pada frame bersebelahan menurut urutan nama: frame `i` ada di satu komponen besar, frame `i+1` ada di komponen besar lain.
  - Batas itu **tidak konsisten** bila cocokan mentah pasangan itu di `matches.h5` >= 200. Selain itu **celah visual**. Pasangan yang tidak ada di daftar pasangan dihitung 0 cocokan.
- **Aturan gerbang** (hanya untuk `mapper == "arcore_posed"`):
  - Tolak `arcore_jump` bila jumlah lompatan > 0.
  - Tolak `posed_inconsistent_block` bila ada batas tidak konsisten.
  - Peringatan `visual_gap_bridged_by_arcore` bila hanya ada celah visual. Pesannya menyebut rentang frame, dan bahwa sambungannya hanya bertumpu pada ARCore.
  - Peringatan `posed_weak_frames` bila foto lemah (< 50 titik) > 10%.
  - Peringatan `posed_high_reprojection` bila galat reproyeksi rata-rata > 2,0 px.
  - `pose_shift_m` dan `pose_shift_over_1m_*` hanya dicatat. **Tidak ada aturan** atasnya.
- Statistik yang tidak ada (ringkasan lama) berarti tidak ada aturan, tidak ada galat. Peta inkremental tidak berubah perilakunya.
- Pesan gerbang dalam bahasa Inggris. Komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash, berkas CRLF. Tanpa dependensi baru.

## Keputusan perencana (untuk ditinjau Bagus)

- **Dua aturan tolak.** Keduanya punya pemisahan yang tegas di D1 dan alasan fisik yang jelas.
- **Sambungan tangga yang hanya bertumpu ARCore cukup diberi peringatan, bukan ditolak.** Itu memang cara peta tangga dibangun, dan menolaknya berarti tangga tidak pernah bisa dipetakan. Peringatan membuat batas yang diketahui itu terlihat di dashboard.
- **Lompatan lintas segmen** (relokalisasi setelah tracking putus) tidak dicek lewat kecepatan, karena selisih waktunya panjang. Lompatan seperti itu tertangkap oleh kovisibilitas bila frame di kedua sisinya saling melihat.

## Review Focus

1. **Frame dengan `t_ns` sama atau mundur.** Tidak boleh terjadi bagi dengan nol, dan tidak dihitung sebagai lompatan. Tes di Task 1.
2. **Foto lemah tunggal yang terputus** (komponen berukuran 1). Diabaikan, tidak memicu tolak. Tes di Task 2.
3. **Job 29 bersih** (celah tangga asli). Hasilnya `publish` dengan peringatan `visual_gap_bridged_by_arcore`, bukan tolak. Dibuktikan di Task 4.
4. **Ringkasan berpose lama tanpa field baru.** Tidak ada aturan, tidak ada galat. Tes di Task 3.
5. **Pasangan batas yang tidak ada di daftar pasangan.** Dihitung 0 cocokan, jadi celah visual. Tes di Task 2.

---

### Task 1: Lompatan ARCore dan statistik dasar

**Files:**
- Modify: `spike/posed_sfm.py`, `spike/run.py` (meneruskan hasil ke `posed` di summary)
- Test: `tests/test_posed_sfm.py`

**Interfaces:**
- Produces:
  - `arcore_jumps(frames: list[dict], max_speed: float = MAX_ARCORE_SPEED_MPS) -> dict` dengan kunci `max_speed_mps: float`, `jump_count: int`, dan `jumps: list[{"frame_a": str, "frame_b": str, "speed_mps": float}]`. Nama frame adalah nama dasar file.
  - `posed_inputs` ikut mengembalikan `"arcore_jumps"` di dict hasilnya. `run.py` menaruhnya di `summary["posed"]["arcore_jumps"]`.
  - Konstanta `MAX_ARCORE_SPEED_MPS = 2.0`.
  - Perubahan yang belum di-commit dari revisi 1 (`weak_frames_*`, `pose_shift_over_1m_*`, `WEAK_FRAME_POINTS`, `POSE_SHIFT_LIMIT_M`) **dipertahankan**. Tes `test_stats_report_local_pose_jump` **dihapus**, karena menguji rancangan yang terbukti salah. Tes bersih diperbaiki dengan memakai derau rotasi 0,2 derajat (alasan: derau 1 derajat per kamera yang independen tidak realistis untuk ARCore, yang drift-nya lambat). Catat ini sebagai `Ruling:`.

- [ ] **Step 1: Tulis tes yang gagal:**
  - `test_arcore_jumps_detects_teleport`: 10 frame satu segmen, 0,1 m tiap 1 s. Frame 5 dan 6 digeser 3 m. Assert `jump_count == 2` dan pasangannya `(4,5)` dan `(6,7)`.
  - `test_arcore_jumps_ignores_segment_boundary`: lompatan 5 m antara frame terakhir segmen 0 dan frame pertama segmen 1. Assert `jump_count == 0`.
  - `test_arcore_jumps_skips_zero_dt`: dua frame dengan `t_ns` sama. Tidak ada galat dan tidak dihitung.
  - `test_stats_report_shift_and_weak_frames_clean`: pakai derau rotasi 0,2 derajat. Assert seperti sekarang.
- [ ] **Step 2: Jalankan, pastikan gagal.** Expected: FAIL.
- [ ] **Step 3: Implementasi.** Field `t_ns` dan `segment` dibaca dari `frames.jsonl`. Bila salah satunya tidak ada di frame mana pun, `arcore_jumps` mengembalikan `jump_count == 0` dengan `"skipped": "no_timing"`.
- [ ] **Step 4: Jalankan** `tests/test_posed_sfm.py`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(spike): deteksi lompatan ARCore dan statistik foto lemah di peta berpose"`.

### Task 2: Pecahan kovisibilitas

**Files:**
- Modify: `spike/posed_sfm.py` (`reconstruct_posed` memanggilnya pada `final_model`)
- Test: `tests/test_posed_sfm.py`

**Interfaces:**
- Produces:
  - `covisibility_split(model, matches_path: Path, refs: list[str], min_shared: int = MIN_SHARED_POINTS, min_component: int = MIN_COMPONENT_FRAMES, min_raw: int = MIN_BOUNDARY_RAW_MATCHES) -> dict` dengan kunci:
    - `components: list[{"frames": int, "first": str, "last": str}]` (komponen besar saja, terurut);
    - `boundaries: list[{"frame_a": str, "frame_b": str, "raw_matches": int, "kind": "inconsistent" | "visual_gap"}]`.
  - Stats `reconstruct_posed` mendapat `"covisibility"` berisi dict itu.
  - Konstanta: `MIN_SHARED_POINTS = 15`, `MIN_COMPONENT_FRAMES = 10`, `MIN_BOUNDARY_RAW_MATCHES = 200`.
  - Cocokan mentah dibaca dari `matches.h5` dengan `names_to_pair` hloc, termasuk urutan terbalik.

- [ ] **Step 1: Tulis tes yang gagal**, memakai model pycolmap sintetis buatan tangan (tanpa triangulasi). Titik 3D dengan track ditentukan, dan `matches.h5` kecil:
  - `test_single_component`: 20 foto, tiap foto berbagi 30 titik dengan tetangganya. Assert 1 komponen, 0 batas.
  - `test_inconsistent_block`: foto 8 sampai 18 hanya berbagi titik di antara mereka sendiri. Cocokan mentah 7-8 dan 18-19 = 400. Assert ada dua batas dengan `kind == "inconsistent"`.
  - `test_visual_gap`: 25 foto, terbagi dua komponen di 12/13. Cocokan mentah 12-13 = 2. Assert satu batas `visual_gap`.
  - `test_missing_pair_is_gap`: sama seperti di atas, tetapi pasangan 12-13 tidak ada di `matches.h5`. Assert `visual_gap`, `raw_matches == 0`.
  - `test_lonely_weak_frame_ignored`: satu foto tanpa titik bersama di tengah urutan. Assert 1 komponen dan 0 batas.
- [ ] **Step 2: Jalankan, pastikan gagal.** Expected: FAIL.
- [ ] **Step 3: Implementasi.** Bangun graf dari track titik 3D (pasangan gambar dalam satu track). Hitung titik bersama per pasangan. Cari komponen terhubung dengan union-find. Untuk setiap `i` berurutan di `refs` yang berada di dua komponen besar berbeda, catat batasnya. Foto dari komponen kecil dilewati: yang dibandingkan adalah foto besar terakhir sebelumnya dan foto besar berikutnya.
- [ ] **Step 4: Jalankan.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(spike): deteksi blok foto yang terputus secara visual di peta berpose"`.

### Task 3: Aturan gerbang

**Files:**
- Modify: `server/gate.py`
- Test: `tests/test_gate.py`

**Interfaces:**
- Consumes: `summary["run"]["mapper"]`, `summary["run"]["posed"]["arcore_jumps"]`, `["covisibility"]`, `["weak_frames_percent"]`, `["mean_reprojection_error_px"]`.
- Produces:
  - Alasan tolak baru: `arcore_jump`, `posed_inconsistent_block`.
  - Peringatan baru: `visual_gap_bridged_by_arcore`, `posed_weak_frames`, `posed_high_reprojection`.
  - Konstanta: `MAX_WEAK_FRAMES_PERCENT = 10`, `MAX_REPROJECTION_PX = 2.0`.

- [ ] **Step 1: Tulis tes yang gagal.** Helper `summary(..., run=None)`. Semua kasus memakai parts `[480]` dan 8/8 foto uji:
  - `incremental-unchanged`: `publish`, `[]`.
  - `posed-clean`: 0 lompatan, 1 komponen. `publish`, `[]`, tanpa peringatan.
  - `posed-jump`: `jump_count 2`. `reject`, `["arcore_jump"]`.
  - `posed-inconsistent`: satu batas `inconsistent`. `reject`, `["posed_inconsistent_block"]`.
  - `posed-stairs-gap`: satu batas `visual_gap`. `publish`, `[]`, dengan peringatan `visual_gap_bridged_by_arcore` yang pesannya memuat kedua nama frame batas.
  - `posed-legacy-stats`: `posed` tanpa field baru. `publish`, `[]`.
  - `posed-and-arcore`: lompatan ditambah align 9,0%. `reject`, `["arcore_misaligned", "arcore_jump"]`.
  - `test_posed_quality_warnings`: foto lemah 14,0% dan reproyeksi 2,4. Peringatan `["posed_weak_frames", "posed_high_reprojection"]`, keputusan `publish`.
- [ ] **Step 2: Jalankan, pastikan gagal.** `uv run pytest tests/test_gate.py -v`. Expected: FAIL.
- [ ] **Step 3: Implementasi** setelah aturan ARCore. Urutan alasan: `map_fragmented`, `arcore_misaligned`, `arcore_jump`, `posed_inconsistent_block`, lalu alasan foto uji. Pesan menyebut nama frame dan angka.
- [ ] **Step 4: Jalankan** `tests/test_gate.py` dan `ruff`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(gate): tolak peta berpose dengan lompatan ARCore atau blok tak konsisten"`.

### Task 4: Bukti pada data nyata (PC lab, tanpa menyentuh produksi)

**Files:** tidak ada perubahan kode.

- [ ] **Step 1:** Seluruh suite: `ruff check`, `ruff format --check`, `python -m pytest -q` di image tes. Expected: lulus.
- [ ] **Step 2:** Empat run pipeline penuh dengan kode akhir. Aturan lab sama dengan D1.

  | Run | Expected |
  |---|---|
  | `j30-bersih` | `publish`, 0 lompatan, 0 batas |
  | `j30-rusak-lokal` (192 sampai 218 digeser +3 m X) | `reject`, dengan `arcore_jump` dan `posed_inconsistent_block` |
  | `j29-bersih` | `publish` dengan peringatan `visual_gap_bridged_by_arcore` di sekitar 430/431, tanpa tolak |
  | `j29-rusak-kaku` (431 sampai 706 digeser +3 m X) | `publish` dengan peringatan yang sama. Ini batas yang diketahui. Lompatan tidak terlihat, karena geseran kaku di seberang celah tidak menimbulkan langkah cepat dalam satu segmen. **Laporkan apa adanya.** |

- [ ] **Step 3: Aturan berhenti.** Bila `j30-bersih` atau `j29-bersih` ditolak, atau `j30-rusak-lokal` tidak ditolak, **berhenti dan laporkan**. Jangan ubah ambang.
- [ ] **Step 4:** Hapus hanya folder sementara milik task ini.
