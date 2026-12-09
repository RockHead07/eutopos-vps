# Gerbang Publish untuk Peta Berpose ARCore, Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Peta yang dibangun dari pose ARCore (`mapper: arcore_posed`) punya pemeriksaan kesehatan sendiri. Gerbang menolak peta yang foto-fotonya harus digeser BA jauh dari pose ARCore, dan memberi peringatan untuk tanda lemah lainnya.

**Architecture:**
- **Statistik baru dari `reconstruct_posed`** (`spike/posed_sfm.py`):
  - persentase foto yang pusatnya digeser BA lebih dari 1 m dari pose ARCore;
  - persentase foto lemah (kurang dari 50 titik 3D).
- **Jalur data:** statistik itu masuk `summary.json` di bawah `posed`, lalu `worker` membawanya ke `summary["run"]["posed"]`.
- **`gate.evaluate`** membaca statistik itu hanya bila `summary["run"]["mapper"] == "arcore_posed"`.
- **Kenapa perlu aturan baru:** untuk peta berpose, aturan residu ARCore dari #142 hampir selalu lolos, karena peta dibangun dari ARCore. Yang bermakna adalah seberapa jauh bukti visual memaksa BA menggeser foto dari pose ARCore.

**Tech Stack:** Python 3.12, pycolmap 4.2.1, numpy, pytest.

**Spec:** tidak ada dokumen spec. Acuannya PR #143 (bagian Merge Danger) dan bagian Latar di bawah.

## Latar

- Pada dua scan uji, peta berpose punya angka berikut:
  - pergeseran pose oleh BA: median 0,027 sampai 0,037 m, maksimum 0,21 m;
  - galat reproyeksi: 1,64 sampai 1,65 px;
  - foto dengan kurang dari 50 titik: sekitar 4 sampai 5% (dari riset).
- **Kegagalan yang ingin ditangkap:** pose ARCore yang salah secara lokal, misalnya lompatan saat relokalisasi atau drift tajam, sementara foto di sekitarnya tetap terhubung secara visual. Dengan prior sigma 0,1 m, visual akan menarik foto-foto itu jauh dari ARCore, dan tarikan itulah yang diukur.
- **Batas yang diketahui dan tidak bisa ditangkap aturan ini:** bagian peta yang tidak punya satu pun track visual ke bagian lain. Contohnya sambungan tangga job 29 (0 track lintas sambungan). Kalau ARCore salah di sana, kesalahannya kaku dan konsisten, sehingga BA tidak menggeser apa pun. Batas ini dicatat, tidak diselesaikan di rencana ini.

## Global Constraints

- Aturan tolak (`posed_drift`): **persentase foto bergeser > 1,0 m oleh BA > 5**. Ambangnya sama dengan aturan ARCore di #142: konstanta `MISALIGNED_RESIDUAL_M` (1,0) dan `MAX_MISALIGNED_PERCENT` (5).
- Peringatan saja, tidak mengubah keputusan:
  - `posed_some_drift`: ada foto bergeser > 1 m tapi persentasenya ≤ 5;
  - `posed_weak_frames`: foto lemah (< 50 titik 3D) > 10%;
  - `posed_high_reprojection`: galat reproyeksi rata-rata > 2,0 px.
- Aturan ini berlaku hanya bila `mapper == "arcore_posed"`. Peta inkremental tidak berubah perilakunya.
- Statistik yang tidak ada (ringkasan lama) berarti tidak ada aturan, tidak ada galat.
- Pesan gerbang dalam bahasa Inggris. Komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash, berkas CRLF. Tanpa dependensi baru.
- Tes yang mengimpor pycolmap dijalankan di image tes Docker (tag sementara di PC lab, sama dengan tiket sebelumnya).

## Keputusan perencana (untuk ditinjau Bagus)

- **Hanya satu aturan tolak, sisanya peringatan.** Ambang 10% dan 2,0 px adalah angka awal yang belum divalidasi dengan banyak data, jadi sebaiknya tidak menolak peta.
- **Ambang tolak meminjam angka gerbang ARCore (1 m, 5%)**, bukan angka baru yang disetel dari dua scan.

## Review Focus

1. **Ringkasan job lama tanpa `mapper`.** Gerbang berperilaku persis seperti sekarang. Tes: kasus `incremental-unchanged` di Task 2.
2. **Peta berpose dengan `posed` tanpa field baru** (dibangun sebelum Task 1). Tidak ada aturan berpose, tidak ada galat. Tes: kasus `posed-legacy-stats` di Task 2.
3. **Tepat 5,0%.** Lolos, karena aturannya `> 5`. Tes: kasus `posed-drift-exactly-5` di Task 2.
4. **Peta berpose yang juga terkena aturan ARCore.** Kedua alasan muncul, urutannya `arcore_misaligned` lalu `posed_drift`. Tes di Task 2.
5. **Lompatan ARCore lokal yang nyata.** Gerbang menolak. Dibuktikan di Task 3 dengan data nyata yang pose ARCore-nya sengaja dirusak.

---

### Task 1: Statistik kesehatan di `reconstruct_posed`

**Files:**
- Modify: `spike/posed_sfm.py` (`reconstruct_posed`)
- Test: `tests/test_posed_sfm.py`

**Interfaces:**
- Produces: dict statistik `reconstruct_posed` mendapat field baru:
  - `pose_shift_over_1m_count: int`;
  - `pose_shift_over_1m_percent: float` (1 desimal, dari foto berpose);
  - `weak_frames_count: int`;
  - `weak_frames_percent: float` (foto dengan `image.num_points3D < WEAK_FRAME_POINTS`).

  Konstanta baru: `WEAK_FRAME_POINTS = 50`, `POSE_SHIFT_LIMIT_M = 1.0`.

- [ ] **Step 1: Tulis tes yang gagal** dengan koridor sintetis yang sudah ada:
  - `test_stats_report_shift_and_weak_frames_clean`: pose diganggu 5 cm. Assert `pose_shift_over_1m_count == 0`, `pose_shift_over_1m_percent == 0.0`, `weak_frames_count == 0`.
  - `test_stats_report_local_pose_jump`: dua kamera di tengah koridor posenya digeser 3 m ke samping, sisanya diganggu 5 cm. Assert `pose_shift_over_1m_count >= 1`.
    - Bila ternyata BA tidak menggeser kedua kamera itu lebih dari 1 m, **jangan ubah ambang**. Catat sebagai `Ruling:` beserta angka pergeseran nyatanya, dan ganti assert menjadi pergeseran maksimum dua kamera itu `> 0,5` m.
    - Bila itu pun tidak terpenuhi, berhenti dan laporkan.
- [ ] **Step 2: Jalankan, pastikan gagal.** Expected: FAIL `KeyError`.
- [ ] **Step 3: Implementasi** dari daftar `shifts` yang sudah ada di `reconstruct_posed`, ditambah `image.num_points3D` per gambar berpose pada `final_model`.
- [ ] **Step 4: Jalankan** `tests/test_posed_sfm.py`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(spike): catat foto yang digeser BA lebih dari 1 m dan foto lemah di peta berpose"`.

### Task 2: Aturan gerbang peta berpose

**Files:**
- Modify: `server/gate.py`
- Test: `tests/test_gate.py`

**Interfaces:**
- Consumes: `summary["run"]["mapper"]` dan `summary["run"]["posed"]` (Task 1). Konstanta `MAX_MISALIGNED_PERCENT` yang sudah ada.
- Produces:
  - Kode alasan baru `posed_drift` (tolak).
  - Kode peringatan baru `posed_some_drift`, `posed_weak_frames`, `posed_high_reprojection`.
  - Konstanta baru `MAX_WEAK_FRAMES_PERCENT = 10`, `MAX_REPROJECTION_PX = 2.0`.

- [ ] **Step 1: Tulis tes yang gagal.** Tambahkan argumen `run=None` pada helper `summary(...)`. Kasus baru di `test_gate_decisions` (id, run, decision, codes), semuanya dengan parts `[480]` dan 8/8 foto uji:
  - `incremental-unchanged`: run `{"mapper": "incremental"}`, `publish`, `[]`.
  - `posed-clean`: posed `{"pose_shift_over_1m_percent": 0.0, "pose_shift_over_1m_count": 0, "weak_frames_percent": 4.0, "mean_reprojection_error_px": 1.65}`, `publish`, `[]`.
  - `posed-drift`: persen 12,5, `reject`, `["posed_drift"]`.
  - `posed-drift-exactly-5`: persen 5,0, `publish`, `[]`.
  - `posed-legacy-stats`: posed tanpa field baru, `publish`, `[]`.
  - `posed-and-arcore`: posed persen 12,5 dan align persen 9,0, `reject`, `["arcore_misaligned", "posed_drift"]`.

  Tes peringatan terpisah:
  - `test_posed_warnings`: count 3, persen 0,6, foto lemah 14,0, reproyeksi 2,4. Assert kode peringatan `["posed_some_drift", "posed_weak_frames", "posed_high_reprojection"]` dan `decision == "publish"`.
- [ ] **Step 2: Jalankan, pastikan gagal.** `uv run pytest tests/test_gate.py -v`. Expected: FAIL.
- [ ] **Step 3: Implementasi** di `evaluate`, setelah aturan ARCore.
  - Hanya bila `run.get("mapper") == "arcore_posed"` dan `posed` berupa dict.
  - Nilai yang bukan angka berhingga diabaikan, sama seperti aturan ARCore.
  - Pesan:
    - `posed_drift`: `"{p}% of photos were moved more than 1 m from their ARCore pose by bundle adjustment; at most 5% is allowed"`.
    - Peringatan: kalimat sejenis yang menyebut angka dan ambangnya.
  - `posed_drift` ikut membuat keputusan `reject`.
- [ ] **Step 4: Jalankan** `uv run pytest tests/test_gate.py -v` dan `ruff`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(gate): aturan kesehatan untuk peta yang dibangun dari pose ARCore"`.

### Task 3: Bukti pada data nyata (PC lab, tanpa menyentuh produksi)

**Files:** tidak ada perubahan kode. Laporan di deskripsi PR, tanpa nama gedung, alamat internal, atau jalur pengguna.

- [ ] **Step 1:** Seluruh suite: `ruff check`, `ruff format --check`, `python -m pytest -q` di image tes. Expected: lulus.
- [ ] **Step 2: Run bersih.** Job 30 dan 29 dengan flag berpose, pola Task 5 rencana pipeline (image uji sementara, container sekali pakai, masukan hanya baca, keluaran ke folder riset). Expected: keduanya `publish`, `pose_shift_over_1m_count == 0`.
- [ ] **Step 3: Run rusak (simulasi penyebab, bukan efek).** Salin `frames.jsonl` job 30 ke folder kerja. Geser **posisi ARCore** frame 192 sampai 218 sejauh 3 m pada sumbu X Unity, dengan rotasi tetap. Ini mensimulasikan lompatan relokalisasi. Jalankan pipeline penuh dengan salinan itu, lalu jalankan gerbang.
  - Expected: `reject` dengan `posed_drift`, atau setidaknya `posed_some_drift`.
  - Catat `pose_shift_m`, `pose_shift_over_1m_count`, `mean_reprojection_error_px`, dan foto uji yang diterima.
  - Bila hasilnya `publish` tanpa peringatan, **jangan ubah ambang**. Laporkan angkanya. Itu berarti aturan ini belum cukup dan perlu dirancang ulang.
- [ ] **Step 4: Run rusak kaku di sambungan tangga** (mendokumentasikan batas yang diketahui). Salin `frames.jsonl` job 29 dan geser posisi frame 431 sampai 706 sejauh 3 m (X Unity). Jalankan pipeline dan gerbang, lalu catat hasilnya apa adanya. Hasil yang diharapkan: tidak tertangkap, karena 0 track lintas sambungan. Ini bukti batas, bukan kegagalan task.
- [ ] **Step 5:** Hapus hanya folder sementara milik task ini.
