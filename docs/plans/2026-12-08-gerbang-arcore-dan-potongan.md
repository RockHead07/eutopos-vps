# Gerbang Publish: Residu ARCore per Foto dan Potongan Kecil, Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gerbang publish menolak peta yang sebagian fotonya melenceng jauh dari pose ARCore, dan tidak lagi menolak peta hanya karena ada potongan sepele beberapa frame.

**Architecture:** `quick_align.from_arcore` sudah menghitung galat per foto terhadap Sim3 ARCore tetapi hanya menyimpan median dan maksimum. Rencana ini menambah persentase foto bergalat di atas 1 m, meneruskannya lewat `worker.align_capture` ke `summary["align"]`, lalu `gate.evaluate` memakainya. Potongan peta di bawah 10 frame menjadi peringatan, bukan alasan tolak. Peringatan disimpan di field baru `warnings` pada keputusan gerbang dan ditampilkan di simpul Gate dashboard.

**Tech Stack:** Python 3.12, numpy, pycolmap 4.2.1, pytest, Next.js/TypeScript (`node --test`).

**Spec:** tidak ada dokumen spec di repo. Dasarnya uji riset 8 Des 2026 (data gedung, sengaja tidak masuk repo). Ringkasannya ada di bagian Latar di bawah, dan itulah acuan rencana ini.

## Latar (temuan yang menjadi dasar)

- Scan multi-lantai yang terlipat bisa lolos penyelarasan ARCore. Pada satu scan, 39% foto (275 dari 706) berada sekitar 4 m dari posisi ARCore-nya, tetapi median residu hanya 0,166 m, di bawah batas `MAX_ARCORE_MEDIAN_RESIDUAL_M = 0,25`. Median tidak melihat ekor.
- Dua scan ditolak dengan alasan `map_fragmented` padahal potongan keduanya hanya 2 dan 3 frame. Peta utamanya utuh (703 dan 479 frame).

## Global Constraints

- Ambang: foto "melenceng" bila galat 3D terhadap Sim3 ARCore `> 1,0` m. Tolak bila persentasenya `> 5` (persen, dari foto yang cocok).
- Potongan dianggap nyata bila `frames >= 10`. Potongan pertama di `inspect.parts` (peta utama) selalu nyata.
- Peringatan tidak mengubah keputusan. `publish` tetap `publish` walau ada peringatan.
- Peta tanpa `frames.jsonl` atau penyelarasan yang gagal tidak terkena aturan ARCore (tidak ada angka, tidak ada aturan).
- Pesan gerbang berbahasa Inggris, sama dengan pesan yang sudah ada. Komentar kode bahasa Indonesia, identifier bahasa Inggris, tanpa em dash, berkas CRLF.
- Tanpa dependensi baru.
- Tes Python yang mengimpor pycolmap dijalankan di image tes Docker:
  `docker build -f deploy/Dockerfile --target test -t eutopos-test .` lalu
  `docker run --rm eutopos-test python -m pytest <berkas> -v`. Tes gerbang murni boleh `uv run pytest`.

## Keputusan perencana (untuk ditinjau Bagus)

- **Aturan berlaku juga saat penyelarasan dilewati karena median tinggi** (`status: skipped, reason: residual_too_high`). Angkanya tetap dihitung, jadi tidak ada alasan membiarkan peta seperti itu lolos.
- **Median tinggi sendiri tetap tidak menjadi alasan tolak atau tahan.** Perilaku itu tidak diubah di sini, karena tidak diminta dan bisa mengubah nasib peta satu lantai yang selama ini lolos.
- **`inspect.parts` lama tanpa field `frames`** dianggap potongan nyata (sikap aman, sama dengan perilaku sekarang).

## Review Focus

1. **Lebih dari separuh foto melenceng.** RANSAC Sim3 lalu menempel ke kelompok yang salah, sehingga yang "melenceng" adalah kelompok lain. Persentasenya tetap di atas 5 dan peta tetap ditolak. Tes: `test_majority_shift_still_reports_over_threshold` di Task 1.
2. **Tepat 5,0 persen.** Tidak ditolak (aturannya `> 5`). Tes: kasus `arcore-exactly-5` di Task 2.
3. **Peta utama sendiri di bawah 10 frame.** Tetap dihitung nyata, jadi satu peta kecil tanpa potongan lain tetap `publish`, dan peta kecil ditambah potongan 50 frame tetap `reject`. Tes: kasus `tiny-main-plus-real-part` di Task 2.
4. **`summary["align"]` berisi `status: failed`** tanpa angka persentase. Tidak ada aturan ARCore yang berlaku dan tidak ada galat. Tes: kasus `align-failed` di Task 2.
5. **Dashboard job lama tanpa `warnings`.** Simpul Gate tetap tampil seperti sekarang. Tes: tes yang sudah ada di `pipelineGraph.test.ts` tetap lulus, ditambah kasus baru di Task 3.

---

### Task 1: Persentase foto melenceng di penyelarasan ARCore

**Files:**
- Modify: `server/quick_align.py` (`from_arcore`, konstanta baru)
- Modify: `server/worker.py` (`align_capture`)
- Test: `tests/test_quick_align.py`, `tests/test_worker.py`

**Interfaces:**
- Produces: konstanta `quick_align.MISALIGNED_RESIDUAL_M = 1.0`. Hasil `from_arcore(...)` mendapat dua field baru: `residual_over_1m_count: int` dan `residual_over_1m_percent: float` (dibulatkan 1 desimal, dari `matched_frames`). `align_capture(map_dir)` menyalin keduanya ke dict ringkasan, baik pada `status: applied` maupun `status: skipped` karena median tinggi.

- [ ] **Step 1: Tulis tes yang gagal** di `tests/test_quick_align.py`, memakai pola data sintetis yang sudah ada di berkas itu (pusat model = posisi ARCore yang ditukar sumbunya, ditambah gangguan):
  - `test_reports_percent_of_frames_over_one_metre`: 100 frame, 10 di antaranya posisi model digeser 4 m pada sumbu tinggi. Assert `result["residual_over_1m_count"] == 10` dan `result["residual_over_1m_percent"] == 10.0`.
  - `test_clean_alignment_reports_zero_percent`: 100 frame tanpa geseran. Assert `residual_over_1m_percent == 0.0`.
  - `test_majority_shift_still_reports_over_threshold`: 100 frame, 60 digeser 4 m. Assert `residual_over_1m_percent > 5`.
- [ ] **Step 2: Jalankan, pastikan gagal.** `docker run --rm eutopos-test python -m pytest tests/test_quick_align.py -v`. Expected: FAIL `KeyError: 'residual_over_1m_count'`.
- [ ] **Step 3: Implementasi.** Di `from_arcore`, dari `errors` yang sudah ada: `count = int((errors > MISALIGNED_RESIDUAL_M).sum())`, persen `round(100 * count / len(errors), 1)`. Tambahkan ke dict sebelum `validate_align` (validator mengabaikan field tambahan, pastikan dengan tes Step 1).
- [ ] **Step 4: Tulis tes worker** di `tests/test_worker.py`: `test_align_capture_carries_misaligned_percent` dengan `quick_align.from_arcore` dan `load_model` di-monkeypatch untuk mengembalikan hasil bermedian 0,166 dan `residual_over_1m_percent` 39,0. Assert ringkasan `align_capture` berisi `residual_over_1m_percent == 39.0` dan `status == "applied"`. Kasus kedua dengan median 0,42: assert `status == "skipped"` dan persennya tetap ada.
- [ ] **Step 5: Implementasi** di `align_capture`: masukkan `residual_over_1m_count` dan `residual_over_1m_percent` ke dict `summary` yang sudah dibangun sebelum pemeriksaan median.
- [ ] **Step 6: Jalankan.** `docker run --rm eutopos-test python -m pytest tests/test_quick_align.py tests/test_worker.py -v`. Expected: PASS.
- [ ] **Step 7: Commit.** `git add server/quick_align.py server/worker.py tests/test_quick_align.py tests/test_worker.py` lalu `git commit -m "feat(align): catat persentase foto yang melenceng lebih dari 1 m dari ARCore"`.

### Task 2: Aturan gerbang baru dan peringatan

**Files:**
- Modify: `server/gate.py`
- Test: `tests/test_gate.py`

**Interfaces:**
- Consumes: `summary["align"]["residual_over_1m_percent"]` dari Task 1 (boleh tidak ada).
- Produces: konstanta `gate.MIN_PART_FRAMES = 10`, `gate.MAX_MISALIGNED_PERCENT = 5`. `Verdict` mendapat field `warnings: tuple[Reason, ...] = ()`. `as_dict(v)` menambah kunci `"warnings": [{"code", "message"}, ...]` (selalu ada, boleh kosong). Kode alasan baru: `arcore_misaligned` (tolak), kode peringatan baru: `small_fragments`.

- [ ] **Step 1: Tulis tes yang gagal.** Ubah helper `summary(...)` di `tests/test_gate.py` agar menerima `parts` sebagai daftar jumlah frame (contoh `[703, 2]`) dan `align` opsional. Kasus baru di `test_gate_decisions` (id, data, decision, codes):
  - `tiny-fragment`: parts `[703, 2]`, 12/12 diterima. `publish`, reasons `[]`.
  - `real-fragment`: parts `[430, 276]`. `reject`, `["map_fragmented"]`.
  - `tiny-main-plus-real-part`: parts `[5, 50]`. `reject`, `["map_fragmented"]`.
  - `arcore-misaligned`: parts `[706]`, align `{"status": "applied", "residual_over_1m_percent": 39.0}`. `reject`, `["arcore_misaligned"]`.
  - `arcore-exactly-5`: persen `5.0`. `publish`, `[]`.
  - `arcore-skipped-high-median`: align `{"status": "skipped", "reason": "residual_too_high", "residual_over_1m_percent": 31.3}`. `reject`, `["arcore_misaligned"]`.
  - `align-failed`: align `{"status": "failed", "reason": "x"}`. `publish`, `[]`.
  - `legacy-parts-without-frames`: `parts` berupa `[{}, {}]` seperti helper lama. `reject`, `["map_fragmented"]`.
  Tes terpisah:
  - `test_tiny_fragments_become_warning`: parts `[703, 2, 3]`. Assert `[w.code for w in v.warnings] == ["small_fragments"]` dan pesan memuat `2` (jumlah potongan) dan `5` (jumlah frame).
  - `test_as_dict_has_warnings_key`: `gate.as_dict(v)["warnings"] == []` untuk peta bersih.
  - Perbarui `test_as_dict_is_json_safe` agar mengharapkan kunci `warnings`.
- [ ] **Step 2: Jalankan, pastikan gagal.** `uv run pytest tests/test_gate.py -v`. Expected: FAIL.
- [ ] **Step 3: Implementasi** di `evaluate(summary)`. Potongan nyata = potongan pertama, ditambah potongan lain yang `frames >= MIN_PART_FRAMES` atau tidak punya field `frames`. `map_fragmented` bila potongan nyata `> 1`, pesannya menyebut jumlah potongan nyata. Potongan kecil sisanya menjadi peringatan `small_fragments` dengan pesan `"{n} tiny disconnected parts ({frames} frames) were ignored"`. Aturan ARCore: ambil `residual_over_1m_percent` dari `summary.get("align") or {}`; bila berupa angka berhingga dan `> MAX_MISALIGNED_PERCENT`, tambahkan `arcore_misaligned` dengan pesan `"{p}% of photos are more than 1 m from their ARCore position; at most 5% is allowed"`. Keputusan `reject` bila ada `map_fragmented`, `low_acceptance`, atau `arcore_misaligned`. Urutan alasan: `map_fragmented`, `arcore_misaligned`, lalu alasan foto uji.
- [ ] **Step 4: Jalankan.** `uv run pytest tests/test_gate.py -v`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(gate): tolak peta yang melenceng dari ARCore, potongan kecil jadi peringatan"`.

### Task 3: Peringatan gerbang di dashboard

**Files:**
- Modify: `web/lib/api.ts` (`GateSummary`, tipe `gate` di ringkasan laporan)
- Modify: `web/lib/pipelineGraph.ts` (blok "Sesuaikan Gate")
- Test: `web/lib/pipelineGraph.test.ts`

**Interfaces:**
- Consumes: `summary.gate.warnings` dari Task 2 (opsional di job lama).
- Produces: `GateSummary.warnings?: GateReason[]`.

- [ ] **Step 1: Tulis tes yang gagal** di `pipelineGraph.test.ts`: `gate publish with warnings shows warning text`, job dengan `gate: { decision: "publish", reasons: [], warnings: [{ code: "small_fragments", message: "2 tiny disconnected parts (5 frames) were ignored" }], queries: 12, accepted: 12 }`. Assert `nodes.gate.state === "done"` dan `nodes.gate.reasonText` memuat `"tiny disconnected parts"`.
- [ ] **Step 2: Jalankan, pastikan gagal.** Dari `web/`: `node --test lib/pipelineGraph.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementasi.** Tambah `warnings?: GateReason[]` di tipe. Pada cabang `publish`, `coreReasons.gate` = pesan peringatan digabung `"; "`, atau `null` bila tidak ada. Cabang `hold` dan `reject` menambahkan pesan peringatan setelah alasan.
- [ ] **Step 4: Jalankan.** `node --test lib/pipelineGraph.test.ts` dan `npx tsc --noEmit -p .`. Expected: PASS, tanpa galat tipe.
- [ ] **Step 5: Commit.** `git commit -m "feat(web): tampilkan peringatan gerbang di simpul Gate"`.

### Task 4: Verifikasi pada keputusan nyata (tanpa menyentuh produksi)

**Files:** tidak ada perubahan kode. Laporan di deskripsi PR.

- [ ] **Step 1:** Jalankan seluruh tes: `uv run --locked ruff check .`, `uv run --locked ruff format --check .`, image tes Docker `python -m pytest -q`, dan `node --test` untuk `web/lib/*.test.ts`. Expected: semua lulus.
- [ ] **Step 2:** Di PC lab, hanya baca: untuk job 29 dan 30, muat `summary` job dari database produksi (SELECT saja) beserta folder petanya, hitung ulang `align_capture` dengan kode baru di container sekali pakai (`docker run --rm`, `/maps` dipasang hanya baca), lalu jalankan `gate.evaluate`. Expected: job 29 `reject` dengan `arcore_misaligned` (sekitar 39%), job 30 `reject` dengan `arcore_misaligned`, keduanya **tanpa** `map_fragmented` dan dengan peringatan `small_fragments`. Jangan menulis ke database atau `/maps`.
- [ ] **Step 3:** Tulis angka Step 2 di deskripsi PR. Jangan cantumkan nama gedung, alamat internal, atau jalur pengguna.
