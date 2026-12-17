# Pengaman salah lantai (desain 1 dari 2)

Tanggal: 17 Desember 2026. Status: disetujui pemilik repo, terpasang lewat PR #159. Dasar: `main` `3d3192a`.
Melengkapi `docs/specs/2026-12-15-mapset-konten-gedung-design.md`. Harus selesai sebelum lantai kedua dilayani, dan sebelum
`docs/specs/2026-12-17-penghubung-lantai-design.md` (desain 2).

## 1. Maksud

Satu MapSet memuat seluruh gedung, satu peta atau lebih per lantai. Lantai di gedung yang sama sering mirip, jadi satu foto bisa
cocok kuat ke lantai yang salah. Pengunjung yang sudah memilih lantainya tidak boleh ditempatkan di lantai lain, dan admin tidak
boleh tanpa sengaja menumpuk dua lantai di ketinggian yang sama.

**Pengukuran** (60 foto nyata dari dua lantai yang mirip, masing-masing dicocokkan ke peta kedua lantai, ambang 50 inlier):

| Aturan | Dijawab di lantai benar | Ditolak `ambiguous_member` | Dijawab di lantai salah | Tanpa jawaban |
| --- | --- | --- | --- | --- |
| Sekarang, bila kedua lantai dilayani | 24 | 23 | 5 | 8 |
| Dibatasi ke lantai yang dipilih | 47 | 0 | 0 | 13 |

Pada 16 foto, lantai yang salah punya inlier lebih banyak daripada yang benar. Jadi jumlah inlier saja tidak bisa menentukan lantai.
Angka ini simulasi aturan pilih di atas hasil pencocokan tersimpan, bukan uji di ponsel, dan bukan akurasi dalam meter.

**Kasus kedua:** registrasi otomatis pernah mengusulkan pose peta lantai baru dengan beda tinggi sekitar 0 m terhadap lantai lain,
lolos semua ambang (35 foto sepakat, median residu 0,08 m). Penyebabnya sama, dua lantai mirip.

## 2. Tujuan dan batas

**Tujuan**
1. Jawaban lokalisasi hanya datang dari peta di lantai yang dipilih pengunjung.
2. Pengunjung yang salah memilih lantai diberi tahu.
3. Registrasi otomatis tidak menyambungkan peta ke lantai lain.
4. MapSet satu lantai berperilaku persis seperti sekarang.

**Bukan tujuan:** menebak lantai otomatis, barometer, rute antar lantai (desain 2), mengubah ambang inlier, dan mengubah endpoint v1.

**Gagal bila:** pengunjung lantai yang sudah berjalan sekarang jadi lebih sulit terlokalisasi setelah lantai kedua ditambahkan.

## 3. Pendekatan

| Pendekatan | Untung | Rugi |
| --- | --- | --- |
| **A. Klien mengirim daftar peta lantainya, server membatasi jawaban** (dipilih) | Menghapus salah lantai di sumbernya, beban GPU turun setelah posisi terkunci, server tanpa kueri basis data tambahan | Salah pilih lantai harus ditangani tersendiri |
| B. Klien membuang jawaban dari lantai lain | Hampir sudah ada (`gateFix`) | 23 dari 60 foto tetap ditolak server sebelum sampai ke klien |
| C. Server menebak lantai dari inlier | Pengunjung tidak perlu memilih | Salah pada 16 dari 60 foto |

A dipilih karena hanya A yang memulihkan foto yang sekarang ditolak.

## 4. Lokalisasi

Dua bidang form baru di `POST /v2/localize` dan `POST /v2/localize-multi`, keduanya opsional:

| Bidang | Arti |
| --- | --- |
| `area_ids` (boleh berulang, paling banyak 8) | Peta yang boleh menjawab |
| `compare_floors` (bool, bawaan `false`) | Peta lain ikut dihitung sebagai pembanding, tetapi tidak boleh menjawab |

**Aturan server**
- Tanpa `area_ids`: perilaku dan isi respons sama persis dengan sekarang.
- Dengan `area_ids`: kandidat adalah peta yang disebut, diurutkan skor retrieval, paling banyak 4. `choose` hanya melihat kandidat
  ini, jadi `ambiguous_member` tetap berlaku untuk dua peta selantai.
- `compare_floors`: sisa tempat sampai 4 kandidat diisi peta lain berskor tertinggi.
- Bila pembanding berstatus ok dan inliernya paling sedikit 2 kali kandidat terbaik, jawabannya gagal dengan
  `reason: "other_floor"` dan bidang baru `other_area_id`. Nilai `reason` ini hanya muncul bila `area_ids` dikirim.
- Id yang tidak dilayani diabaikan. Bila tidak ada yang tersisa: 409 `floor is not served`.
- `contract_version` tetap 2. `map_set_log` mencatat `area_ids` dan `compare_floors`.

**Aturan klien `/nav/`**
- `area_ids` dikirim hanya bila ada lebih dari satu lantai yang bisa dipakai, diisi `areaIds` lantai aktif.
- `compare_floors` menyala sejak lantai dipilih lewat tombol sampai dua fix diterima, dan menyala lagi setelah tiga hasil
  inlier rendah berturut-turut (`LOW_LIGHT_STREAK`).
- Bila `other_floor` muncul pada 2 dari 3 hasil terakhir dan menunjuk lantai yang sama, HUD bertanya:

```text
Kamera tampaknya di Lantai 9. Benar?
[ Ya, saya di Lantai 9 ]   [ Tidak, saya di Lantai 10 ]
```

- "Tidak" mematikan pembanding sampai lantai diganti atau sesi berakhir.
- Pesan kegagalan tidak menyalahkan cahaya bila alasannya `other_floor`.
- `gateFix` tetap ada sebagai pemeriksaan kedua.

**Dasar angka 2 kali dan 2 dari 3:** pada data di atas, lantai salah unggul 2 kali pada 5 dari 60 foto, dan lantai benar unggul
2 kali pada 24 dari 60. Jadi satu foto belum cukup untuk menuduh pengunjung salah pilih. Batasnya: bila pengunjung salah
memilih, 24 dari 60 foto memicu pertanyaan dan 28 tetap dijawab di lantai yang salah dipilih itu. Nilai ini konstanta bernama dan boleh
disetel setelah uji lapangan.

**Dasar berhenti setelah dua fix:** simulasi 43 titik mulai (saling tumpang tindih, dari tiga pemindaian) pada urutan foto yang sama,
paling banyak 8 foto tiap titik. Bila pembanding mati setelah satu fix, salah pilih lantai memicu pertanyaan di 10 dari 43 titik.
Setelah dua fix: 21 dari 43. Pertanyaan keliru saat lantainya benar: 1 lalu 2 dari 43. Penjaga lompatan dan jalur multi tidak ikut disimulasikan.

## 5. Daftar lantai di `/nav/`

Lantai tanpa peta yang dilayani (`area_ids` kosong) tidak ditampilkan. Bila tinggal satu lantai yang bisa dipakai, halaman langsung
memakainya seperti sekarang. Tanpa ini, menerbitkan MapSet yang lantainya sudah dibuat tetapi belum diisi akan memaksa
pengunjung memilih dan menampilkan lantai kosong. Server tetap mengirim semua lantai.

## 6. Registrasi dan tinggi lantai

- `POST /api/map-sets/{id}/entries` menerima `floor_id` opsional. Form tambah anggota di MapSet terkelola menampilkan pilihan lantai
  dengan opsi "Tentukan nanti". Lantai yang dipilih langsung dipasang pada anggota baru, tanpa memindahkan isi lama area itu.
- Registrasi anggota yang sudah punya lantai hanya mencoba peta di lantai yang sama. Bila tidak ada peta lain di lantai itu,
  registrasi tidak dijalankan dan editor menampilkan: "Peta pertama di lantai ini. Isi posisi dan tingginya di bagian Pose."
  Galat baru untuk permintaan registrasi ulang pada keadaan ini: `no_same_floor_target`.
  Peta seperti ini boleh menyimpan ulang pose yang sama setelah kalibrasi atau acuannya berubah. Mengganti versinya dilakukan dengan
  mengeluarkan peta, menerbitkan versi baru, lalu menambahkannya lagi. Isi lantai tidak ikut hilang karena milik MapSet.
- Anggota tanpa lantai, dan MapSet yang belum terkelola, memakai perilaku sekarang.
- `POST /api/map-set-poses/{id}/apply` menolak (409 `proposal is from another floor`) bila anggota dan acuan usulannya berada di dua
  lantai berbeda. Editor menyembunyikan tombol "Terapkan usulan" dan menampilkan alasannya. Ini juga menutup usulan lama yang
  sudah tersimpan.
- Peringatan terbit baru `floor_height_conflict` bila dua lantai yang berisi peta berbeda tinggi kurang dari 2,0 m. Peringatan,
  bukan penghalang, karena lokalisasi sudah dibatasi per lantai.

## 7. Selesai berarti

1. Permintaan tanpa `area_ids` memberi respons yang sama seperti `main` pada tes yang ada, tanpa mengubah tes itu.
2. Tes server: peta di luar `area_ids` tidak pernah menjawab; dua peta selantai tetap bisa `ambiguous_member`; `other_floor` muncul
   tepat pada rasio 2; 409 bila tidak ada peta yang dilayani; jalur tunggal dan multi sama-sama tercakup.
3. Tes klien: satu lantai tidak mengirim bidang baru; lantai kosong tidak tampil; aturan 2 dari 3; pembanding mati setelah dua fix; tombol "Tidak" mematikan pembanding.
4. Tes registrasi: acuan lantai lain tidak dicoba; usulan lintas lantai tidak bisa diterapkan; MapSet tak terkelola tidak berubah.
5. Pemeriksaan ulang 60 foto pada salinan data nyata: 0 jawaban dari lantai salah, dan paling sedikit 47 foto terjawab.
6. Uji ponsel setelah deploy: 5 kali mulai di tiap lantai, tidak ada pin di lantai yang salah. Satu kali sengaja salah memilih
   lantai, dan catat apakah pertanyaan lantai muncul.

## 8. Urutan rilis dan jalan pulih

1. Deploy server dan klien. Pengunjung satu lantai tidak melihat perubahan.
2. Baru setelah itu admin memasang pose peta lantai kedua dan menerbitkannya.
3. Bila bermasalah: keluarkan anggota lantai kedua dari MapSet. Lantai pertama kembali seperti semula.

Klien baru dengan server lama tetap berjalan karena bidang form yang tidak dikenal diabaikan. Tidak ada migrasi basis data.

## 9. Diserahkan ke pelaksana

Susunan kode, nama fungsi, dan teks bahasa Inggris. Yang tidak boleh berubah: nama bidang dan nilai `reason` di bagian 4, serta
perilaku tanpa `area_ids`.

## 10. Yang belum diketahui

- Lama jawaban dengan pembanding menyala untuk 3 lantai atau lebih. Catat `t_s` saat uji.
- Apakah tiga foto sekaligus (jalur multi) menurunkan jumlah lantai salah. Pengukuran di atas satu per satu.
- Data berasal dari satu pasang lantai dan satu ponsel.
