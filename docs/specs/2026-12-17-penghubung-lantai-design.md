# Penghubung lantai dan panah di tangga (desain 2 dari 2)

Tanggal: 17 Desember 2026. Status: disetujui pemilik repo. Tahap 1 lewat PR #160, tahap 2 lewat PR #162, tahap 3 ditunda. Dasar: `main` `a660b65`.
Rencana: `docs/plans/2026-12-17-penghubung-1-server-editor.md`, `-2-rute-antar-lantai.md`, dan `-3-panah-tangga.md`.
Diubah 17 Desember setelah diputar ulang dengan putusnya pelacakan: gangguan di tangga dan tiba otomatis (bagian 9), kriteria 4 dan 6
(bagian 11), dan persiapan tanpa meteran (bagian 12).
Dikoreksi saat rencana ditulis: cara menyetel tinggi saat tiba otomatis (bagian 9), tombol "Saya masih di ..." (bagian 8), dan letak
sakelar panah di tahap 3 (bagian 10).
Bergantung pada `docs/specs/2026-12-17-pengaman-salah-lantai-design.md` (desain 1).
Menggantikan butir "rute lewat tangga" di daftar bukan tujuan pada `docs/specs/2026-12-15-mapset-konten-gedung-design.md`, dan
`nav_link` pada `docs/specs/2026-12-07-mapset-multi-lantai-design.md`.

## 1. Maksud

Pemilik repo ingin satu editor untuk seluruh gedung, dengan lantai yang disambung lewat objek tangga 3D seperti di Unity, dan panah
AR yang tetap tampil di tangga. Sekarang rute berhenti bila tujuannya di lantai lain, dan posisi pengguna dihapus saat pindah lantai.

Tangga tidak dipetakan. Empat pendekatan pemetaan tangga sudah gagal pada data nyata, sebagian karena dua lantai yang mirip tertukar.

**Pengukuran** (tiga pemindaian menuruni tangga yang sama, satu bordes, beda tinggi sekitar 4 m). Tiap pemindaian dipasang
terpisah ke peta lantai atas dan bawah, lalu hubungan kedua peta dibandingkan antar pemindaian di kaki tangga:

| Selisih antar pemindaian | Rentang |
| --- | --- |
| Mendatar | 0,14 sampai 0,50 m |
| Tinggi | 0,07 sampai 0,29 m |
| Arah | 3 sampai 10 derajat (satu pemindaian hanya punya 8 dan 9 foto sepakat) |

Batasnya: kesalahan yang sama di semua pemindaian tidak terlihat, belum ada data naik, dan datanya dari aplikasi Capture, bukan
WebXR. Proyek lain yang serupa (NaviPet, Unity dengan MultiSet, iPhone) mencatat tinggi meleset 0,5 sampai 1 m di tangga dan rute
hilang 6 sampai 47 detik setelah tiba ([issue 159](https://github.com/navipet-senior-project/NaviPetUnity/issues/159)).

## 2. Tujuan dan batas

**Tujuan**
1. Admin memasang tangga dan lift sebagai objek di editor MapSet, ikut draf, undo, dan Terbitkan.
2. Rute dari lantai mana pun ke lantai mana pun lewat tangga atau lift.
3. Setelah tiba di lantai tujuan, rute langsung tampil tanpa menunggu server.
4. Panah tampil di tangga bila admin menyalakannya.

**Bukan tujuan:** memetakan tangga, lokalisasi foto di tangga, panah di dalam lift, eskalator, barometer, preferensi "hindari tangga",
dan deteksi tangga otomatis dari mesh.

**Gagal bila:** pengguna didorong menatap HP sambil menuruni tangga tanpa peringatan, atau rute hilang setelah tiba.

**Keselamatan.** Arahan pembimbing 9 Desember: tidak ada navigasi AR di tangga. Karena itu panah di tangga **mati secara bawaan**
dan hanya menyala per MapSet oleh admin. Memakainya untuk demo atau laporan menunggu pembicaraan dengan pembimbing. Tanpa
panah, semua tujuan lain tetap tercapai.

## 3. Pendekatan

| Pendekatan | Untung | Rugi |
| --- | --- | --- |
| **A. Objek penghubung di editor, bordes sebagai titik cek** (dipilih) | Mudah dikoreksi, tidak butuh peta tangga, mirip penghubung Unity | Bentuk dan tinggi diatur manual |
| B. Bentuk tangga diambil dari jejak pemindaian | Lebih otomatis | Mewarisi drift, butuh pemindaian khusus. Bisa ditambahkan nanti sebagai pengisi awal A |
| C. Tangga dipetakan dan dilokalisasi | Posisi bisa dikoreksi di tangga | Gagal empat kali |

NavMeshLink Unity adalah sambungan lurus dua ujung, jadi tangga yang berbelok butuh titik tambahan.

## 4. Model penghubung

Jenis isi baru `connector`, milik MapSet dalam kerangka M, setara dengan `poi` dan `object`.

| Bidang | Isi |
| --- | --- |
| `id` | uuid dari klien |
| `name` | 1 sampai 80 karakter |
| `kind` | `stairs` atau `elevator` |
| `points` | 2 sampai 20 titik berurutan `{floor_id, x, y, z}` |

- **Titik henti** punya `floor_id` dan `z: null`. Tingginya selalu tinggi lantai itu.
- **Titik bordes** punya `floor_id: null` dan `z` dalam meter M, di permukaan bordes.
- `stairs`: titik pertama dan terakhir adalah titik henti di dua lantai berbeda, sisanya titik bordes. Tangga yang melewati tiga
  lantai memakai dua penghubung.
- `elevator`: semua titik adalah titik henti di lantai yang berbeda-beda.
- Bordes yang datar ditulis sebagai dua titik bertinggi sama: tempat masuk dan tempat keluar.
- Arah naik atau turun ditentukan dari tinggi lantai, bukan `order_index`.

**Penyimpanan:** migrasi `0014`, hanya menambah: tabel `map_set_connector` (`points` sebagai JSON) dan kolom
`map_set.stair_guidance` (`text` atau `arrows`, bawaan `text`). Lantai yang dipakai penghubung tidak bisa dihapus. `DELETE /content`
ikut menghapus penghubung.

**`nav_link`:** alat Tambah penghubung yang lama, API, dan kode kliennya dihapus, supaya tidak ada dua sumber. Tabelnya dibiarkan.
Isinya tidak dipindahkan: di instalasi yang dipakai sekarang tabel itu kosong (diperiksa 17 Desember).

## 5. API dan terbitan

- `GET /content` memuat `connectors`. `POST /ops` menerima `put` dan `delete` untuk `connector`.
- Publikasi memuat `connectors` dengan `z` titik henti yang sudah terisi. Publikasi lama dibaca sebagai daftar kosong.
- `GET /v2/nav` menambah `connectors` dan `stair_guidance`. Penambahan ini aditif, `contract_version` tetap 2.
- `PUT /api/map-sets/{id}/stair-guidance` (admin) mengubah sakelar. Nilainya **tidak** ikut publikasi: mematikannya berlaku pada
  pemuatan halaman berikutnya, dan memulihkan terbitan lama tidak menyalakannya kembali.

**Peringatan terbit** (semuanya bukan penghalang):

| Jenis | Keadaan |
| --- | --- |
| `connector_floor_empty` | Lantai titik henti belum punya peta |
| `connector_height_order` | Tinggi bordes di luar rentang dua lantainya |
| `connector_off_walkable` | Titik henti lebih dari 0,5 m dari area jalan |
| `connector_slope` | Kemiringan satu ruas di luar 15 sampai 45 derajat. Ruas datar tidak diperiksa |

Penghubung dengan dua jenis pertama tidak ikut terbit, karena bentuknya tidak bisa dipakai.

## 6. Editor

- Alat **Tangga atau lift** menggantikan Tambah penghubung. Langkahnya: klik area jalan di lantai aktif, pilih lantai kedua, klik
  area jalan di sana. Tangga baru langsung punya dua titik bordes di tengah, pada setengah tinggi.
- Selama alat dipakai atau satu penghubung dipilih, semua lantai yang disambungnya tampil bertumpuk pada tinggi sebenarnya. Setelah
  pilihan dilepas, tampilan kembali ke pengaturan "Tampilkan lantai lain" semula.
- Titik bordes digeser di tiga sumbu dan bisa ditambah atau dihapus. Titik henti hanya bergeser mendatar.
- Bentuknya digambar sebagai garis tebal dengan bola di tiap titik, dari lantai ke lantai.

```text
Penghubung: Tangga timur                 Jenis: Tangga
Lantai 9 -> Lantai 10                    Beda tinggi   4,12 m
  Ruas 1    naik 2,05 m   kemiringan 31 derajat
  Bordes    datar 1,60 m
  Ruas 2    naik 2,07 m   kemiringan 32 derajat
[ Tambah titik ]  [ Hapus penghubung ]
```

Beda tinggi ditampilkan supaya admin bisa membandingkannya dengan meteran. Bila berbeda, yang dibetulkan adalah pose peta lantainya.

- Hierarki mendapat kelompok Penghubung. Penghubung tampil di semua lantai yang disentuhnya.
- **Uji rute** menerima tujuan di lantai lain, memakai kode rute yang sama dengan `/nav/`, dan menampilkan panjang per bagian.
- Sakelar "Panah AR di tangga" ada di pengaturan MapSet, dengan dialog konfirmasi yang menyebut risiko keselamatannya.

## 7. Rute

Rute adalah daftar bagian: jalan di satu lantai, lalu penghubung, lalu jalan lagi.

- Graf kecil berisi posisi awal, tujuan, dan semua titik henti. Jarak antar titik di lantai yang sama dari `planRoute`. Biaya tangga
  adalah panjang 3D-nya. Biaya lift tetap 15 m per perjalanan, berapa pun lantainya.
- Dipilih biaya terkecil. Titik henti yang tidak terjangkau tidak dipakai.
- Pilihan penghubung dihitung saat posisi pertama diterima, saat lantai berganti, dan saat bagian sekarang buntu. Di antaranya hanya
  bagian jalan sekarang yang dihitung ulang, seperti kini tiap 1 m, supaya rute tidak berganti tangga saat pengguna bergerak.
- Titik rute menjadi 3D. Fungsi rute satu lantai dan hasilnya tidak berubah.
- Jarak di HUD adalah sisa seluruh rute. Bila tidak ada penghubung yang menyambung, perilakunya seperti sekarang: minta pindah lantai.

## 8. Yang dilihat pengunjung

**Mode teks (bawaan, dan selalu untuk lift)**

```text
1. Jalan        panah ke mulut tangga        "Ke Ruang X, 42 m. Lewat Tangga timur."
2. Sampai       panah berhenti               "Naik ke Lantai 10 tanpa melihat HP."
                                             [ Saya sudah di Lantai 10 ]  [ Saya masih di Lantai 9 ]
3. Tombol       rute lanjut dari ujung tangga, lalu dikoreksi foto
```

"Sampai" berarti 1,5 m atau kurang dari titik henti. Sejak saat itu foto tidak dikirim. Bila pengguna menjauh lebih dari 3 m mendatar
sementara tingginya masih dalam 0,7 m dari lantai asal, ia dianggap tidak jadi naik dan rute biasa berlanjut. "Saya masih di Lantai 9"
melokalisasi ulang di lantai asal, untuk keadaan pelacakan putus di depan tangga.

**Mode panah (hanya tangga)**

```text
1. Jalan        panah ke mulut tangga, ujungnya sudah tampak naik mengikuti tangga
2. Sampai       "Berhenti sebentar. Pegang pegangan dan lihat anak tangga, bukan HP."
                [ Lanjut dengan panah ]   [ Tanpa panah ]
3. Di tangga    panah miring mengikuti tangga, tanpa teks lain yang perlu dibaca
4. Tiba         lantai berganti sendiri, rute lanjut. Tombol lantai tetap ada sebagai cadangan
```

"Tanpa panah" memindahkan pengguna ke mode teks untuk penghubung itu.

## 9. Posisi selama di tangga

**Foto tidak dikirim** sejak "Lanjut dengan panah" sampai tiba. Pelacakan HP yang membawa posisi.

**Kemajuan** dihitung sebagai titik terdekat di garis penghubung dalam 3D, hanya dalam jarak 1 m ke belakang sampai 3 m ke depan dari
kemajuan terakhir. Dua ruas yang bersebelahan jadi tidak tertukar. Berbalik arah didukung.

**Titik cek bordes.** Bila pengguna berada di ruas datar paling sedikit 0,5 detik, tinggi yang diharapkan adalah tinggi bordes ditambah
tinggi HP pengguna (median tinggi HP dari fix yang diterima, atau 1,5 m). Selisihnya dikoreksi pada sumbu tegak saja, dihaluskan
seperti koreksi biasa. Bila selisihnya lebih dari 1,0 m, panah disembunyikan dan pengguna diarahkan ke tombol lantai.

**Tiba** bila kemajuan 1 m atau kurang dari titik henti terakhir dan tinggi meleset paling banyak 1,0 m. Lantai berganti otomatis.
Kembali ke titik awal memulihkan lantai asal dengan cara yang sama. Saat itu pengguna masih di anak tangga, jadi tinggi disetel ke
**tinggi garis penghubung di titik kemajuan**, bukan ke tinggi lantai. Pada enam jejak uji, menyetel ke lantai membuat tinggi
meleset 0,30 sampai 0,64 m, sedangkan menyetel ke garis paling banyak 0,21 m.

**Pelacakan putus di mode panah.** Pada dua dari tiga pemindaian tangga nyata, pelacakan putus dua kali di tangga, masing-masing 10 sampai
36 detik, dan posisi kembali dengan pergeseran 0,12 sampai 0,37 m. Aturan awal (putus berarti panah hilang) hanya bertahan pada satu dari
tiga jejak. Karena itu panah disembunyikan selama putus, lalu tampil lagi bila posisi kembali 1 m atau kurang dari posisi terakhir.

Setelah pernah putus, lantai tidak pernah berganti sendiri. Bila HP mengira pengguna diam sementara ia terus berjalan, simulasi pada jejak
yang sama menyatakan tiba dengan posisi meleset sampai 4 m, atau mengira pengguna kembali ke lantai asal. Pengguna menekan tombol lantai, lalu
posisinya dicari ulang dengan foto. Risiko yang tersisa: sesudah putus, panah bisa tampil bergeser sepanjang tangga.

**Penempatan saat tiba lewat tombol.** Tiba otomatis selalu memakai cara pada paragraf sebelumnya.

| Keadaan | Penempatan |
| --- | --- |
| Pelacakan tidak pernah putus, posisi 2 m atau kurang dari titik henti | Posisi mendatar dan arah dipertahankan, tinggi disetel ke lantai |
| Pelacakan tidak pernah putus, lebih jauh dari itu | Posisi dipindah ke titik henti, arah dipertahankan |
| Pelacakan pernah putus, atau lewat lift | Posisi dihapus, lokalisasi dari awal seperti sekarang |

Pada dua baris pertama rute langsung tampil. Penempatan itu menjadi acuan awal penjaga koreksi, lalu foto dibatasi ke lantai tujuan tanpa
pembanding lantai. Penjaga yang ada menerima koreksi sampai 3 m dan 15 derajat, dan menuntut bukti kedua di atas itu. Keduanya di atas
drift terukur, jadi ambangnya tidak diubah.

**Gangguan**

| Kejadian | Akibat |
| --- | --- |
| Pelacakan putus di tangga, mode panah | Panah tersembunyi, tampil lagi bila posisi kembali dalam 1 m. Di ujung tangga pengguna menekan tombol lantai |
| Posisi kembali lebih dari 1 m, atau ruang referensi di-reset | Panah hilang. "Posisi hilang. Lanjutkan sampai Lantai 10, lalu tekan tombol." |
| Lebih dari 2,5 m dari garis selama 2 detik | Sama, dengan tombol untuk lantai asal dan lantai tujuan |
| Pengguna menekan lantai yang bukan tujuan penghubung | Lokalisasi dari awal di lantai itu, rute dihitung ulang |
| Halaman dimuat ulang di tangga | Pengguna memilih lantai seperti biasa |

Putusnya pelacakan sekarang tidak dicatat selama menunggu pindah lantai. Catatan itu wajib ada, karena tabel penempatan bergantung padanya.

**Tampilan panah:** mengikuti kemiringan ruas dan diangkat 0,15 m di ruas miring supaya tidak tenggelam di anak tangga. Di tangga, mesh
penghalang lantai dimatikan. Pada tinggi yang meleset, panah tetap bisa tampak bergeser dari anak tangga.

**Log** mencatat tiap perpindahan: penghubung, mode, cara tiba (tombol atau otomatis), koreksi tinggi di bordes, lama, dan
pergeseran pada fix pertama setelah tiba. Tanpa foto tambahan.

## 10. Tahap kerja

Tiga tiket, masing-masing bisa dirilis sendiri:

1. **Penghubung di server dan editor.** Bagian 4 sampai 6, kecuali uji rute lintas lantai. Pengunjung belum melihat perubahan.
2. **Rute antar lantai, mode teks.** Bagian 7, mode teks di bagian 8, dan tabel penempatan di bagian 9.
3. **Panah di tangga.** Sisanya, termasuk sakelar di pengaturan MapSet, supaya admin tidak melihat sakelar yang belum berfungsi.
   Kolom dan API-nya sudah ada sejak tahap 1. Sakelar tetap mati sampai uji lapangan lulus.

## 11. Selesai berarti

1. Pengunjung MapSet tanpa penghubung melihat perilaku yang sama seperti setelah desain 1.
2. Undo, terbit, pulihkan, dan `DELETE /content` mencakup penghubung. Sakelar tidak ikut pulih.
3. Tes rute: dua lantai, tiga lantai lewat dua tangga, lift tiga lantai, titik henti tak terjangkau, dan tanpa penghubung.
4. **Pemutaran ulang jejak nyata** (data privat, tidak masuk repo): tiga jejak turun diputar maju dan mundur, termasuk putusnya
   pelacakan. Keenamnya harus sampai di ujung yang benar tanpa pernah pindah ruas yang salah. Jejak tanpa putus tiba sendiri, dengan tinggi
   meleset paling banyak 0,3 m terhadap posisi dari peta lantai tujuan. Jejak yang pernah putus meminta tombol. Bentuk penghubung diambil dari satu jejak, jadi hasil jejak itu dilaporkan terpisah.
   Jejak mundur bukan bukti naik tangga yang sebenarnya.
5. **Uji lapangan mode teks:** 5 naik dan 5 turun. Rute tampil paling lama 2 detik setelah tombol, 10 dari 10.
6. **Uji lapangan mode panah:** 5 naik dan 5 turun, dengan pendamping. Lantai tiba benar 10 dari 10, otomatis atau
   lewat tombol bila pelacakan pernah putus. Pergeseran pada fix pertama
   setelah tiba 1 m atau kurang pada paling sedikit 8 dari 10. Bila gagal, sakelar tetap mati dan mode teks yang dipakai.

Angka 1 m, 8 dari 10, dan 2 detik ditetapkan sekarang, sebelum uji, supaya tidak disesuaikan dengan hasil.

## 12. Persiapan lapangan

- Tinggi antar lantai dan bentuk tangga diambil dari pemindaian tangga (`2026-12-17-isi-tangga-dari-pemindaian-design.md`), tanpa meteran.
- Area depan tangga harus masuk peta di kedua lantai. Pada pasangan lantai pertama, peta lantai bawah sudah mencakupnya. Peta lantai
  atas berhenti sekitar 2 m sebelum mulut tangga: cukup untuk uji pertama, sebaiknya dipindai ulang sebelum dipakai pengunjung.

## 13. Diserahkan ke pelaksana

Susunan kode, cara menggambar, dan nilai penghalusan. Angka di bagian 9 adalah nilai awal dan boleh disetel dengan pemutaran ulang,
asalkan perubahannya dilaporkan. Kriteria di bagian 11 tidak boleh diubah.

## 14. Yang belum diketahui

- Seberapa sering pelacakan WebXR putus di tangga pada kecepatan jalan biasa. Angka di bagian 9 berasal dari aplikasi Capture saat memindai
  pelan. Log uji mode teks mencatat lama putus dan pergeserannya (`tracking_pulih`), dan dibaca sebelum tahap 3 dikerjakan.
- Drift WebXR saat menaiki tangga, dan pengaruh cahaya jendela besar di ruang tangga.
- Apakah pengguna benar-benar berhenti 0,5 detik di bordes. Bila tidak, koreksi tinggi hanya terjadi saat tiba.
- Apakah panah terbaca di tangga saat HP dipegang rendah.
