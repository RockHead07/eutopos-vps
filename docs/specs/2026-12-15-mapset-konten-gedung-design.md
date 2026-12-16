# MapSet sebagai pemilik isi navigasi gedung (desain)

Tanggal: 15 Desember 2026. Status: keputusan bagian 2 disetujui Bagus. Dasar: `main` `7fc7d56`.
Menggantikan bagian 9.1, 9.2, dan aturan kepemilikan di bagian 11 pada
`docs/specs/2026-12-07-mapset-multi-lantai-design.md`. Bagian lain spec itu (pose, registrasi, lokalisasi) tetap berlaku.

## 1. Masalah

Pengembang ingin menyunting seluruh gedung di satu editor. Sekarang POI, penghalang, tambalan, dan area jalan milik tiap
peta, sehingga satu perubahan bisa berarti membuka beberapa peta, dan penghalang di daerah bertumpuk harus dipasang dua
kali. Akar masalahnya kepemilikan data, bukan tampilan.

**Pola vendor**, dibaca dari scene contoh publik mereka (tingkat desain, tanpa menyalin kode):

- MultiSet (`MultiSet-AI/multiset-unity-sdk`, scene Navigation): `Map Space` berisi mesh peta dan satu
  `NavigationContent` yang memuat semua POI, penghalang, lantai bantu, dan satu NavMesh. Mesh semua peta MapSet dipasang di
  bawah satu objek sebagai acuan Editor saja.
- Immersal (`immersal/imdk-unity`, scene NavigationSampleNavMesh): beberapa `XR Map` dan semua tujuan berada sejajar di
  bawah satu `XR Space`. Satu NavMesh dihitung dari denah bersih.

Kesimpulan: peta tetap terpisah, isi navigasi milik ruang bersama.

## 2. Keputusan (disetujui Bagus 15 Des)

1. POI, objek, lantai, dan area jalan milik MapSet, dalam kerangka M. Peta hanya menyumbang mesh dan lokalisasi.
2. Satu MapSet per gedung, disunting per lantai di halaman yang sama.
3. Area jalan dihitung otomatis dari mesh, lalu dikoreksi dengan tambalan dan penghalang.
4. Suntingan tersimpan otomatis sebagai draf. Satu tombol Terbitkan untuk seluruh MapSet, dan terbitan lama bisa dipulihkan.
5. Satu penyunting pada satu waktu. Simpanan yang bertabrakan ditolak, tidak digabung.
6. Hanya dashboard web yang bisa menyunting.
7. Isi lama dipindahkan otomatis sekali, di posisi fisik yang sama. Data lama disimpan sebagai cadangan.
8. Bila pose satu peta dikoreksi, isi MapSet tetap di tempat.
9. Peta anggota tidak lagi punya editor sendiri. Membukanya mengarah ke MapSet di lantai itu.
10. Lantai adalah data resmi dengan nama dan urutan, dan boleh berisi beberapa peta.
11. POI punya kategori dan nama lain untuk pencarian. Jam buka, foto, dan deskripsi tidak dikerjakan.
12. Masalah saat terbit menjadi peringatan, kecuali kerusakan yang mematikan navigasi.

**Bukan tujuan:** melebur mesh atau model lokalisasi, rute lewat tangga, penyuntingan bersama, editor di Unity, lantai yang
digambar dari nol, dan impor denah CAD.

## 3. Area jalan

**Aturan:** untuk tiap lantai, setiap mesh anggota dibawa ke M lalu dihitung sendiri dengan SEMUA objek lantai itu, di satu
kisi yang sama. Hasilnya disatukan: sel bisa dilalui bila salah satu hitungan menyatakannya bisa dilalui. Karena penghalang
masuk ke setiap hitungan, penghalang selalu menutup walau peta bertumpuk.

**Pengukuran** pada salinan dua peta nyata yang bertumpang tindih (458 ribu dan 100 ribu segitiga), di Node:

| Cara | Komponen utama | Dibanding area terbit | Rute antar 6 tujuan | Waktu |
| --- | --- | --- | --- | --- |
| Grid terbit per peta, disatukan (sekarang) | 153,6 m² | acuan | 15 dari 15 | 239 ms |
| Mesh dilebur, satu hitungan | 149,8 m² | hilang 4,6, tambah 1,1 m² | 15 dari 15 | 185 ms |
| **Per mesh di M dengan objek bersama, disatukan** | 156,4 m² | hilang 0,7, tambah 3,7 m² | 15 dari 15 | 155 ms |

Melebur mesh ditolak: pergeseran sambungan 0,13 sampai 0,25 m menebalkan dinding dan memakan area jalan.

**Kisi lantai** berjangkar di titik nol M dengan kelipatan `cell_m`. Luasnya dari batas mesh anggota dalam pita
`floor_z - 0,5` sampai `floor_z + 2,5`, ditambah satu sel. Ukuran sel 0,10 m, turun ke 0,20 m bila melebihi 1.000.000 sel.
Bila tetap melebihi, lantai itu ditolak dengan pesan. Parameter bake memakai nilai bawaan `AreaNav`.

**Tinggi lantai:** tiap anggota memakai perkiraan `floorZ` dari mesh-nya sendiri. `floor_z` lantai adalah milik anggota
pertama di lantai itu (induk lebih dulu).

Perhitungan terjadi di browser, seperti sekarang. Server memvalidasi bentuk grid dan memeriksa bahwa masukannya masih sama.

## 4. Model data

Migrasi `0013`, hanya menambah.

| Tabel | Isi |
| --- | --- |
| `map_set` + `content_revision` (int, bawaan 0) | Kunci optimistik semua suntingan isi |
| `map_set_entry` + `floor_id` (boleh null) | Lantai tempat peta itu berada |
| `map_set_floor` | `id` (uuid), `map_set_id`, `name`, `order_index`, `floor_z` (boleh null) |
| `map_set_poi` | `id` (uuid), `map_set_id`, `floor_id`, `name`, `category`, `aliases` (JSON), `x`, `y` |
| `map_set_object` | `id` (uuid), `map_set_id`, `floor_id`, dan bidang `NavObject` dalam M |
| `map_set_publication` | `id`, `map_set_id`, `content_revision`, `payload` (JSON), `active`, `published_by`, `published_at` |

- `id` lantai, POI, dan objek dibuat klien (uuid). Undo atas penghapusan memulihkan `id` yang sama.
- Paling banyak satu publikasi `active` per MapSet (indeks unik parsial, seperti `one_applied_pose_per_entry`).
  Disimpan 20 terakhir.
- **MapSet terkelola** = punya minimal satu lantai. MapSet tanpa lantai berperilaku persis seperti sekarang.
- Kategori: `classroom`, `lab`, `office`, `meeting`, `toilet`, `prayer`, `canteen`, `lift`, `stairs`, `entrance`, `service`,
  `other`. Nama POI 1 sampai 80 karakter, unik per lantai tanpa membedakan huruf besar. Paling banyak 10 nama lain, masing-masing
  1 sampai 80 karakter.

## 5. API

Semua di bawah `/api/map-sets/{id}/content`. Membaca untuk semua pengguna yang masuk, menulis untuk admin.

| Rute | Fungsi |
| --- | --- |
| `GET` | Isi lengkap: `revision`, `floors`, `pois`, `objects`, `params`, `members`, `publications`. Bila belum terkelola: `setup` berisi usulan lantai dan jumlah isi lama |
| `POST /setup` | Membuat lantai, memasang anggota, dan memindahkan isi lama. Hanya sekali |
| `POST /ops` | Daftar perubahan atomik: `put` atau `delete` untuk `floor`, `poi`, `object`, dan `assign` anggota ke lantai |
| `POST /check` | Masalah dari grid draf tanpa menulis apa pun |
| `POST /publish` | Memvalidasi masukan, menyimpan publikasi, mengaktifkannya |
| `POST /revert` | Mengaktifkan publikasi lama. Draf tidak berubah |
| `DELETE` | Keluar dari mode terkelola: isi MapSet dan publikasinya dihapus, isi lama per peta dipakai lagi |

- Setiap tulisan membawa `revision`. Berbeda dari server: 409 `stale revision`, tidak ada yang tersimpan.
- `publish` membawa grid per lantai dan masukan tiap anggota (`version_id`, `pose_id`, `mesh_sha256`, `floor_z`). Bila salah satu
  sudah berganti: 409 `map inputs changed`.
- **Penghalang terbit:** lantai beranggota tanpa sel yang bisa dilalui, dan grid yang tidak sah. Selain itu peringatan.

## 6. Layanan pengunjung

- `/v2/nav` memakai publikasi aktif bila ada. Tanpa publikasi aktif, jawabannya sama persis dengan sekarang. Karena itu
  menyiapkan isi MapSet tidak mengubah apa pun bagi pengunjung sampai terbit pertama.
- `floor_id` adalah `id` lantai. `targets` memuat `id`, `name`, `category`, `aliases`, `x`, `y`, dan `area_id: null`. Penambahan ini
  aditif, `contract_version` tetap 2. `members[].floor_id` dan `floor_z` dari publikasi.
- `/v2/occluder.bin` memakai kotak `ignore` milik lantai anggota itu, dibawa ke G anggota.
- Endpoint v1 tidak berubah dan tetap membaca isi lama area induk.
- `/nav/` sudah membaca `floor_id` apa saja dan tidak diubah di rencana ini. Pencarian memakai kategori dan nama lain adalah
  pekerjaan terpisah setelah editor selesai.

## 7. Editor

Pola pengelola gedung besar yang diikuti: lantai sebagai penyaring utama, dan fitur baru mewarisi lantai serta tinggi dari
lantai yang sedang tampil (dokumentasi ArcGIS Indoors tentang floor-aware maps).

- **Satu halaman:** `/mapset/?id=&floor=`. Pemilih lantai selalu terlihat. Hanya mesh, POI, dan objek lantai aktif yang tampil,
  dengan pilihan menampilkan lantai lain samar.
- **Hierarki** lantai aktif: Peta, Objek, POI. POI punya kotak cari dan penyaring kategori. Pencarian bisa mencakup semua
  lantai, dan memilih hasil di lantai lain memindahkan lantai.
- **Menyunting** tidak pernah menanyakan peta. Objek dan POI baru masuk ke lantai aktif. Posisi dan arah selalu M.
- **Area jalan** ditampilkan sebagai satu bidang per lantai dan dihitung ulang setelah tiap perubahan objek atau pose.
- **Masalah dan uji rute** memakai draf, jadi bisa diperiksa sebelum terbit. Masalah semua lantai dirangkum per lantai.
- **Status** selalu menunjukkan satu dari: menyimpan, tersimpan, gagal, dan perbedaan dengan terbitan.
- **Terbitkan** menampilkan ringkasan per lantai dan daftar peringatan. Riwayat terbitan ada di menu yang sama.
- **Menyiapkan:** MapSet yang belum terkelola menampilkan satu layar berisi usulan lantai dan jumlah isi yang dipindahkan.
- **Peta** (pose, registrasi, versi) tetap disunting di editor yang sama, di bagian Peta. Kalibrasi dan foto pemindaian menjadi
  menu peta terpilih.
- `/area/?id=` milik anggota MapSet terkelola dan `/mapset/?id=&edit=` mengarah ke lantai yang sesuai. Editor anggota lama beserta
  kode latarnya dihapus.

## 8. Siklus hidup dan jalan pulih

| Kejadian | Akibat | Jalan pulih |
| --- | --- | --- |
| Peta baru ditambahkan | `floor_id` null, belum ikut area jalan | Editor mengusulkan lantai dari tingginya, admin memasang |
| Pose atau versi peta berganti | Isi tetap. Draf area jalan dihitung ulang. Terbitan lama tetap dilayani | Periksa masalah, terbitkan |
| Pose peta basi | Peta itu tidak ikut hitungan, muncul sebagai peringatan | Perbaiki pose, terbitkan |
| Peta dikeluarkan | Isi lantai tetap. Area jalan tanpa peta itu | Terbitkan |
| Terbitan salah | Pengunjung terdampak | Pulihkan terbitan sebelumnya |
| Dua admin menyunting | Simpanan kedua 409 | Isi dimuat ulang, undo dikosongkan |
| Ingin kembali ke cara lama | Isi per peta masih ada | `DELETE /content` |
| MapSet dihapus | Isi MapSet ikut terhapus | Konfirmasi menyebut jumlahnya. Isi per peta masih ada |

Selama MapSet terkelola, API isi per area (ruangan, objek, bake, terbit) milik anggotanya menolak tulisan dengan 409
`content is managed by the map set`, supaya tidak ada dua sumber.

## 9. Selesai berarti

1. Lantai 10 diatur dari menyiapkan sampai terbit tanpa membuka editor per peta.
2. Setelah terbit pertama, keenam tujuan terjangkau satu sama lain di `/nav/`, seperti sebelumnya.
3. Penghalang di daerah bertumpuk cukup dipasang sekali.
4. Lantai kedua bisa ditambahkan di halaman yang sama.
5. Tidak ada tautan di dashboard yang membuka editor isi per peta untuk anggota MapSet terkelola.

## 10. Yang belum diketahui

- Waktu hitung di browser untuk lantai yang jauh lebih besar dari lantai 10. Pengukuran di atas dari Node di laptop.
- Memori browser saat banyak lantai. Karena itu hanya mesh lantai aktif yang dimuat ke tampilan.
- Perilaku dua lantai nyata, menunggu peta lantai 9.
