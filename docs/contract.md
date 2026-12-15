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
