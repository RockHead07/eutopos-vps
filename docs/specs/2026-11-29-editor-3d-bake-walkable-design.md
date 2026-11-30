# Editor 3D area: bake walkable dari mesh dan objek navigasi (desain)

Status: draf, menunggu persetujuan Bagus. Tanggal: 2026-11-29. Belum dikerjakan.

Latar: `docs/editor-3d-feasibility-research.md` (20 Nov), `docs/mesh-spike-2026-11.md` bagian 10 (mesh 12b),
`docs/specs/2026-10-21-area-walkable-panah-poi-design.md` (grid walkable yang sekarang). Keputusan Bagus 26 sampai
29 November: editor web 3D khusus eutopos bergaya Unity/Mattercraft, mesh lebih disukai daripada splat, mesh 12b
dipakai apa adanya, walkable diturunkan dari mesh lewat bake, kontrak mobile tidak berubah.

## 1. Maksud dan alasan

Editor area sekarang (`web/components/AreaMap.tsx`) adalah SVG 2D: denah raster, kuas walkable, titik ruangan, rute
uji. Developer sulit menata walkable dan memeriksa rute tanpa konteks ruang. Walkable di-seed dari jalur kamera,
sehingga area yang tidak dilalui perekam harus dicat manual, dan untuk gedung besar itu tidak sepadan.

Editor ini memberi tampilan 3D di atas mesh bertekstur, bake walkable otomatis dari geometri (seperti NavMesh Unity),
dan objek primitif (Plane, Cube) untuk mengoreksi hasil bake: menambal lantai bolong, menandai penghalang yang tidak
tertangkap mesh (kaca), zona larangan, dan membuang serpihan mesh yang memblokir jalan secara palsu.

Pengguna: Bagus dan tim yang biasa memakai Unity, serta developer yang tidak familiar dengan Unity. Satu editor untuk
semua, tanpa mode pemula terpisah; bagian tertentu disederhanakan (bagian 8).

Lingkup: produk eutopos **dan** PA. Spesifikasi PA 24 Okt (`2026-10-24-peta-spasial-multilantai-mvp-design.md`)
mencatat mesh padat sebagai bukan-tujuan; desain ini merevisinya untuk editor. Bu Evi perlu diberi tahu.

## 2. Tujuan, bukan tujuan, anti-tujuan

Tujuan:
1. Pada area yang selaras (metrik) dan punya mesh, developer menekan nol tombol untuk mendapat walkable: editor
   mem-bake otomatis saat dibuka, dari mesh ditambah objek navigasi.
2. Developer menambah, memindah, mengubah ukuran, dan menghapus objek navigasi dengan gizmo atau angka di Inspector;
   walkable dan peringatan diperbarui otomatis.
3. Panel Masalah menunjukkan POI tak terjangkau dan pulau walkable; klik satu masalah memfokuskan kamera ke sana.
4. Terbitkan menghasilkan `walkable` dengan format yang sama persis dengan sekarang (`walkable.encode`), jadi
   `/navgraph` dan aplikasi mobile tidak berubah.
5. POI yang sudah ada bisa dipilih dan dipindah di 3D (memakai API ruangan yang ada).

Bukan tujuan (proyek terpisah):
- **Proyek 2:** pipeline mesh OpenMVS otomatis per versi peta. Di proyek ini mesh 12b diimpor manual.
- **Proyek 3:** oklusi di ponsel. Peran "Penutup oklusi" sudah bisa disimpan, tetapi tidak berefek.
- Tangga, ramp, dan sambungan antar-lantai sebagai permukaan walkable. Kontrak tetap grid 2D per lantai.
- WebXR (ditahan, keputusan Bagus 29 Nov).
- Rotasi objek selain di sumbu vertikal (lihat bagian 5, keputusan 4).

Anti-tujuan (gagal walau secara teknis jalan):
- Walkable yang disalin dan disunting manual di samping hasil bake. Walkable selalu turunan dari input yang tersimpan.
- Dua implementasi aturan yang sama (misalnya `room_warnings` ditulis ulang di TypeScript).
- Hasil bake mengklaim walkable di bawah penghalang atau di atas meja (lihat bagian 6.3).
- Menghapus editor 2D sebelum editor 3D terbukti di uji pakai.
- Menampilkan ukuran meter pada area yang belum selaras.

## 3. Pendekatan yang dipertimbangkan

| Opsi | Isi | Kelebihan | Kekurangan |
|---|---|---|---|
| **A. Recast di browser (dipilih)** | `recast-navigation-js` (MIT, WASM, web dan Node). Pipeline tingkat rendah dipakai sampai compact heightfield, lalu sel dibaca langsung menjadi grid; tanpa poligon | Pipeline bake yang sama dengan Unity, teruji bertahun-tahun; semua peran objek punya padanan asli (`rasterizeTriangles`, `markBoxArea`, `erodeWalkableArea`); siap untuk tile | Dependensi baru; tanpa binding Python yang terawat, jadi bake berjalan di browser dan server menerima hasilnya |
| B. Heightfield sendiri di server, memperluas `walkable.py` | Kolom keterisian per sel dihitung sekali, objek jadi operasi grid numpy | Nol dependensi, server pemegang hasil, pytest | Menulis ulang inti Recast dalam versi sederhana; tidak siap untuk tangga |
| C. Algoritma sendiri di TypeScript dan Python | Pratinjau di browser, hasil terbit di server | Live dan server berwenang | Dua implementasi; ditolak (anti-tujuan) |

Bagus memilih A ("kalau best practice-nya A, pakai saja") setelah verifikasi bahwa library mengekspos tahap
heightfield (`packages/recast-navigation-core/src/recast.ts`). Nilai versi dan sumber dicatat di bagian 12.

## 4. Kondisi sekarang (dibaca dari `origin/main`)

- `server/walkable.py`: `Grid(origin, cell_m, width, height, cells)`, sel `[row, col]`, baris naik searah y.
  `CELL_M = 0.10`, beralih ke `COARSE_CELL_M = 0.20` bila lebih dari `SOFT_CELLS = 400_000`, ditolak di atas
  `MAX_CELLS = 1_000_000`. `planning_grid = erode(apply_strokes(seed(...)))`, `AGENT_RADIUS_M = 0.2`.
  `components`, `room_warnings`, `plan_route`, `encode`/`decode` tersedia.
- `server/area_api.py`: satu area dilayani per instance (`_area`), `_aligned` menolak versi tanpa penyelarasan,
  `_write` mewajibkan `application/json` dan admin. `publish-graph` menerbitkan graf jalur scan (`graph`, untuk APK
  lama) dan `walkable` (`encode` + `targets`) ke tabel `PublishedGraph`. Goresan di tabel `WalkableStroke`.
- Aplikasi mobile (`WalkableGrid.cs`) hanya mem-parse grid, tidak mengerosi. Grid terbit harus sudah dierosi.
- Penampil 3D: `web/components/SplatViewer.tsx` (PlayCanvas 2.23.3), konversi sumbu di `web/lib/splatAxes.ts`:
  G `(x, y, z)` ke PlayCanvas `(x, z, -y)`.
- Kerangka G: meter, z ke atas, konvensi lantai di z = 0. **Temuan:** lantai mesh 12b berada di z = -0,246 m dalam
  kerangka G v3. Penyebabnya belum diperiksa (bagian 11).
- Web tidak punya test runner (`package.json` hanya `build`).

## 5. Keputusan

1. **Satu sumber walkable per area**, disimpan sebagai pengaturan area: `scan` (seed jalur kamera + goresan, perilaku
   sekarang) atau `mesh` (bake). Perpindahan eksplisit oleh admin. Goresan lama tetap tersimpan, tidak aktif saat
   sumbernya `mesh`.
2. **Bake di browser, validasi di server.** Browser mem-bake dan mengirim grid. Server memvalidasi format dan batas,
   menghitung `room_warnings` dan pulau dengan kode Python yang ada, menyimpan grid draf beserta metadata bake, dan
   memakai grid itu saat terbit. Server tidak mem-bake.
3. **Objek disimpan di kerangka G per area**, bukan per versi peta. Mesh per versi. Bila versi aktif berganti, bake
   ditandai basi sampai di-bake ulang dan diterbitkan; terbitan lama tetap berlaku.
4. **Objek hanya berputar di sumbu vertikal (yaw)** (keputusan Claude: cukup untuk kotak dan bidang lantai, mencegah
   Plane miring yang tidak bermakna bagi walkable 2D). Plane selalu horizontal.
5. **Lapisan lantai**: dari compact heightfield, per kolom hanya span walkable yang puncaknya dalam
   `[floor_z - cell_height, floor_z + step_height + cell_height]` yang dihitung. `floor_z` diukur dari mesh (bagian
   6.3), bisa ditimpa di pengaturan area. Tambahan `+ cell_height` di batas atas (revisi 30 Nov): puncak span Recast
   dibulatkan ke atas sampai satu cell height (spike Task 0), jadi tanpa itu lantai bisa terbuang bila step height
   diatur 0.
6. **Grid terbit sama dengan sekarang**: `cell_m` mengikuti aturan `make_grid` (0,10 atau 0,20), origin dan ukuran
   dari bounds yang sama dengan `_grid` (meta denah `res_m`, `origin_x/y`, margin), erosi oleh Recast.
7. **Revisi optimistik**: area menyimpan `nav_revision`; penulisan objek dan bake membawa revisi yang diharapkan, server
   menjawab 409 bila berbeda.
8. **Penghalang ditandai sebagai area, bukan ditambahkan sebagai segitiga.** Recast merasterisasi permukaan, bukan
   volume padat: Box tertutup setinggi 2 m menyisakan ruang kosong 2 m di antara alas dan atapnya, lebih tinggi dari
   tinggi agen, sehingga lantai di dalamnya ikut walkable. Jadi `obstacle` dan `no_walk` sama-sama memakai
   `markConvexPolyArea` dengan area null pada rentang tingginya; bedanya hanya makna (penghalang fisik vs zona larangan)
   dan tampilan. Hanya `walkable` (Plane) yang menambah segitiga.

## 6. Data dan kerangka

### 6.1 Tabel baru dan perubahan

- `NavObject` (baru): `id`, `area_id`, `name`, `shape` (`plane` | `box`), `role`
  (`walkable` | `obstacle` | `no_walk` | `ignore` | `none`), `occluder` (bool, belum berefek), `cx, cy, cz`
  (pusat di G, meter), `sx, sy, sz` (ukuran; `sz` diabaikan untuk `plane`), `yaw_deg`, `created_by`, `updated_at`.
- Pengaturan area (kolom di tabel area atau tabel `AreaNavSettings`, diserahkan ke pembangun): `walkable_source`,
  `nav_revision`, `floor_z_override` (nullable), parameter bake (6.2).
- `NavBake` (baru, satu baris draf per area): `area_id`, `grid` (JSON `encode`), `nav_revision`, `mesh_sha256`,
  `settings` (JSON), `recast_version`, `floor_z`, `baked_by`, `baked_at`.
- Aset mesh per versi peta: berkas `mesh.glb` di folder versi pada penyimpanan data server (jalur persis mengikuti
  konvensi folder versi yang ada; diserahkan ke pembangun), atlas 4096 atau lebih kecil.

### 6.2 Parameter bake (default)

| Parameter | Default | Asal |
|---|---|---|
| Radius agen | 0,20 m | `AGENT_RADIUS_M` |
| Tinggi agen | 1,80 m | keputusan Claude, tinggi orang dewasa |
| Step height | 0,10 m | keputusan Claude, lantai RS datar; ambang pintu |
| Max slope | 15° | keputusan Claude; ramp di luar lingkup |
| Cell size | `cell_m` grid (0,10 atau 0,20) | aturan `make_grid` |
| Cell height | 0,05 m | keputusan Claude |

Di UI hanya radius agen yang tampil; sisanya dilipat di "Lanjutan".

### 6.3 Urutan bake

1. Kumpulkan segitiga mesh (kerangka G dikonversi ke kerangka Recast, Y ke atas, dengan aturan yang sama dengan
   `splatAxes`).
2. Buang segitiga mesh yang centroid-nya di dalam objek `ignore`.
3. Tambahkan segitiga objek `walkable` (Plane, dua segitiga di ketinggian `cz`).
4. `rasterizeTriangles` dengan `bmin` diselaraskan ke origin grid, supaya kolom Recast `(x, z)` jatuh tepat di sel grid.
   Geometri grid (`origin`, `cell_m`, `width`, `height`) diambil dari server (`GET /api/areas/{id}/walkable`), bukan
   dihitung ulang di klien.
5. Filter Recast: low hanging obstacles, ledge spans, walkable low height spans (tinggi agen).
6. `buildCompactHeightfield`; objek `obstacle` dan `no_walk` ditandai area null dengan `markConvexPolyArea` (empat
   sudut kotak setelah yaw, rentang tinggi `cz +- sz/2`).
7. `erodeWalkableArea` dengan radius agen dalam sel.
8. Ukur `floor_z` bila tidak ditimpa, **dari segitiga mesh, bukan dari span Recast**: `h0 = median(z pusat kamera) -
   phone_height_m` (1,3 m); `floor_z` = pusat bin 1 cm dengan luas terbesar pada histogram z centroid segitiga mesh
   yang hampir horizontal (kemiringan <= max slope) dalam `h0 +- 0,5 m`, berbobot luas segitiga. Revisi 29 Nov setelah
   spike Task 0: puncak span Recast terkuantisasi ke atas sampai satu cell height (0,05 m), sehingga cara lama memberi
   -0,200 m untuk lantai -0,246 m; cara baru memberi -0,2435 m.
9. Baca kolom: sel walkable bila ada span lapisan lantai (keputusan 5) dengan area bukan null.
10. Bentuk grid dengan `walkable.encode` setara (urutan bit `little`, baris naik searah y).

## 7. Komponen

### 7A. Server

- Impor mesh (CLI, admin): `python -m server.manage mesh import --version <id> <path.glb>`. Memeriksa: GLB valid,
  satuan meter, bounds mesh menutupi 95 persen pusat kamera versi itu (dalam kerangka G), menyimpan `mesh_sha256`.
- `GET /api/areas/{id}/mesh.glb`: mesh versi aktif (404 bila belum ada). Gerbang `_aligned`.
- `GET/POST/PATCH/DELETE /api/areas/{id}/nav-objects`: CRUD dengan revisi; `_write` untuk tulis.
- `GET/PATCH /api/areas/{id}/nav-settings`: sumber walkable, parameter, `floor_z_override`.
- `POST /api/areas/{id}/walkable/check`: menerima grid, mengembalikan `warnings` (`room_warnings`), daftar pulau
  (`components`: luas, pusat), tanpa menyimpan. Dipakai untuk panel Masalah secara live.
- `PUT /api/areas/{id}/bake`: menyimpan draf bake. Validasi: `frame == "building"`, `units == "m"`,
  `cell_m` dan `origin`/`width`/`height` sama dengan yang dihitung server dari bounds area, panjang bit cocok,
  `nav_revision` cocok.
- `publish-graph`: bila sumber `mesh`, `walkable` diambil dari draf bake (ditolak 409 bila draf basi terhadap
  `nav_revision` atau `mesh_sha256`); graf jalur scan tetap dibuat seperti sekarang.
- Rute uji (`plan_route`) memakai draf bake bila sumber `mesh`.

### 7B. Web

- Halaman area mendapat tab "3D" di samping editor 2D yang ada.
- Komponen editor PlayCanvas baru, berbagi kode engine dengan `SplatViewer`: Hierarchy, viewport, Inspector, toolbar,
  status bar (bagian 8).
- Modul bake murni (tanpa PlayCanvas) yang menerima segitiga, objek, dan parameter, mengembalikan grid. Berjalan di
  Web Worker. Modul yang sama dijalankan di Node untuk tes (`node --test`, tanpa dependensi tes baru).
- Dependensi baru: `@recast-navigation/core` dan paket WASM-nya; `@recast-navigation/playcanvas` hanya bila dipakai
  untuk visualisasi debug.

## 8. Alur dan UX

Tata letak: Hierarchy kiri, viewport tengah, Inspector kanan, toolbar atas, status bar bawah (mockup v3 sesi
brainstorming 29 Nov).

Alur utama:
1. Buka tab 3D. Mesh dimuat, bake otomatis dengan parameter area.
2. Panel Masalah di puncak Hierarchy: POI tak terjangkau, pulau walkable (dari `/walkable/check`).
3. Klik masalah: kamera fokus ke lokasinya.
4. "+ Objek" membuka menu preset di titik klik: Tambal lantai (Plane, `walkable`), Penghalang (Box 1 x 1 x 2 m,
   `obstacle`), Zona larangan (Box, `no_walk`), Abaikan serpihan (Box, `ignore`), Penutup oklusi (Box, `none` +
   `occluder`, berlabel "tahap 2").
5. Ubah dengan gizmo (default Move, terkunci ke lantai untuk Plane) atau angka di Inspector. Bake ulang otomatis
   (debounce sekitar 300 ms), panel Masalah dan rute uji ikut diperbarui.
6. Terbitkan: dialog ringkasan (sel bertambah atau berkurang dibanding terbitan terakhir, peringatan tersisa), lalu
   terbit.

Penyederhanaan untuk developer non-Unity: peran objek adalah satu pilihan (radio), bukan kombinasi; setiap shortcut
punya tombol yang terlihat; parameter lanjutan dilipat; nama objek otomatis dari preset; peran dibedakan dengan ikon
dan pola, tidak hanya warna. Shortcut ala Unity untuk tim: W (Move), E (Rotate), R (Scale), F (Fokus), Ctrl+Z/Y,
Ctrl+D (duplikat), Delete.

Kamera: Top (orthographic) dan Iso, slider potong plafon (default di `floor_z + 2,3 m`), toggle visibilitas per
lapisan di Hierarchy. Undo/redo adalah tumpukan perintah sesi di klien; tiap perintah menjadi panggilan API objek.

## 9. Pengujian

- **Sumbu dan selaras grid:** fixture asimetris (Box di x positif, y positif dalam G) harus membuat sel tak walkable di
  `[row, col]` yang dihitung dengan rumus `walkable.py`. Tes ini wajib lulus sebelum hal lain.
- **Lapisan lantai:** meja di dalam mesh fixture (atap 0,75 m di atas lantai) tidak membuat atapnya walkable; sel di
  bawahnya tak walkable; sel di sekitarnya tak walkable sejauh radius agen.
- **Penghalang tinggi:** objek `obstacle` 1 x 1 x 2 m membuat semua sel di bawahnya tak walkable (menjaga keputusan 8).
- **Peran:** Plane menambal celah lantai menyambungkan dua pulau; `no_walk` memotong; `ignore` membuang serpihan
  melayang 1,2 m di atas lantai sehingga sel di bawahnya kembali walkable.
- **Server:** validasi `PUT /bake` menolak `cell_m`, origin, ukuran, atau panjang bit yang salah, dan revisi basi;
  `publish-graph` menolak draf basi; `/walkable/check` sama dengan `room_warnings` pada grid yang sama; APK lama tetap
  menerima `graph`.
- **Kontrak:** grid hasil bake lolos `decode` Python dan fixture parse `WalkableGrid` C# yang ada.
- **Data nyata:** bake mesh 12b di Node, hasil dibandingkan dengan grid `scan` area yang sama (dilaporkan, bukan gerbang).
- **Uji pakai:** 3 sampai 5 orang (campuran tim Unity dan non-Unity) dengan tugas "sambungkan rute ke POI X" dan
  "tutup lorong staf", dicatat waktu dan kesalahan.

## 10. Risiko

1. **Waktu bake 12b (sekitar 450 ribu segitiga) di WASM belum diukur.** Bila bake penuh terlalu lambat untuk update
   otomatis, pakai bake per tile; keputusan diambil dari angka task 0.
2. **Erosi Recast (jarak chamfer) tidak sama persis dengan `erode` lingkaran di `walkable.py`.** Diterima, karena
   area sumber `mesh` hanya punya satu pemilik; selisih diukur di task 0.
3. **Serpihan 12b di pita 0 sampai 1,8 m** bisa memotong jalan palsu dan menuntut banyak objek `ignore`. Jumlahnya
   diukur di task 0.
4. **Offset lantai 25 cm** di kerangka G v3 bisa menandakan masalah penyelarasan yang juga memengaruhi tinggi konten
   AR. Diperiksa terpisah; desain ini tidak bergantung pada lantai di z = 0.
5. **Grid besar:** batas `MAX_CELLS` pada 0,20 m berarti sekitar 200 x 200 m per area. Gedung lebih besar butuh
   beberapa area, sama dengan sekarang.
6. **Memori GPU:** atlas 8192 sekitar 256 MB tanpa kompresi; editor memakai atlas 4096.
7. **Pulau semu di dalam benda tertutup.** Pilar atau kotak tertutup di mesh bisa menyisakan sel walkable di dalamnya
   (alasan yang sama dengan keputusan 8). Erosi menghapus yang sempit; sisanya muncul sebagai pulau kecil di panel
   Masalah. Ambang luas pulau yang disembunyikan diputuskan dari angka task 0.
8. **Server menerima hasil bake dari klien.** Validasi format dan batas mencegah data rusak, tetapi tidak membuktikan
   bahwa grid berasal dari input yang tersimpan. Diterima untuk alat admin; metadata bake disimpan untuk penelusuran.

## 11. Prasyarat dan urutan

0. **Task 0, spike buang (di Node, data lokal 12b):** bake mesh 12b, ukur waktu bake penuh, jalankan tes sumbu,
   ambil lapisan lantai, hitung pulau dan sel diblokir serpihan, bandingkan dengan grid `scan`. Keluaran: angka dan
   gambar grid. Desain dikunci ulang bila angka mengubah keputusan (tile, parameter).
1. Server: tabel, CLI impor mesh, endpoint objek, pengaturan, check, bake, perubahan publish. Pytest.
2. Web: modul bake murni + tes Node, lalu Web Worker.
3. Web: editor 3D (viewport, Hierarchy, Inspector, gizmo, preset, panel Masalah, status bar, Terbitkan).
4. Uji pakai dan perbaikan.
5. **Uji ujung ke ujung** (navigasi di ponsel memakai walkable hasil bake) **menunggu v3 diterbitkan sebagai versi
   aktif.** Waktunya keputusan Bagus; v3 belum aktif per 29 Nov. Task 1 sampai 4 tidak menunggu ini.

Pertanyaan terbuka (tidak memblokir task 0 sampai 3):
- Penyebab lantai v3 di z = -0,246 m.
- Kapan v3 diterbitkan sebagai versi aktif.

## 12. Sumber yang dicek

- `isaac-mason/recast-navigation-js`: MIT, push terakhir 2026-10-30; README menyatakan dukungan web dan Node;
  `@recast-navigation/playcanvas` 0.44.0 (npm, 2026-10-30), peer `playcanvas ^2.0.0`.
- Fungsi tingkat rendah di `packages/recast-navigation-core/src/recast.ts`: `createHeightfield`,
  `rasterizeTriangles`, `filterLowHangingWalkableObstacles`, `filterLedgeSpans`, `filterWalkableLowHeightSpans`,
  `buildCompactHeightfield`, `erodeWalkableArea`, `markBoxArea`, `markConvexPolyArea`.
- Binding Python Recast yang terawat tidak ditemukan di PyPI (dicek: `recastnavigation`, `pyrecastdetour`,
  `recast-navigation`, `pyrecast`, `recast4py`).

## 13. Yang diserahkan ke pembangun

Struktur komponen React, gaya visual mengikuti dashboard, nama kolom dan migrasi, jalur berkas mesh di penyimpanan
versi, rumus persis `floor_z`, cara visualisasi lapisan walkable di viewport, dan nilai debounce.
