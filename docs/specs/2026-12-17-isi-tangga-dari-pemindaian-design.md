# Pose lantai dan bentuk tangga dari pemindaian

Tanggal: 17 Desember 2026. Status: disetujui pemilik repo. Dasar: `main` `f4a194f`.
Rencana: `docs/plans/2026-12-17-isi-tangga-dari-pemindaian.md`. Ditambah saat rencana ditulis: pelacakan yang terputus (bagian 5 dan 6).
Melengkapi `docs/specs/2026-12-17-penghubung-lantai-design.md`. Ini pendekatan B di bagian 3 spec itu, sebagai pengisi awal pendekatan A.

## 1. Maksud

Menyambung dua lantai sekarang butuh tinggi lantai, posisi, dan arah peta yang diisi dengan angka, lalu titik tangga digeser satu per satu.
Mengukurnya dengan meteran terlalu repot di lapangan.

Pemilik repo ingin cukup **berjalan sekali di tangga dengan aplikasi Capture**, lalu sistem mengusulkan pose lantai dan bentuk tangganya. Admin
tinggal melihat dan menyetujui.

Tangga tetap tidak dipetakan. Yang dipakai hanya jejak HP di antara dua peta lantai yang sudah ada.

## 2. Bukti awal

Dicoba dengan kode percobaan pada tiga pemindaian turun di satu tangga nyata, tanpa menunjuk nomor foto.

| Yang dicoba | Hasil |
| --- | --- |
| Memisahkan foto lantai atas dan bawah dari tinggi HP | Benar di ketiganya, beda tinggi 3,98 sampai 4,31 m |
| Foto yang sepakat dengan peta, atas dan bawah | 36 dan 19, 16 dan 4, 15 dan 11. Pemindaian kedua **tidak lolos** ambang yang sudah ada |
| Pose lantai bawah, dua pemindaian meramal yang ketiga | Meleset paling banyak 0,43 m mendatar, 0,25 m tinggi, 6 derajat, termasuk pemindaian yang tidak lolos |
| Bordes ditemukan otomatis | Satu bordes di ketiganya, kemiringan ruas 27 sampai 38 derajat |
| Bentuk dari satu pemindaian, dipakai mengikuti dua pemindaian lain, turun dan dibalik | 12 dari 12 tiba di lantai yang benar, 10 dari 12 tingginya meleset 0,3 m atau kurang |

Dua yang lebih dari 0,3 m (0,37 dan 0,39 m) berasal dari satu jejak yang sama. Sebelum garis ruas ditarik sampai ke tinggi lantai (bagian 5
langkah 5), hasilnya hanya 10 dari 12 tiba dan 7 dari 12 dalam batas. Langkah itu wajib.

Pemindaian yang tidak lolos itu hasilnya ternyata dekat dengan dua lainnya, tetapi empat foto terlalu sedikit untuk dipercaya sebelum ada
pembandingnya. Ambang tidak dilonggarkan: admin diminta memindai ulang dengan lebih banyak foto di depan tangga.

**Batasnya:** satu tangga, satu HP, semuanya arah turun. Jejak naik hanya jejak turun yang dibalik. Kesalahan skala yang sama di semua
pemindaian tidak terlihat.

## 3. Tujuan dan batas

**Tujuan**
1. Admin mendapat usulan pose lantai dan bentuk tangga tanpa mengukur apa pun.
2. Tidak ada yang berlaku sebelum admin menyetujuinya.
3. Pemindaian yang sudah tersimpan bisa dipakai, termasuk yang gagal jadi peta.

**Bukan tujuan:** mengubah aplikasi Capture, memetakan tangga, melokalisasi foto di tangga, lift, eskalator, menerapkan usulan otomatis, dan
pemindaian yang melewati lebih dari dua lantai.

**Gagal bila:** usulan yang salah tampak meyakinkan, atau admin tetap harus mengukur.

## 4. Pendekatan

| Pendekatan | Untung | Rugi |
| --- | --- | --- |
| **A. Hitung dari pekerjaan peta yang sudah ada, hasilnya usulan di editor** (dipilih) | Tanpa perubahan Capture dan unggahan. Pemindaian lama langsung terpakai | Server tetap mencoba membangun peta dari pemindaian tangga, dan biasanya gagal. Beberapa menit GPU terbuang |
| B. Jenis unggahan baru "Pindai tangga" | Tidak ada pembangunan peta yang sia-sia, petunjuk khusus di HP | Mengubah Capture, API unggahan, dan pekerja sebelum manfaatnya terbukti di lapangan |
| C. Admin mengisi angka hasil hitungan terpisah | Tanpa kode | Harus dihitung ulang dengan tangan untuk tiap tangga |

A dipilih karena data yang dibutuhkan sudah tersimpan: jejak HP di `capture/frames.jsonl`, dan fitur foto di folder pekerjaan, juga ketika
pekerjaannya berstatus gagal. B menjadi lanjutan yang wajar bila A terpakai rutin.

## 5. Cara menghitung

**Masukan:** dua lantai dan satu sampai lima pemindaian. Paling sedikit satu lantai harus punya peta dengan pose yang berlaku. Lantai itu
disebut lantai acuan.

1. **Pisahkan menurut tinggi.** Cari tingkat teratas dan terbawah dari tinggi HP. Foto dalam 0,25 m dari tiap tingkat menjadi milik lantai itu.
   Beda keduanya harus 2 sampai 6 m. Admin yang menentukan lantai mana yang atas dan bawah, tanpa bawaan: urutan lantai di editor hanya
   urutan tampilan dan bisa dari atas ke bawah.
2. **Cocokkan per lantai.** Foto lantai atas hanya dicocokkan ke peta lantai atas, dan sebaliknya. Memakai `register_pairs` beserta ambangnya
   yang sudah ada, tanpa perubahan. Ini yang mencegah dua lantai mirip tertukar.
3. **Hitung pose.** Pose peta lantai lain = pose acuan, lewat jejak HP. Bila ada beberapa pemindaian, digabung dengan bobot jumlah foto sepakat
   yang terkecil di antara kedua lantainya. Posisi dirata-ratakan di kaki tangga, bukan di titik nol peta, supaya selisih arah tidak membesar.
4. **Cari bentuk tangga.** Ambil penyeberangan pertama yang lengkap dari satu tingkat ke tingkat lain. Bagian yang rentang tingginya 0,3 m atau
   kurang sepanjang 1,2 m atau lebih adalah bordes. Dua bagian datar berurutan yang tingginya sama dalam 0,15 m digabung.
5. **Luruskan ujung ruas.** Tiap ruas miring dicocokkan ke garis lurus memakai bagian tengahnya, lalu ditarik sampai ke tinggi lantai atau
   bordes di kedua ujungnya. Titik henti dan titik bordes diambil dari garis ini.
6. **Tinggi di atas lantai.** Tinggi HP = tingkat lantai acuan dikurangi tinggi lantai peta acuan, atau 1,5 m bila belum diketahui. Nilai ini
   mengubah tinggi HP menjadi tinggi lantai dan bordes.

Bentuk tangga diambil dari satu pemindaian dengan foto sepakat terbanyak, tidak dirata-ratakan. Mulut tangga di lantai yang posenya diusulkan
diletakkan lewat peta lantai itu, supaya tetap menempel pada petanya setelah beberapa pemindaian digabung.

**Pelacakan yang terputus tidak menggagalkan pemindaian.** Pada dua dari tiga pemindaian percobaan, pelacakan terputus tepat di tangga, sampai
36 detik, dan HP kembali ke kerangka yang sama dengan pergeseran 0,1 sampai 0,4 m. Hasilnya tetap sejalan dengan pemindaian yang tidak
terputus. Karena itu hanya diberi peringatan, kecuali posisinya berpindah lebih dari 2 m selama terputus.

**Bila kedua lantai sudah punya pose,** pose tidak diusulkan. Hasilnya melaporkan selisihnya, misalnya "Pose Lantai 9 sekarang berbeda
0,31 m dan 2 derajat dari pemindaian", dan tetap mengusulkan bentuk tangga.

**Bila lantai lain punya beberapa peta,** pose diusulkan untuk satu peta dengan foto sepakat terbanyak. Peta lain di lantai itu lalu memakai
registrasi selantai yang sudah ada.

## 6. Kapan hasilnya tidak ditawarkan

| Keadaan | Akibat |
| --- | --- |
| Beda tinggi di luar 2 sampai 6 m | `no_level_change`. "Pemindaian ini tidak melewati satu lantai penuh." |
| Foto di satu lantai tidak lolos `register_pairs` | `floor_not_recognized` beserta nama lantai dan jumlah foto yang sepakat |
| Posisi berpindah lebih dari 2 m selama pelacakan terputus di antara dua lantai | `tracking_lost` |
| Pelacakan terputus di antara dua lantai, tetapi perpindahannya 2 m atau kurang | Boleh dipakai, dengan peringatan `tracking_gap` |
| Tidak ada lantai acuan | `no_reference_floor` |
| Dua pemindaian atau lebih berselisih lebih dari 1,0 m mendatar, 0,5 m tinggi, atau 15 derajat | `scans_disagree`. Hasil tiap pemindaian ditampilkan, pose tidak bisa dipakai |
| Bordes tidak ditemukan | Bukan kegagalan. Tangga diusulkan tanpa bordes, dengan peringatan |
| Hanya satu pemindaian | Boleh dipakai, dengan catatan "Belum dibandingkan dengan pemindaian lain" |

Satu pemindaian yang gagal tidak menggagalkan pemindaian lain dalam perhitungan yang sama.

Rekaman yang diunggah ulang menjadi pekerjaan baru dengan isi yang sama. Itu bukan bukti kedua, jadi hanya pekerjaan terbarunya yang ditawarkan dan
keduanya tidak bisa dihitung bersama.

## 7. Server

- **Tabel baru** `stair_survey`, migrasi `0015`, hanya menambah: `map_set_id`, dua `floor_id`, daftar `job_id`, `status`, `progress`, `error`,
  `summary`, `result_pose_id`, pembuat, dan waktu. Satu perhitungan aktif per MapSet.
- **Pekerja:** giliran baru di samping registrasi, memakai `gpu_lock` yang sama. Tidak berjalan bersamaan dengan pembangunan peta.
- **API** (baca untuk semua pengguna dashboard, tulis khusus admin):

| Rute | Isi |
| --- | --- |
| `GET /api/map-sets/{id}/stair-scans` | Pekerjaan `done` atau `failed` di area gedung ini yang masih punya jejak dan fitur, beserta tanggal dan rentang tingginya. Hanya yang rentangnya 2 m atau lebih |
| `POST /api/map-sets/{id}/stair-surveys` | Memulai perhitungan |
| `GET /api/map-sets/{id}/stair-surveys/latest` | Status dan hasil terakhir |

- **Usulan pose** disimpan sebagai `MapSetPose` berstatus `proposed` dengan `source: "stairs"`, lalu diterapkan lewat tombol dan endpoint yang
  sudah ada. Penolakan usulan lintas lantai dari desain pengaman salah lantai **dikecualikan untuk sumber ini**: bedanya, tinggi di sini berasal
  dari jejak berjalan, bukan dari dua lantai yang tampak mirip. Pose hasil registrasi tetap ditolak seperti sekarang.
- **Usulan tangga** hanya ada di `summary`. Ia menjadi penghubung lewat draf editor, jadi bisa di-undo dan baru berlaku setelah Terbitkan.

## 8. Editor

Tombol **Isi dari pemindaian** di alat Tangga atau lift.

```text
Isi dari pemindaian
Lantai atas   [ Lantai 10 v ]      Lantai bawah  [ Lantai 9 v ]
[x] 9 Des, tangga-9-10      beda tinggi 4,3 m
[x] 8 Des, tangga-9-10      beda tinggi 4,1 m
[ Hitung ]

Hasil                                                 2 pemindaian sepakat
  Lantai 10    26 foto cocok        Lantai 9    31 foto cocok
  Lantai 9 ada 4,06 m di bawah Lantai 10
  Selisih antar pemindaian  0,41 m mendatar, 0,12 m tinggi, 3 derajat
[ Pakai pose Lantai 9 ]   [ Pakai bentuk tangga ]
```

- Jejak HP digambar sebagai garis tipis, peta lantai yang diusulkan sebagai bayangan di pose barunya, dan tangga usulan dengan warna berbeda
  dari penghubung yang sudah tersimpan.
- "Pakai bentuk tangga" mati sampai kedua lantai punya pose.
- Bila sudah ada penghubung antara kedua lantai dengan mulut dalam 3 m, tombolnya menjadi "Ganti bentuk {nama}". Nama dan id-nya tetap.
- Setelah dipakai, tangga disunting seperti biasa.

## 9. Cara merekam

1. Mulai sekitar 5 m sebelum mulut tangga. Arahkan HP ke sekeliling lorong, bukan ke lantai, supaya lantai itu dikenali.
2. Jalan biasa melewati tangga sampai lantai berikutnya, sekali jalan. Pegang pegangan, dan berhenti dulu kalau perlu melihat layar.
3. Akhiri sekitar 5 m setelah tangga, lagi-lagi sambil mengarahkan HP ke sekeliling.
4. Unggah seperti biasa ke area tersendiri, misalnya `tangga-9-10`. **Status "gagal" pada pekerjaan ini wajar** dan tidak memengaruhi hasil.
5. Dua kali jalan lebih baik daripada satu, karena hasilnya bisa dibandingkan.

Kedua lantai harus sudah punya peta yang mencakup area di depan tangga.

## 10. Selesai berarti

1. Pemeriksaan pada tiga pemindaian nyata (data privat, di luar repo): dua pemindaian diterima dan saling meleset paling banyak 0,5 m,
   0,3 m, dan 10 derajat; satu ditolak dengan `floor_not_recognized`. Perhitungan bentuknya sendiri, diuji pada ketiga jejak, memberi 12 dari 12
   tiba dan paling sedikit 10 dari 12 dalam 0,3 m.
2. Tes dengan jejak buatan: tangga satu, dua, dan tanpa bordes; arah naik dan turun; naik lalu turun lagi dalam satu pemindaian; tiap baris
   di tabel bagian 6.
3. Pose dari pemindaian bisa diterapkan lintas lantai, sedangkan pose dari registrasi tetap ditolak.
4. MapSet yang tidak memakai fitur ini tidak berubah.
5. Uji lapangan: satu tangga yang belum pernah dihitung dipindai dua kali, lalu tersambung tanpa mengisi satu angka pun.

Angka di butir 1 ditetapkan dari percobaan yang sudah ada, jadi itu penjaga supaya tidak memburuk, bukan bukti baru. Bukti barunya butir 5.

## 11. Urutan kerja

Satu rencana, dua tiket. Tiket perhitungan dan API hanya menyentuh server, jadi bisa berjalan bersamaan dengan tiket rute antar lantai. Tiket
editor menunggu keduanya, karena mengubah `MapSetEditor.tsx`. Tidak menghalangi mode teks: tangga pertama bisa dipasang manual sekarang.

## 12. Keputusan yang saya ambil, boleh dikoreksi

- Usulan selalu butuh persetujuan admin, tidak pernah diterapkan sendiri.
- Aplikasi Capture tidak diubah dulu, walau GPU terbuang beberapa menit untuk tiap pemindaian tangga.
- Batas selisih 1,0 m, 0,5 m, dan 15 derajat dipilih sekitar dua kali selisih terbesar yang terukur.
- Ambang registrasi yang ada dipakai apa adanya, walau satu dari tiga pemindaian percobaan jadi ditolak.
- Lift tetap dipasang manual, karena pelacakan HP di dalam lift tidak bisa dipakai.

## 13. Yang belum diketahui

- Hasil pada pemindaian naik yang sungguhan, tangga dengan dua bordes atau lebih, dan tangga melingkar.
- Berapa lama merekam di depan tangga supaya fotonya cukup. Petunjuk 5 m di bagian 9 adalah perkiraan. Pemindaian yang ditolak punya 33
  foto di lantai bawah, tetapi hanya 11 yang dikenali dan 4 yang sepakat.
- Apakah skala jejak HP konsisten di HP lain.
