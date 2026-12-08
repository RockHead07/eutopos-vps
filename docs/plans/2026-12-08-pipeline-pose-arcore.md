# Pipeline Peta dari Pose ARCore (V4), Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Untuk unggahan aplikasi Capture yang membawa pose ARCore, peta dibangun dari pose itu (triangulasi dengan pose tetap, lalu BA berprior), bukan dari SfM inkremental. Mode ini hidup hanya bila flag `EUTOPOS_POSED_SFM` dinyalakan.

**Architecture:** Modul baru `spike/posed_sfm.py` berisi konversi pose ARCore ke COLMAP, penyaring pasangan berbasis posisi, dan `reconstruct_posed` (model acuan dari pose ARCore, verifikasi geometri, triangulasi, BA berprior, triangulasi ulang). `spike/run.py` mendapat opsi `--arcore-poses`. Bila semua foto peta punya pose dan intrinsik sah, `run.py` memakai jalur ini. Bila tidak, ia kembali ke SfM inkremental dan mencatat alasannya. Keluaran (`sfm/`, `features.h5`, `summary.json`, hasil foto uji) sama persis dengan jalur lama, jadi inspect, register, align, gate, dan layanan lokalisasi tidak berubah. Worker meneruskan `capture/frames.jsonl` hanya bila flag hidup.

**Tech Stack:** Python 3.12, pycolmap 4.2.1, hloc (commit yang dipin di `deploy/Dockerfile`), h5py, numpy, pytest.

**Spec:** tidak ada dokumen spec di repo. Dasarnya uji riset V1 sampai V4 tanggal 8 Des 2026 (data gedung, sengaja tidak masuk repo). Ringkasan di bagian Latar adalah acuan rencana ini.

## Latar (temuan yang menjadi dasar)

- SfM inkremental pada scan multi-lantai: foto dari lantai berbeda dipasangkan karena mirip, dan peta terlipat sekitar 4 m. Pada lorong yang mirip di lantai yang sama, satu blok 27 foto bergeser 7 m karena PnP inkremental menempelkannya ke titik 3D yang salah sebelum BA sempat bekerja. Jeda tracking di bordes tangga memutus peta menjadi dua.
- Menyaring pasangan dan menambah prior ke SfM inkremental (V2, V3) memang membantu, tetapi butuh ambang jarak 5 m yang disetel dari data uji dan langkah penggabungan potongan.
- **V4** (rencana ini) membangun peta dari pose ARCore tanpa ambang buatan. Pada dua scan uji:
  - satu peta utuh (480 dan 706 foto);
  - 0 suspek salah lantai;
  - pasangan palsu yang berbagi titik 3D turun dari 56 jadi 1 (dari 62);
  - foto uji 8/8 dan 12/12;
  - waktu bangun 62 s (V3: 303 s);
  - holdout tiap foto ke-20 terlokalisasi rata-rata 5 cm dari pose ARCore-nya.
- Cara ini sejalan dengan Immersal (pose perangkat dipakai sebagai pose tetap saat menambah gambar ke peta) dan SiteMesh (triangulasi ulang dengan pose tetap, lalu BA berprior pose).
- Ada dua jebakan yang ditemukan saat uji:
  1. Di pycolmap 4.2.1, `hloc.triangulation.geometric_verification` menulis geometri dua-pandang dengan `config` UNDEFINED. `CorrespondenceGraph` mengabaikannya, sehingga triangulasi menghasilkan 0 titik.
  2. `K` ARCore di HP uji punya fokus sekitar 2% di atas hasil kalibrasi diri dan tanpa distorsi. Jadi intrinsik harus disempurnakan di BA.

## Global Constraints

- Konversi pose (Unity kidal Y-up ke COLMAP `cam_from_world`, kerangka gedung = `quick_align.unity_to_building`):
  `S = [[1,0,0],[0,0,1],[0,1,0]]`, `F = diag(1,-1,1)`, `R_u` = matriks dari `rotation_xyzw` (Hamilton), `c = S p`, `R_cw = F R_u^T S`, `t_cw = -R_cw c`.
- Pasangan (konfigurasi V1 yang diuji, urutan ini persis):
  1. retrieval `k=20` ditambah pasangan berurutan 10 (seperti sekarang);
  2. **buang** pasangan dengan `|selisih tinggi| > 1,8` m;
  3. **tambah** hingga 10 tetangga terdekat dengan jarak 3D `<= 3,0` m per foto.

  Pasangan tak berarah, tanpa duplikat, tanpa pasangan dengan diri sendiri. **Tidak ada penyaring jarak horizontal.**
- Prior posisi: pusat kamera di kerangka gedung, kovarians `diag(0,1^2, 0,1^2, 0,1^2)`, `CARTESIAN`, loss prior `TRIVIAL` (robust mati).
- Intrinsik awal: `SIMPLE_RADIAL`, `f = (fx+fy)/2`, `cx`, `cy` dari `K`, `k = 0`, ukuran dari `K.width` dan `K.height`. Saat triangulasi intrinsik tetap. Di BA, fokus dan parameter distorsi disempurnakan, titik pusat tidak.
- BA: backend Ceres, `max_num_iterations = 300`. Jenis terminasi dicatat di `summary.json`. Tidak konvergen bukan galat.
- Galat reproyeksi maksimum verifikasi geometri: `4,0` px.
- Versi: pycolmap 4.2.1 dan commit hloc di `deploy/Dockerfile`. Tes sintetis Task 2 adalah penjaga upgrade: bila upgrade mematahkan tambalan `config`, tes itu gagal.
- Flag `EUTOPOS_POSED_SFM` bawaan `0`. Rencana ini tidak menyalakannya di produksi. Itu keputusan Bagus setelah Task 5.
- Komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash, berkas CRLF. Tanpa dependensi baru.
- Semua API pycolmap dan hloc yang dipakai harus dicek dulu dengan `help()` di image tes. Nama di rencana ini adalah yang dipakai saat uji riset, tetapi tanda tangannya wajib dipastikan.
- Tes: `docker build -f deploy/Dockerfile --target test -t eutopos-test .` lalu `docker run --rm eutopos-test python -m pytest <berkas> -v`.

## Keputusan perencana (untuk ditinjau Bagus)

- **Intrinsik dari `K`, bukan dari SfM inkremental.** Di uji, kalibrasi dari SfM inkremental sedikit lebih baik. Varian `K` tetap menghasilkan peta utuh, 0 pasangan palsu, 8/8 foto uji, dan BA menarik fokus ke nilai kalibrasi (1388,8 dari 1399,3). Menjalankan SfM inkremental hanya untuk kalibrasi menghapus keuntungan waktu. Cache kalibrasi per HP ditunda (YAGNI).
- **Fallback ke SfM inkremental untuk seluruh job** bila ada foto peta tanpa pose, `K` hilang, atau ukuran `K` tidak sama dengan ukuran foto. Campuran (sebagian berpose) tidak didukung.
- **Satu putaran** BA lalu triangulasi ulang, sama dengan uji. Putaran berulang tidak dikerjakan.

## Review Focus

1. **Unggahan video biasa (tanpa `frames.jsonl`) saat flag hidup.** Worker tidak mengirim `--arcore-poses`, jadi jalur lama berjalan persis seperti sekarang. Tes: `test_build_command_without_poses_is_unchanged` di Task 4.
2. **Paket Capture yang satu fotonya tidak ada di `frames.jsonl`.** Peta tetap dibangun lewat jalur inkremental, dan `summary.json` mencatat `mapper: incremental` serta `posed_fallback: missing_pose`. Tes: `test_posed_inputs_missing_pose_falls_back` di Task 3.
3. **`K` potret vs foto lanskap** (ukuran tertukar). Fallback dengan alasan `intrinsics_size_mismatch`, tidak diam-diam memakai intrinsik salah. Tes di Task 3.
4. **Pasangan palsu antara dua foto jauh.** Pasangan itu tidak boleh menghasilkan titik 3D. Tes: `test_inconsistent_matches_do_not_triangulate` di Task 2.
5. **Foto uji dan layanan lokalisasi.** Peta V4 harus bisa dimuat layanan seperti peta lama: kamera `SIMPLE_RADIAL`, nama gambar `mapping/...`, `features.h5` sama. Dibuktikan di Task 5 lewat `spike/inspect_map.py` dan foto uji.

---

### Task 1: Konversi pose dan penyaring pasangan

**Files:**
- Create: `spike/posed_sfm.py`
- Test: `tests/test_posed_sfm.py`

**Interfaces:**
- Produces:
  - `arcore_cam_from_world(position: Sequence[float], rotation_xyzw: Sequence[float]) -> tuple[np.ndarray, np.ndarray]`: `(R_cw 3x3, t_cw 3)`.
  - `building_center(position) -> np.ndarray`: `c = S p`.
  - `pose_filter_pairs(pairs: list[tuple[str, str]], centers: dict[str, np.ndarray], max_dz: float = 1.8, radius: float = 3.0, max_k: int = 10) -> tuple[list[tuple[str, str]], dict]`. `centers` berada di kerangka gedung (sumbu 2 = tinggi). Dict statistik berisi `dropped_height`, `added_spatial`, `total`.
  - Konstanta: `MAX_DZ_M = 1.8`, `SPATIAL_RADIUS_M = 3.0`, `SPATIAL_MAX_K = 10`, `PRIOR_SIGMA_M = 0.1`, `VERIFY_MAX_ERROR_PX = 4.0`, `BA_MAX_ITERATIONS = 300`.

- [ ] **Step 1: Tulis tes yang gagal:**
  - `test_identity_pose_looks_north_and_down_is_down`: posisi `(1,2,3)`, rotasi identitas. Assert `building_center == (1,3,2)`. Pusat dari `-R_cw^T t_cw` sama dengan itu. `R_cw^T @ (0,0,1) ≈ (0,1,0)` (kamera menghadap +Y gedung). `R_cw^T @ (0,1,0) ≈ (0,0,-1)` (sumbu bawah kamera = bawah gedung). `det(R_cw) ≈ 1`.
  - `test_yaw_90_about_unity_up`: rotasi 90 derajat terhadap sumbu Y Unity (`(0, sin45, 0, cos45)`). Assert arah depan kamera di gedung `≈ (1,0,0)`.
  - `test_pose_filter_pairs_drops_height_then_adds_spatial`: lima foto. `a`, `b` setinggi 0, berjarak 1 m. `c` setinggi 4 m di atas `a`. `d`, `e` setinggi 0, berjarak 10 m. Masukan `[(a,c), (a,d)]`. Assert hasil memuat `(a,b)` (spasial), tidak memuat `(a,c)`, memuat `(a,d)` (jauh tapi tetap: tidak ada penyaring horizontal), `stats["dropped_height"] == 1`.
  - `test_pose_filter_pairs_caps_spatial_neighbours`: 15 foto dalam radius 1 m. Assert setiap foto mendapat paling banyak 10 pasangan spasial baru, dan tidak ada duplikat `(x,y)`/`(y,x)`.
- [ ] **Step 2: Jalankan, pastikan gagal.** `... python -m pytest tests/test_posed_sfm.py -v`. Expected: FAIL `ModuleNotFoundError: posed_sfm`. Tes mengimpor modul lewat `sys.path` ke `spike/`, sama dengan `tests/test_sequential_pairs.py`.
- [ ] **Step 3: Implementasi** fungsi-fungsi di atas sesuai Global Constraints.
- [ ] **Step 4: Jalankan.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(spike): konversi pose ARCore ke COLMAP dan penyaring pasangan berbasis posisi"`.

### Task 2: Rekonstruksi dari pose tetap

**Files:**
- Modify: `spike/posed_sfm.py`
- Test: `tests/test_posed_sfm.py`

**Interfaces:**
- Consumes: Task 1.
- Produces: `reconstruct_posed(sfm_dir: Path, image_dir: Path, pairs_path: Path, features: Path, matches: Path, refs: list[str], poses: dict[str, tuple[np.ndarray, np.ndarray]], camera: pycolmap.Camera) -> tuple[pycolmap.Reconstruction, dict]`. Dict statistik berisi `points3D`, `mean_reprojection_error_px`, `verified_pairs`, `ba_termination`, `focal_init`, `focal_final`, `pose_shift_m` (median/maks pergeseran pusat oleh BA).

- [ ] **Step 1: Tulis tes sintetis yang gagal** (tanpa GPU, tanpa ekstraksi fitur):
  - Adegan: titik 3D acak di dua dinding sejajar (misalnya `x=0` dan `x=4`, `y` dari 0 sampai 10, tinggi 0 sampai 3). 12 kamera berjajar di lorong, menghadap +Y. Kamera `SIMPLE_RADIAL` 640x480 dengan `f=500`. Keypoint = proyeksi titik yang terlihat, ditambah derau 0,3 px, ditulis dalam konvensi hloc (`features.h5` per gambar: `keypoints`; `matches.h5` lewat `names_to_pair` hloc: `matches0`, `matching_scores0`). Pasangan `(i,i+1)` dan `(i,i+2)`, cocokan dari id titik yang sama.
  - Masukan ke `reconstruct_posed`: pose benar diberi gangguan 5 cm dan 1 derajat, kamera awal `f=510`.
  - `test_posed_reconstruction_triangulates_and_refines`: assert `points3D > 200`, galat reproyeksi rata-rata `< 1,0` px, 12 gambar terdaftar, pusat kamera hasil berjarak `< 0,1` m dari kebenaran, `abs(focal_final - 500) < abs(510 - 500)`.
  - `test_inconsistent_matches_do_not_triangulate`: tambahkan 100 keypoint ekstra di gambar 0 dan gambar 11, dicocokkan acak satu sama lain, dan pasangan `(0,11)` ditambahkan ke daftar. Assert tidak satu pun keypoint ekstra itu memiliki titik 3D di model hasil.
- [ ] **Step 2: Jalankan, pastikan gagal.** Expected: FAIL (fungsi belum ada).
- [ ] **Step 3: Implementasi** `reconstruct_posed`, urutannya:
  1. Bangun model acuan: satu kamera, rig, frame, dan gambar per nama di `refs` dengan pose `poses[name]`. Ikuti struktur Rig/Frame pycolmap 4.2, cek dengan `help()`.
  2. `hloc.triangulation.create_db_from_model`, `import_features`, `import_matches`, `geometric_verification(..., max_error=VERIFY_MAX_ERROR_PX)`.
  3. Tambalan pycolmap 4.2.1: di tabel `two_view_geometries`, setel `config` ke `TwoViewGeometryConfiguration.CALIBRATED` untuk baris `rows > 0`, dan ke `DEGENERATE` untuk `rows = 0`. Beri komentar alasannya.
  4. Tulis prior posisi per gambar (`Database.write_pose_prior`, `PosePrior` `CARTESIAN`, kovarians dari `PRIOR_SIGMA_M`).
  5. `pycolmap.triangulate_points(..., refine_intrinsics=False)`.
  6. BA berprior (`create_pose_prior_bundle_adjuster` atau padanannya). Loss prior `TRIVIAL`, sempurnakan fokus dan distorsi, titik pusat tetap, `BA_MAX_ITERATIONS`. Catat terminasi.
  7. `clear_two_view_geometries`, verifikasi geometri ulang terhadap model hasil BA, tambalan `config` lagi, triangulasi ulang dengan intrinsik hasil BA. Tulis ke `sfm_dir`.
  8. Tanpa penyelarasan pasca-BA apa pun ke prior.
- [ ] **Step 4: Jalankan.** Expected: PASS. Untuk membuktikan tambalan langkah 3 diperlukan, nonaktifkan sementara langkah itu dan pastikan tes pertama gagal (0 titik), lalu pulihkan. Catat hasilnya di pesan commit.
- [ ] **Step 5: Commit.** `git commit -m "feat(spike): rekonstruksi peta dari pose tetap dengan BA berprior"`.

### Task 3: Opsi `--arcore-poses` di run.py dengan fallback

**Files:**
- Modify: `spike/run.py`
- Modify: `spike/posed_sfm.py`
- Test: `tests/test_posed_sfm.py`

**Interfaces:**
- Consumes: Task 1, Task 2.
- Produces:
  - `posed_inputs(frames_path: Path, root: Path, refs: list[str]) -> tuple[dict | None, str | None]`. Hasilnya `({"poses": ..., "centers": ..., "camera": pycolmap.Camera}, None)`, atau `(None, alasan)` dengan alasan salah satu dari `frames_unreadable`, `missing_pose`, `missing_intrinsics`, `intrinsics_size_mismatch`. Nama foto dicocokkan lewat nama dasar, seperti `quick_align`.
  - `run.py --arcore-poses PATH`.
  - `summary.json` mendapat `mapper` (`"arcore_posed"` atau `"incremental"`), `posed_fallback` (alasan atau `null`), dan `posed` (dict statistik Task 1 dan Task 2, hanya bila berpose).

- [ ] **Step 1: Tulis tes yang gagal** untuk `posed_inputs`, dengan foto JPEG kecil buatan di `tmp_path`:
  - `test_posed_inputs_ok`: semua foto punya pose dan `K` sah. Assert poses lengkap dan kamera `SIMPLE_RADIAL` dengan `f=(fx+fy)/2`.
  - `test_posed_inputs_missing_pose_falls_back`: satu foto tanpa baris. Assert `(None, "missing_pose")`.
  - Kasus `missing_intrinsics` (baris tanpa `K`) dan `intrinsics_size_mismatch` (`K.width`/`K.height` tertukar).
- [ ] **Step 2: Jalankan, pastikan gagal.** Expected: FAIL.
- [ ] **Step 3: Implementasi** `posed_inputs`. Di `run.py`:
  - Tambahkan argumen.
  - Setelah `add_sequential_pairs`, bila berpose, jalankan `pose_filter_pairs` dan tulis ulang `pairs-sfm.txt` (tanpa baris kosong, sesuai komentar `add_sequential_pairs`) sebelum `match_features`.
  - Ganti `reconstruction.main` dengan `reconstruct_posed` hanya bila berpose.
  - Isi tiga field summary.
  - Pesan fallback dicetak ke stdout supaya tercatat di log pekerjaan.
  - Jalur foto uji tidak diubah.
- [ ] **Step 4: Jalankan** `tests/test_posed_sfm.py` dan `tests/test_sequential_pairs.py`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(spike): opsi --arcore-poses di run.py dengan fallback ke SfM inkremental"`.

### Task 4: Flag di worker dan deploy

**Files:**
- Modify: `server/pipeline.py` (`build_command`)
- Modify: `server/worker.py` (fungsi flag, pemanggilan `build_command` di `process`)
- Modify: `deploy/compose.yaml` (environment service `worker`), `deploy/README.md` (bagian variabel lingkungan, di dekat `EUTOPOS_SPLAT_AUTO`)
- Test: `tests/test_worker.py`, `tests/test_deploy_compose.py`

**Interfaces:**
- Produces:
  - `build_command(dataset: Path, map_dir: Path, arcore_poses: Path | None = None) -> list[str]`, menambah `["--arcore-poses", str(arcore_poses)]` di akhir bila tidak `None`.
  - `worker.posed_sfm_enabled() -> bool`, dengan nilai benar yang sama seperti `splat_auto_enabled`.
  - Di `process`: `arcore_poses = map_dir / "capture" / "frames.jsonl"` bila flag hidup dan berkas ada. Selain itu `None`.

- [ ] **Step 1: Tulis tes yang gagal:**
  - `test_build_command_without_poses_is_unchanged`: sama dengan `test_build_command_matches_service_settings` yang sudah ada, ditambah assert `"--arcore-poses" not in cmd`.
  - `test_build_command_with_poses`: assert dua elemen terakhir adalah opsi dan jalurnya.
  - `test_posed_flag_passes_frames_when_present`, `test_posed_flag_off_ignores_frames`, `test_posed_flag_on_without_frames`: pola `monkeypatch.setenv` dan runner palsu yang mencatat argv, seperti tes `EUTOPOS_SPLAT_AUTO`.
  - Di `test_deploy_compose.py`: assert `env["EUTOPOS_POSED_SFM"] == "${EUTOPOS_POSED_SFM:-0}"`.
- [ ] **Step 2: Jalankan, pastikan gagal.** Expected: FAIL.
- [ ] **Step 3: Implementasi**, ditambah dokumentasi README: apa yang dilakukan flag, bahwa bawaannya mati, dan bahwa fallback tercatat di `summary.json`.
- [ ] **Step 4: Jalankan** `tests/test_worker.py tests/test_deploy_compose.py`, lalu seluruh suite dan `ruff check`/`ruff format --check`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(worker): flag EUTOPOS_POSED_SFM untuk membangun peta dari pose ARCore"`.

### Task 5: Validasi di PC lab dengan data nyata (tanpa menyentuh produksi)

**Files:** tidak ada perubahan kode. Laporan di deskripsi PR, tanpa nama gedung, alamat internal, atau jalur pengguna.

- [ ] **Step 1:** Bangun image dari cabang ini dengan tag sementara. Jangan mengganti tag yang dipakai container produksi.
- [ ] **Step 2:** Sebelum setiap run, pastikan tidak ada pekerjaan peta, mesh, atau splat yang berjalan atau mengantre.
- [ ] **Step 3:** Untuk job 29 dan 30, jalankan `run.py` dengan pengaturan persis `build_command` ditambah `--arcore-poses`. Gunakan container sekali pakai (`docker run --rm`). Masukan: folder dataset job dan `capture/frames.jsonl`-nya, dipasang hanya baca. Keluaran: folder sementara di luar `/maps`.
- [ ] **Step 4:** Jalankan `spike/inspect_map.py` dan `server.quick_align` (via `align_capture` pada folder sementara). Bila Rencana gerbang sudah masuk, jalankan juga `gate.evaluate`.
- [ ] **Step 5: Catat dan bandingkan dengan target.**
  - `mapper == "arcore_posed"`, `posed_fallback == null`.
  - Satu potongan dengan 480 dan 706 foto.
  - Foto uji diterima 8/8 dan 12/12.
  - `residual_over_1m_percent == 0` (atau galat maksimum ARCore `< 1` m bila rencana gerbang belum masuk).
  - Terminasi BA dan waktu bangun.

  Bila ada yang meleset dari target, laporkan apa adanya. Jangan menyetel ambang mana pun untuk mengejar target.
- [ ] **Step 6:** Hapus hanya folder sementara milik Task ini. Jangan menyalakan `EUTOPOS_POSED_SFM` di produksi.
