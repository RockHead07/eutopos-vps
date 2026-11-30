# Pekerja mesh otomatis per versi peta (desain)

Status: draf, menunggu persetujuan Bagus. Tanggal: 2026-11-30. Belum dikerjakan.

Latar: `docs/mesh-spike-2026-11.md` bagian 10 (resep 12b), `docs/specs/2026-11-29-editor-3d-bake-walkable-design.md`
(editor 3D membutuhkan `mesh.glb` per versi), pola pekerja splat (`server/splat_worker.py`, `server/splat_jobs.py`,
`deploy/Dockerfile.splat`, profil compose `splat`). Keputusan Bagus 30 November: mesh dibangun **otomatis setelah setiap
map build selesai**; splat **tidak lagi otomatis** (fokus mesh, bukan Gaussian splat); pendekatan A (pekerja mesh
sendiri meniru pola splat) setelah diaudit.

## 1. Maksud dan alasan

Editor 3D (PR #120) hanya bisa dipakai di versi peta yang punya `mesh.glb`. Sekarang satu-satunya jalan adalah resep
12b yang dijalankan manual lewat beberapa spike, lalu `manage mesh import`. Pekerja ini menjalankan resep yang sama
otomatis untuk setiap versi baru, sehingga developer membuka editor 3D tanpa langkah manual.

## 2. Tujuan, bukan tujuan, anti-tujuan

Tujuan:
1. Setiap map build yang selesai dan sudah selaras (metrik) mengantrekan satu job mesh; job menghasilkan `mesh.glb` di
   folder versi dengan resep 12b, lalu editor 3D langsung bisa memakainya.
2. Versi yang belum selaras saat build selesai mendapat job mesh begitu penyelarasan diterapkan (dashboard,
   `manage align`, atau `manage quick-align --install`).
3. Penyelarasan yang berubah setelah mesh jadi membuat mesh lama dibangun ulang otomatis.
4. Status job mesh terlihat di dashboard (node "Build 3D" di grafik pipeline dan daftar versi), dengan metrik mutu
   yang tercatat.
5. Splat tetap bisa dipicu manual dari dashboard, tetapi tidak lagi otomatis.

Bukan tujuan:
- Mengubah resep 12b (dense, mesher, pembersihan, isi lantai, tekstur). Perbandingan resep lain (misalnya
  `DensifyPointCloud` OpenMVS) adalah spike terpisah.
- Mesh tanpa lubang di dinding putih (butuh LiDAR, ditutup 29 Nov).
- Oklusi di ponsel (proyek 3).
- Menghapus kode splat.

Anti-tujuan:
- Kegagalan mesh menggagalkan peta, menahan map build, atau mengubah status versi.
- Mesh yang dibangun dengan penyelarasan lama tetap disajikan tanpa tanda setelah penyelarasan berubah.
- Dua salinan logika antrean GPU (splat dan mesh) yang melenceng satu sama lain.
- Image Docker Hub pihak ketiga baru.

## 3. Pendekatan yang dipertimbangkan

| Opsi | Isi | Kelebihan | Kekurangan |
|---|---|---|---|
| **A. Pekerja mesh sendiri (dipilih)** | Service `mesh-worker`, tabel `mesh_job`, image `Dockerfile.mesh`, antrean otomatis setelah map build | Pola splat terbukti; kegagalan terisolasi; versi pustaka terpisah | Satu image CUDA lagi |
| B. Pekerja 3D gabungan | Splat-worker menangani splat dan mesh | Satu image dan satu loop | Pekerjaan utama (mesh, setiap build) menumpang service fitur sampingan (splat, manual); profil `splat` wajib menyala untuk mesh |
| C. Tahap di map build | Mesh menjadi tahap terakhir map build | Pemicu paling sederhana | Map build bertambah puluhan menit; mesh gagal menggagalkan peta; image worker tanpa OpenMVS dan PatchMatch CUDA |

Audit 30 Nov atas A menghasilkan tiga syarat yang masuk ke keputusan di bawah: logika antrean GPU dipakai bersama,
bukan disalin; image memakai base yang sama dengan splat (dicabut 30 Nov, lihat keputusan 5); penghapusan job dan grafik pipeline ikut diperbarui.
Klaim sebelumnya bahwa B membatalkan cache pelatih splat dan bentrok di pycolmap ternyata bisa dihindari; B tetap
ditolak karena alasan di tabel.

## 4. Kondisi sekarang (dibaca dari `origin/main` `e510f0f`)

- `server/worker.py`: tahap map build `extract`, `build`, `inspect`, `register`, `align` (`align_capture`: penyelarasan
  otomatis dari pose ARCore bila `capture/frames.jsonl` ada dan residu median di bawah ambang), `gate`, lalu
  `jobs.finish` dan `queue_splat` (hanya bila `EUTOPOS_SPLAT_AUTO` menyala). `purge` menghapus folder peta dan folder
  kerja splat, tetapi sengaja menyimpan frame di `data/jobs/<id>/dataset/mapping`.
- `server/splat_worker.py` (280 baris) dan `server/splat_jobs.py` (96 baris): klaim job saat tidak ada map build
  (`map_work_pending`), `recover_stale`, pemeriksaan VRAM (`free_vram_mib`) dan disk (`MIN_FREE_BYTES`), `gpu_lock`
  (advisory lock Postgres bersama worker), penandaan gagal dengan ekor log.
- Penyelarasan versi: `alignment.version_alignment(session, version, maps_root)` (baris database `applied` dulu, lalu
  `align.json`); diterapkan lewat dashboard (`calibration_api`), `manage align`, `manage quick-align --install`, dan
  `align_capture`.
- `server/navmesh.py` dan `manage mesh import` (PR #120): validasi GLB, `coverage` kamera >= `MIN_MESH_COVERAGE`
  (0,95), salin atomik ke `navmesh.mesh_path(version.path)`.
- Dashboard: node "Build 3D" di `web/lib/pipelineGraph.ts` memakai status job splat.

## 5. Keputusan

1. **Pemicu.** `queue_mesh(session, version_id)` dipanggil di akhir map build (di samping `queue_splat`) bila
   `EUTOPOS_MESH_AUTO` menyala. Job dibuat hanya bila versi sudah selaras; bila belum, job tidak dibuat dan versi
   tercatat menunggu penyelarasan. Setiap jalur yang menerapkan penyelarasan memanggil `queue_mesh` juga. Bila versi
   sudah punya mesh dengan penyelarasan berbeda, job baru dibuat (bangun ulang). Satu job aktif per versi
   (`queued`/`running`); permintaan ganda diabaikan.
2. **Splat manual.** `EUTOPOS_SPLAT_AUTO=0` di `deploy/.env` PC lab (perubahan konfigurasi, bukan kode); tombol splat
   manual tetap. README bagian 10 diperbarui.
3. **Logika antrean GPU bersama.** Bagian umum `splat_worker.py` (menunggu map build kosong, klaim, `recover_stale`,
   VRAM dan disk, `gpu_lock`, penandaan gagal dengan ekor log) dipindah ke modul bersama `server/gpu_jobs.py`; splat
   dan mesh memakainya. Perilaku splat tidak berubah (dijaga tes splat yang ada).
4. **Urutan GPU.** Map build > mesh > splat: pekerja mesh dan splat sama-sama menunggu `map_work_pending` kosong dan
   memakai `gpu_lock` yang sama; tidak ada prioritas tambahan antara mesh dan splat (splat kini jarang).
5. **Image.** `deploy/Dockerfile.mesh` dari base resmi `ubuntu:24.04` dengan digest dipin (diambil di Task 0); venv
   Python 3.12 lewat uv (pola `Dockerfile.splat`) berisi `pycolmap-cuda12` (versi dikunci, sama dengan spike 10c: 4.2.1, `has_cuda` true), numpy,
   scipy, trimesh, embreex/pyembree setara spike 12b, dan dependensi layanan; binari resmi OpenMVS v2.4.0 (zip rilis
   `OpenMVS_Ubuntu_x64.zip`, diverifikasi SHA-256) plus `libgomp1` dan pustaka sistem yang dibutuhkan wheel pycolmap
   (minimal `libsm6`, `libice6`, `libx11-6`; daftar lengkap dari `ldd` di Task 0). CUDA runtime datang dari wheel pip
   (`nvidia-cuda-runtime-cu12`), driver dari host lewat `--gpus all`; image `nvidia/cuda` hanya cadangan bila pycolmap
   terbukti tidak menemukan pustaka CUDA. Revisi 30 Nov: base semula `pytorch/pytorch:2.4.0-cuda12.1-cudnn9-devel`
   (sama dengan splat, demi cache) dicabut karena Task 0 G1 membuktikan binari OpenMVS v2.4.0 butuh `GLIBC_2.38` dan
   `GLIBCXX_3.4.32`, sedangkan base itu Ubuntu 22.04 (glibc 2.35, `GLIBCXX_3.4.30`); pekerja mesh juga tidak memakai
   torch, dan image prototipe di base itu berukuran 24,85 GB. Membangun OpenMVS dari source dan memisah dua image
   ditolak (perawatan build sendiri; container di dalam container). Service `mesh-worker` dengan profil compose
   `mesh`, `mem_limit` sendiri, bind `/maps` dan `/data` seperti splat-worker.
6. **Kerangka.** Mesh dibangun di kerangka G (metrik, z ke atas) memakai penyelarasan versi saat job dimulai; GLB
   ditulis Y-up dengan pemetaan G `(x, y, z)` ke `(x, z, -y)` (sama dengan `splatAxes` dan 12b). Metadata job
   menyimpan hash penyelarasan yang dipakai; mesh dianggap basi bila hash itu berbeda dengan penyelarasan sekarang.
7. **Hasil.** Ditulis atomik ke `navmesh.mesh_path(version.path)` lewat jalur validasi yang sama dengan
   `manage mesh import` (fungsi bersama, bukan salinan). Editor 3D tidak berubah: ia sudah membaca `mesh.glb` dan
   sha-nya, dan draf bake menjadi basi otomatis bila sha berubah.
8. **Folder kerja** `data/jobs/<map_job_id>/mesh/`: dihapus setelah sukses kecuali `log.txt` dan `metrics.json`; saat
   gagal juga dihapus kecuali log (disk PC lab terbatas). `purge` ikut menghapus folder ini.
9. **Definisi.** "Selaras" = `alignment.version_alignment(...)` tidak `None`. `align_hash` = SHA-256 dari
   `json.dumps(align["meter_from_model"], sort_keys=True)`. Job hanya untuk versi yang punya map job (frame tersedia)
   dan berstatus bukan `rejected`/`retired`; versi CLI tanpa map job dilewati dengan alasan tercatat, seperti
   `splat_no_frames`.
10. **Satu pemilik mesh per versi.** `manage mesh import` (PR #120) ikut menulis baris `mesh_job` berstatus `done`
    dengan `stage = "import"` dan `align_hash` penyelarasan saat itu, sehingga mesh hasil impor manual tidak ditimpa
    diam-diam oleh antrean otomatis dan status basinya terlacak dengan aturan yang sama. Bangun ulang otomatis hanya
    terjadi bila `align_hash` berubah atau admin menekan "Bangun ulang mesh".
11. **Versi alat tercatat.** `summary` menyimpan versi pycolmap, OpenMVS, dan parameter tiap tahap supaya hasil bisa
    ditelusuri.

## 6. Tahap job (resep 12b, angka dikunci dari laporan spike 11, 12, 12b)

Semua tahap berjalan di folder kerja, memakai foto `data/jobs/<id>/dataset/mapping` dan model SfM versi
(`run_dir(version.path) / "sfm"`).

| Tahap | Isi | Angka dari spike |
|---|---|---|
| `undistort` | `pycolmap.undistort_images` dua kali: 640 px untuk dense, resolusi penuh (`max_image_size=-1`) untuk tekstur | 12: penuh 23,6 s untuk 661 foto |
| `dense` | `patch_match_stereo` (CUDA, `max_image_size` 640, 8 source view, 8 sampel, 2 iterasi) lalu `stereo_fusion` `geometric` | 11: setelan baseline; **waktu dan VRAM belum terukur** (Task 0) |
| `floor` | RANSAC bidang lantai di G pada titik SfM sparse dengan z dalam `[median z kamera - 2,0; median z kamera - 0,5]`, pita +-0,03 m, 8.192 percobaan, seed 11; `z_floor` = z bidang di median XY inlier | 11: z -0,24644, kemiringan 0,64 derajat |
| `filter` | Buang titik dense dengan z < `z_floor - 0,10 m` (cermin lantai mengkilap), pertahankan atribut dan `.vis` | 11: 4,6 persen titik dibuang |
| `mesh` | `InterfaceCOLMAP` lalu `ReconstructMesh --free-space-support 1 --remove-spurious 5` (M1-5) | 12/12b: sekitar 23 s |
| `clean` | M2L: buang segitiga dengan sisi terpanjang > 0,5 m DAN centroid > 0,10 m dari titik dense terdekat | 12b: 492 dari 444.952 segitiga |
| `fill` | Isi lantai: sel 0,10 m di `z_floor` yang terlihat >= 3 kamera pada 0,5 sampai 6 m dengan sinar bebas (toleransi 0,05 m), belum punya lantai MVS, dan tidak terhalang dinding/pilar (muka dengan `abs(nz) < 0,2` yang menyentuh pita `z_floor` sampai `z_floor + 0,5`); jadi node `isi_lantai` terpisah | 12b: 43 persen sel terlihat diisi, 0 pelanggaran |
| `texture` | `TextureMesh` atas foto resolusi penuh: `--decimate 1 --close-holes 0 --resolution-level 0 --global-seam-leveling 0 --local-seam-leveling 0 --max-texture-size 4096 --export-type glb` | 12b TFULL: 396 s (atlas 8192; di sini dibatasi 4096) |
| `pack` | GLB Y-up meter, node `clean` dan `isi_lantai` tanpa transform node, atlas JPEG | 12b `pack_texture.py` |
| `place` | Validasi dan salin atomik ke folder versi (keputusan 7); tulis metrik | `coverage` >= 0,95 |

Skrip spike sebagai acuan (di luar repo, laptop Bagus): `D:/spike-lapangan/mesh-spike-11/` (`elevation.py`,
`prepare.py`, `full_mesh.py`), `mesh-spike-12/` (`undistort.py`, `native-container.sh`), `mesh-spike-12b/`
(`geometry.py`, `evaluate.py`, `pack_texture.py`, `texture-container.sh`). Kode produksi ditulis ulang dengan tes,
bukan disalin mentah.

## 7. Data

- Tabel `mesh_job` (migrasi 0011): `id`, `map_version_id` (fk, `ondelete` CASCADE seperti `splat_job`), `status`
  (`queued`/`running`/`done`/`failed`), `stage`, `align_hash`, `summary` (JSON: metrik mutu dan waktu per tahap),
  `error`, `created_at`, `started_at`, `finished_at`. `map_version_id` `unique`, sama dengan `splat_job`: bangun ulang
  mengantrekan ulang baris yang sama (revisi 30 Nov saat menulis plan; batasan database menjamin satu job per versi
  tanpa logika tambahan).
- Metrik mutu di `summary` (informasi, bukan gerbang): jumlah segitiga, persen luas membran sebelum dan sesudah M2L,
  persen sel lantai terlihat yang punya lantai MVS, persen isi sintetis, `coverage` kamera, ukuran GLB, waktu per
  tahap, VRAM puncak bila tersedia.
- API versi (`GET /api/versions` atau setara yang dipakai grafik pipeline) menambah ringkasan job mesh terakhir per
  versi: `status`, `stage`, `finished_at`, `stale` (hash penyelarasan beda).

## 8. Dashboard

- Node "Build 3D" di grafik pipeline menunjuk job mesh, bukan splat. Splat tampil sebagai aksi manual di halaman versi.
- Halaman versi/area: status mesh (antre, berjalan dengan tahap, selesai, gagal dengan alasan, basi karena
  penyelarasan berubah, menunggu penyelarasan) dan tombol "Bangun ulang mesh" untuk admin.

## 9. Pengujian

- Unit (tanpa GPU): `queue_mesh` (selaras vs belum, satu aktif per versi, penyelarasan berubah membuat job baru),
  klaim saat map build kosong, `recover_stale`, folder kerja dibersihkan, `purge` menghapus folder mesh, RANSAC lantai
  dan filter pada titik sintetis, M2L dan isi lantai pada mesh sintetis (tanpa OpenMVS), penulisan GLB Y-up dan
  validasi `place`, hash penyelarasan dan status `stale`.
- Refaktor `gpu_jobs.py`: tes splat yang ada lulus tanpa perubahan perilaku.
- Integrasi di PC lab (Task 0 lalu akhir): job nyata pada versi v3 (job 28), dibandingkan dengan 12b
  (segitiga, cakupan lantai MVS, isi sintetis dalam toleransi yang dicatat, bukan identik karena atlas 4096), waktu
  total dan per tahap, VRAM puncak, lalu dibuka di editor 3D.

## 10. Risiko

1. **Waktu dense tidak diketahui.** Bila PatchMatch 661 foto memakan lebih dari satu jam, editor menunggu lama dan
   GPU sibuk. Diukur di Task 0; opsi mitigasi (menurunkan `max_image_size` atau jumlah source view) diputuskan dari
   angka, bukan ditebak.
2. **Resep disetel di satu area.** Area lain (koridor RSI) bisa menghasilkan mesh buruk. Metrik mutu dicatat per job
   supaya terlihat; tidak ada gerbang mutu otomatis selain validasi GLB dan `coverage`, karena ambang yang adil belum
   diketahui.
3. **VRAM 8 GB dipakai bergantian dengan lokalisasi produksi** (sekitar 1,4 GB). PatchMatch harus cocok dalam sisa
   VRAM; pemeriksaan VRAM sebelum mulai mengikuti pola splat.
4. **Disk:** workspace dense dan foto undistort penuh sekitar beberapa GB per job; pemeriksaan `MIN_FREE_BYTES` dan
   pembersihan keputusan 8.
5. **Lisensi:** OpenMVS AGPL-3.0, sama dengan repo; pycolmap BSD.

## 11. Prasyarat dan urutan

0. **Task 0 (spike di PC lab, image prototipe):** build image `Dockerfile.mesh` prototipe, jalankan resep di v3 job 28
   dalam container, ukur waktu per tahap dan VRAM, bandingkan dengan 12b. Desain dikunci ulang bila angka mengubah
   keputusan.
1. Refaktor `server/gpu_jobs.py` dari splat-worker (tes splat tetap lulus).
2. Tabel `mesh_job`, migrasi 0011, `queue_mesh` di akhir map build dan di semua jalur penyelarasan.
3. Modul tahap murni (lantai, filter, M2L, isi lantai, pack, place) dengan tes sintetis.
4. `server/mesh_worker.py` dan `Dockerfile.mesh`, service compose `mesh`.
5. API dan dashboard (node Build 3D, status, bangun ulang).
6. Konfigurasi PC lab (`COMPOSE_PROFILES` tambah `mesh`, `EUTOPOS_MESH_AUTO=1`, `EUTOPOS_SPLAT_AUTO=0`) oleh Bagus atau
   agy, lalu uji integrasi.

## 12. Yang diserahkan ke pembangun

Struktur internal modul tahap, nama fungsi di `gpu_jobs.py`, cara memanggil OpenMVS (subprocess lewat `worker.run`),
format `metrics.json`, tampilan status di dashboard mengikuti komponen yang ada, dan rincian salinan atribut PLY saat
filter.
