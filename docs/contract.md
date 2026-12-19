# Kontrak server dan aplikasi: /localize dan /navgraph

Dua jawaban ini dibaca aplikasi eutopos-mobile. Bentuknya dijaga supaya aplikasi lama tetap jalan
saat server berubah (prinsip 4 di `docs/plans/2026-10-24-roadmap-multifloor-tasking.md`).

## Versi

Setiap jawaban v1 membawa `contract_version` (bilangan bulat, sekarang `1`), didefinisikan di
`server/contract.py`. Jawaban dari server yang lebih lama tidak memuat bidang ini, dan klien
memperlakukannya sebagai versi 0.

| Perubahan | Versi |
|---|---|
| Menambah bidang baru | tetap. Klien lama mengabaikan bidang yang tidak dikenal. |
| Mengubah arti, tipe, atau satuan bidang yang ada | naik |
| Menghapus bidang | naik |

Saat versi naik, endpoint lama tetap dilayani sampai klien lama tidak dipakai lagi.

## Bidang oklusi pada GET /navgraph

- `floor_z` (float atau `null`) adalah elevasi lantai dalam meter pada sumbu Z kerangka gedung G,
  diambil dari bake area aktif.
- `occluder` memuat `sha256`, `triangles`, dan `bytes` untuk `GET /occluder.bin`, atau `null`
  jika mesh penghalang tidak tersedia. Hash dan ukuran dihitung dari EOCC tanpa gzip.
- Tanpa database, kedua bidang bernilai `null`. Penambahan ini mempertahankan `contract_version`.

## Berkas contoh bersama v1

Tiga berkas di `tests/fixtures/` ditulis dari jawaban server sungguhan, bukan JSON buatan tangan.
`tests/test_contract.py` menjalankan server dan membandingkan jawabannya dengan berkas itu, jadi
mengubah bentuk jawaban tanpa mengubah berkas membuat tes gagal.

| Berkas | Jawaban |
|---|---|
| `localize_ok.json` | `POST /localize` berhasil, dengan `pose_model` dan `pose_building` |
| `localize_failed.json` | `POST /localize` gagal (inlier kurang), kedua pose `null` |
| `navgraph_response.json` | `GET /navgraph` dengan graf terbit, `walkable`, dan `revision` |

`walkable_payload.json` (sudah ada) adalah bagian `walkable` dari `navgraph_response.json`.

**eutopos-mobile menyalin berkas-berkas ini byte demi byte** ke
`Assets/Eutopos/Tests/EditMode/` dan mem-parse-nya di tes EditMode. Mengubah satu berkas berarti
menyalin ulang ke repo aplikasi dan menjalankan tesnya di sana.

Catatan: `revision` selalu berformat ISO 8601 dengan zona (`+00:00`). Klien harus memperlakukannya
sebagai string buram untuk dibandingkan, bukan menguraikannya sebagai tanggal.

## Lokalisasi MapSet v2

`POST /v2/localize` dan `POST /v2/localize-multi` memakai formulir multipart seperti
`/localize` dan `/localize-multi`. Tambahkan `hint_area_id` opsional untuk menyertakan
anggota yang dikenal dalam empat kandidat terbaik. Petunjuk yang tidak dikenal diabaikan.
Kedua endpoint menerima bidang `area_ids` berulang (maksimal 8 ID anggota lantai aktif).
Jika tidak satu pun dilayani, responsnya HTTP 409 `floor is not served`.
Dengan filter ini, `compare_floors` (bawaan `false`) dapat diaktifkan untuk membandingkan
kandidat di luar lantai aktif. Bila hasilnya `reason: "other_floor"`, pose ditolak dan
`other_area_id` menunjukkan anggota lantai lain. Bidang `other_area_id` hanya ada bila
`area_ids` dikirim dan bernilai `null` bila tidak ada pemenang di lantai lain.

Untuk satu foto, `prior_x`, `prior_y` dan `prior_radius_m` dinyatakan dalam meter di M.

- `contract_version` bernilai 2. `map_set` adalah slug. `map_set_revision` adalah penanda
  buram 12 digit heksadesimal untuk membandingkan susunan versi, pose dan penyelarasan.
- `area_id` dan `map_version` menunjuk anggota pemenang. `pose_model` tetap di model SfM
  anggota itu. Semua `pose_building` termasuk per frame memakai kerangka bersama M
  (meter, tangan kanan, Z ke atas), dengan orientasi kamera xyzw. `alignment` multi-frame
  memetakan M setelah konversi sumbu Unity ke sesi AR. V1 tetap memakai G milik area.
- `candidates` mencantumkan `area_id`, `status` (`ok` atau `failed`) dan `inliers` tiap
  kandidat yang dicocokkan. Konsensus dihitung terpisah per anggota. Untuk multi-frame,
  skor kandidat menjumlahkan inlier frame yang sepakat, atau semua frame jika gagal.
  `inliers` di tingkat atas tetap milik satu frame terbaik seperti v1.
- `status: ok` disertai `reason: null`. Jika jarak 3D ke pesaing yang lolos lebih dari
  1,0 m, pemenang perlu minimal dua kali inlier pesaing itu. Jika kurang, alasannya
  `ambiguous_member`. Bila tidak ada kandidat lolos, alasannya `low_inliers` untuk satu
  foto atau `no_consensus` untuk multi-frame. Kegagalan memberi `status: failed` untuk
  satu foto atau `status: not_found` untuk multi-frame. Pose, area, versi dan penyelarasan
  bernilai `null` bila gagal.
- `t_s` memuat waktu ekstraksi (`prep`, `global`, `local`), jumlah waktu `match` kandidat
  dan waktu `total` dalam detik. Log operasi menyertakan slug, petunjuk dan inlier per kandidat.

HTTP 404 berarti mode mati. HTTP 503 berarti MapSet belum tersedia. Periksa
`GET /health` pada bidang `map_set`. Cara mengaktifkan ada di `deploy/README.md`.

`tests/test_mapset_localize.py` membandingkan seluruh respons dengan contoh sintetis di
`tests/fixtures/` yang diambil melalui aplikasi FastAPI.

| Berkas | Jawaban |
|---|---|
| `localize_v2_ok.json` | Satu foto, pemenang di anggota selain induk |
| `localize_v2_ambiguous.json` | Dua posisi berselisih, keunggulan inlier tidak cukup |
| `localize_v2_multi_ok.json` | Tiga frame sepakat di anggota pemenang |
| `nav_v2_response.json` | `GET /v2/nav` untuk dua anggota selantai dengan grid gabungan dan tujuan di M |

### Navigasi MapSet v2

`GET /v2/nav` mengembalikan satu area jalan gabungan per lantai untuk anggota MapSet yang sedang
dilayani, memakai cuplikan pose yang sama dengan `/v2/localize`. Mode mati dijawab HTTP 404 dan
MapSet belum siap dijawab HTTP 503.

- `contract_version` bernilai 2, `map_set` adalah slug, `map_set_revision` adalah revisi susunan
  anggota yang dilayani, dan `revision` adalah 12 digit heksadesimal pertama SHA-256 isi jawaban
  lain (`sort_keys=True`). Respons membawa `ETag: "<revision>"` dan `Cache-Control: no-cache`,
  serta menjawab HTTP 304 bila cocok dengan `If-None-Match`.
Dengan publikasi MapSet aktif, `floors` mengikuti `order_index`. `floor_id` berupa UUID,
`label` nama lantai. Grid, tujuan, masalah lantai, serta `members[].floor_id` dan `floor_z`
berasal dari publikasi. Anggota tanpa penempatan terbit mendapat nilai null. Anggota yang
dilepas hilang dari daftar tanpa mengubah grid. Lantai kosong boleh memiliki `walkable: null`.
Tujuan di M memakai `area_id: null` serta dapat menyertakan bidang opsional `category` (salah
satu dari 12 kategori MapSet), `aliases` (daftar string), dan `featured` (hanya disertakan
dengan nilai `true` untuk tujuan pilihan beranda; dihilangkan bila `false` agar respons lama
dan cuplikan sebelumnya tetap identik). Pembaca memperlakukan bidang yang tidak ada atau tidak
sah sebagai nilai bawaan (tanpa kategori, tanpa alias, bukan pilihan) tanpa menggugurkan tujuan,
dan cuplikan publikasi lama tetap valid tanpa penulisan ulang. Semantik HTTP 404 (mode mati)
serta HTTP 503 (MapSet belum siap) tidak berubah. Kotak
`ignore` terbit dibawa dari M ke G anggota untuk EOCC, memakai tinggi terbit tanpa memerlukan
bake per area. Lihat `tests/fixtures/nav_v2_managed_response.json`. Draf tidak dibaca oleh
pengunjung dan versi kontrak tetap 2.

Dua bidang di tingkat atas ikut menentukan `revision` dan `ETag`:

- `connectors` adalah daftar objek `{id, name, kind, points}` terbit. `id` berupa UUID,
  `name` berupa teks, `kind` bernilai `stairs` atau `elevator`. Tiap penghubung memiliki
  2 sampai 20 titik berurutan `{floor_id, x, y, z}` dalam meter di M. Pada titik henti,
  `floor_id` adalah UUID lantai dan `z` diisi dari `floor_z` saat terbit (di draf `null`).
  `floor_id: null` menandai bordes dengan tinggi eksplisit. Tangga menghubungkan dua
  lantai berbeda melalui nol atau lebih titik bordes. Lift hanya memuat titik henti
  di lantai yang berbeda. Publikasi lama tanpa bidang ini menghasilkan `[]`.
- `stair_guidance` (`"text"` atau `"arrows"`) dibaca langsung dari MapSet. Pengaturan
  ini tidak ikut draf, publikasi, atau pemulihan dan tidak menaikkan revisi draf.

Tanpa publikasi aktif, `connectors` bernilai `[]` dan `stair_guidance` bernilai `"text"`.
Tanpa publikasi aktif, termasuk sesudah penyiapan pertama, berlaku aturan gabungan lama:

- `floors` diurutkan dari lantai terendah (`floor_z` menaik). Anggota digabung ke lantai yang sama
  bila selisih `floor_z` di M terhadap anggota terendah lantai itu paling besar 1,0 m. Tiap elemen
  memuat:
  - `floor_id`, `label`, `floor_z`: diambil dari anggota pertama lantai itu (induk lebih dulu,
    lalu urutan layanan). `floor_z` dinyatakan dalam meter di kerangka bersama M.
  - `area_ids`: daftar ID anggota pada lantai itu.
  - `walkable`: objek grid (`frame: "building"`, `units: "m"`, `cell_m`, `origin`, `width`,
    `height`, `bits`) ditambah `targets` (`id`, `name`, `x`, `y`, `area_id`). Grid dan semua
    koordinat tujuan berada di kerangka bersama M (`frame` tetap `"building"` karena M adalah
    kerangka G milik induk dan klien web mewajibkan nilai itu). Sel gabungan berukuran 0,10 m dan
    turun ke 0,20 m hanya bila melebihi 1.000.000 sel; bila tetap melebihi batas pada 0,20 m,
    `walkable` bernilai `null`.
  - `issues`: daftar masalah tingkat lantai.
- **Aturan gabungan grid:** sel di M bernilai walkable bila pusatnya jatuh pada sel walkable di
  salah satu anggota lantai itu ("salah satu anggota cukup"), karena bit grid terbit tidak
  membedakan daerah terhalang dari daerah yang tidak terpindai. Akibatnya, untuk menutup daerah
  tumpang tindih agar tidak bisa dilalui, kotak penghalang harus dipasang di semua anggota yang
  meliputinya.
- `members` memuat seluruh anggota yang dilayani dalam urutan layanan: `area_id`, `label`,
  `map_version`, `floor_id` (`null` bila anggota dilewati dari perutean), `floor_z` di M (`null`
  bila belum ada bake berhingga), `pose` (`tx`, `ty`, `tz`, `yaw_deg` dari G anggota ke M), dan
  `occluder` (`true` bila `floor_z` diketahui dan berkas mesh versi anggota tersedia di disk).
- Semua nilai `kind` pada `issues`:
  - Tingkat atas (`issues`, per anggota yang belum bisa dirutekan): `no_walkable` (belum ada
    terbitan walkable atau tidak ada sel walkable), `invalid_walkable` (isi grid terbit rusak),
    `no_floor_z` (belum ada bake atau `floor_z` tidak berhingga).
  - Per lantai (`floors[].issues`): `island` (komponen terpisah selain yang terbesar dengan luas
    minimal 1,0 m2, memuat `area_m2`, `area_ids`, `x`, `y` di M), `target_far` dan
    `target_disconnected` (dari pemeriksaan ruangan, memuat `target_id`, `name`, `distance_m`),
    serta `grid_too_large` (bentang lantai melebihi batas sel pada 0,20 m sehingga `walkable`
    bernilai `null`).

`GET /v2/occluder.bin?area_id=<id>` mengembalikan biner EOCC v1 untuk satu anggota MapSet dalam
**kerangka G milik anggota itu** (bukan M). Klien memasangnya di M dengan `members[].pose`.
Header `ETag`, `Cache-Control: no-cache`, `Vary: Accept-Encoding`, HTTP 304, dan kompresi gzip
mengikuti `GET /occluder.bin` v1. Permintaan untuk `area_id` di luar anggota yang dilayani dijawab
HTTP 404 (`area is not a served map set member`), dan bila mesh atau bake anggota tidak tersedia
dijawab HTTP 404 (`occluder not available`).

`tests/test_mapset_nav.py` membandingkan jawaban `GET /v2/nav` dengan `tests/fixtures/nav_v2_response.json`.

## Isi tangga dari pemindaian (API dashboard)

Tiga rute untuk menyusun usulan pose lantai dan bentuk tangga dari pemindaian tangga yang sudah
tersimpan. Rute baca terbuka untuk pengguna dashboard; rute tulis khusus admin.

- `GET /api/map-sets/{id}/stair-scans`: mengembalikan daftar
  `[{job_id, area_id, status, created_at, frames, rise_m}]` berurutan dari terbaru. Memuat
  pekerjaan `done` atau `failed` di gedung yang sama yang memiliki `capture/frames.jsonl` dan
  berkas fitur serta beda tinggi 2 sampai 6 m. Pemindaian dengan berkas rusak dilewati, dan rekaman yang sama
  (unggahan ulang) hanya muncul sekali, yaitu pekerjaan terbarunya.
- `POST /api/map-sets/{id}/stair-surveys` (admin): menerima `{upper_floor_id, lower_floor_id, job_ids}`
  (1 sampai 5 `job_id` unik dari gedung yang sama, dua lantai berbeda) dan menjawab HTTP 201
  dengan baris perhitungan berstatus `queued`. Dua pekerjaan dengan rekaman yang sama dijawab HTTP 422. Menjawab HTTP 409 bila konten MapSet belum
  disiapkan (`content not set up`) atau sudah ada perhitungan aktif (`survey is already active`).
- `GET /api/map-sets/{id}/stair-surveys/latest`: mengembalikan baris perhitungan terbaru beserta
  `summary`, atau `null` bila belum pernah dijalankan.

Usulan pose dari perhitungan tangga disimpan sebagai `MapSetPose` berstatus `proposed` dengan
sumber baru `source: "stairs"` dan `stats` yang memuat `reference_entry_id` serta
`reference_pose_id`. `POST /api/map-set-poses/{pose_id}/apply` mengecualikan `source: "stairs"`
dari penolakan usulan lintas lantai; usulan `source: "registration"` lintas lantai tetap ditolak
HTTP 409 (`proposal is from another floor`). Bila pose acuan berubah setelah diterapkan, status
kesegaran anggota berubah menjadi `reference_changed` seperti pose registrasi lainnya.
