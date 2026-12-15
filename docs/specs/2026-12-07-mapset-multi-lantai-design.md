# MapSet: beberapa peta lantai dalam satu kerangka gedung (desain)

Tanggal: 7 Desember 2026. Status: Rencana 1 dan 2 selesai dan sudah di `main`.
**Revisi 15 Des 2026** (pendekatan disetujui Bagus): bagian 10 (cara memilih anggota), bagian 11 (rute memakai grid
gabungan per lantai, bukan portal), bagian 12, dan bagian 15. Dasar revisi: arahan pembimbing 9 Des (tangga
dikecualikan demi keselamatan, pindah lantai lewat tombol) dan pengukuran di bagian 19.
**Revisi 15 Des 2026 malam:** kepemilikan POI, objek, dan area jalan (bagian 9.1, 9.2, dan sebagian 11) digantikan oleh
`docs/specs/2026-12-15-mapset-konten-gedung-design.md`.
Dasar: `main` `cc9a3f8`. Rujukan riset: `docs/multi-map-localization-research.md` (prinsip 1 sampai 11 dan
bagian 5), ditambah riset REA atas SDK MultiSet 7 Des (bagian 13).

## 1. Maksud dan alasan

Bagus akan memindai lantai 9 dan lantai 10 dalam dua sesi terpisah yang tumpang tindih di tangga. Sekarang tiap
area punya kerangka sendiri, server hanya melayani satu area (`EUTOPOS_AREA`), dan tidak ada cara menyatakan "dua
peta ini satu gedung". Hasilnya, pengguna tidak bisa dinavigasi dari lantai 9 ke ruangan di lantai 10.

Arahan Bagus 6 Des: semua dikerjakan di satu editor. Peta masuk ke hierarchy sebagai item. Peta pertama dikunci
sebagai induk dan tidak bisa digeser. Peta lain disesuaikan terhadapnya. Sistem harus mengenali sendiri bahwa dua
sesi tumpang tindih, seperti MultiSet. Pendekatan A (MapSet ala MultiSet) dipilih 7 Des.

## 2. Tujuan, bukan tujuan, anti-tujuan

**Tujuan**

1. MapSet: kumpulan area dalam satu gedung yang berbagi satu kerangka koordinat. Area pertama adalah induk.
2. Registrasi otomatis: saat area baru masuk MapSet, server mencari tumpang tindihnya dengan anggota lain dan
   mengusulkan pose relatif beserta laporan mutunya.
3. Editor MapSet di dashboard. Mesh semua anggota tampil bersama, induk terkunci, anggota lain bisa digeser dan
   diputar dengan gizmo. Ada penanda "belum disimpan", Simpan, Reset, dan riwayat yang bisa dikembalikan.
4. Lokalisasi multi-peta: satu layanan untuk semua anggota. Jawabannya pose di kerangka MapSet plus area yang
   cocok.
5. Navigasi di seluruh anggota. Area jalan anggota selantai digabung menjadi satu grid. Pindah lantai dilakukan
   pengguna lewat tombol, rute tidak melewati tangga (revisi 15 Des).
6. Klien web `/nav/` memakai layanan MapSet: mengirim petunjuk area terakhir, merutekan di grid gabungan lantai aktif,
   dan menampilkan label lantai beserta tombol pindah lantai.

**Bukan tujuan (putaran ini)**

- Perubahan aplikasi capture (keputusan Bagus 7 Des). Data yang dibutuhkan sudah ada di unggahan.
- Aplikasi navigasi Unity. Kontraknya disiapkan (v2), implementasinya menyusul. APK lama tetap jalan (bagian 10).
- Mengganti induk MapSet setelah dibuat.
- Satu area menjadi anggota lebih dari satu MapSet.
- Melebur peta menjadi satu rekonstruksi (pendekatan B).
- Petunjuk lantai dari barometer atau WiFi (riset tahap 2 dan 3).

**Anti-tujuan (gagal walaupun secara teknis jalan)**

- Konten (ruangan, objek navigasi, area jalan) terlepas dari petanya saat peta digeser, atau harus diedit ulang.
- Hasil registrasi langsung mengubah layanan tanpa persetujuan admin.
- Layanan satu area yang sudah berjalan (`EUTOPOS_AREA`, `/nav/` sekarang, APK lama) rusak.
- Pose pengguna melompat antarlantai karena pencocokan salah, padahal pengguna tidak naik tangga.

## 3. Batasan

- Repo publik AGPL-3.0. Tidak ada data gedung, foto, log lapangan, alamat internal, atau token di repo.
- Temuan MultiSet hanya dipakai sebagai acuan desain. Tidak ada kode SDK atau hasil dekompilasi yang masuk repo.
- Semua penyuntingan lewat dashboard memakai otorisasi admin yang sudah ada (`is_admin`).
- Kerangka G tiap area metrik, tangan kanan, Z ke atas. G ditentukan oleh `Alignment` versi terbit area itu.
  Konten area (`Room`, `RouteEdit`, `WalkableStroke`, `NavObject`, `NavBake`) tersimpan per area di G versi terbit.
- Aturan kontrak (`server/contract.py`, `docs/contract.md`): mengubah arti bidang menaikkan `CONTRACT_VERSION`, dan
  endpoint lama tetap dilayani.
- Host layanan: PC lab dengan `deploy/compose.gpu.yaml` (RTX 3070, `EUTOPOS_DEVICE=cuda`), dikonfirmasi Bagus 7 Des.
  Kebutuhan memori dan latensi per localizer belum diukur. Rencana 3 dibuka dengan pengukuran itu (bagian 15).

## 4. Pendekatan

| | A. MapSet (dipilih) | B. Lebur jadi satu peta | C. Manual saja |
|---|---|---|---|
| Bentuk | Peta tetap terpisah, tiap anggota punya pose relatif terhadap induk | Satu rekonstruksi dari semua sesi | Titik kontrol atau gizmo, tanpa registrasi otomatis |
| Kelebihan | Perbarui satu lantai tanpa membangun ulang gedung. Konten ikut petanya. Sesuai riset prinsip 7 dan 8 | Lokalisasi paling sederhana | Paling sedikit kode baru |
| Kekurangan | Butuh localizer multi-peta dan rute lintas area | Tiap koreksi berarti proses ulang semua. Ukuran peta membengkak. Tidak bisa disesuaikan per lantai | Tidak memenuhi syarat "sistem mengenali tumpang tindih". Kerja manual tiap lantai |

A dipilih Bagus 7 Des. Cara kerjanya sama dengan MultiSet MapSet dan Immersal Align (bagian 13).

## 5. Kerangka dan pose relatif

- Kerangka MapSet M = G area induk.
- Tiap anggota punya pose `T_M<-G_a` dengan **4 derajat kebebasan**: translasi `(tx, ty, tz)` dan putaran `yaw`
  terhadap sumbu Z. Tidak ada skala, roll, atau pitch, karena tiap G sudah metrik dan sejajar gravitasi. Ini
  mencegah lantai miring akibat derau registrasi.
- Pose induk selalu identitas dan tidak bisa diubah, di server maupun di editor. MultiSet tidak menegakkan kunci
  ini di sisi klien (`order` tidak dibaca kode mana pun), kita menegakkannya.
- Konten tetap disimpan di G areanya. Saat disajikan dalam konteks MapSet, server dan klien mengalikannya dengan
  `T_M<-G_a`. Jadi menggeser anggota otomatis memindahkan kontennya, dan tidak ada migrasi data.
- Grid area jalan tidak pernah diputar atau disampel ulang. Rute dihitung di grid tiap area dalam G-nya sendiri,
  lalu titik jalurnya ditransformasi ke M (bagian 10).

## 6. Versi dan penyelarasan anggota (disetujui Bagus 7 Des)

Masalahnya: pose anggota hanya benar untuk G tertentu. G berubah saat area menerbitkan versi baru (otomatis lewat
`publish_ready`) atau saat versinya diselaraskan ulang (kalibrasi, yang juga memindahkan konten). Kalau induk
diselaraskan ulang, M ikut berubah untuk semua anggota.

**Aturan:**

- Anggota selalu memakai versi terbit areanya. Tidak ada patokan versi terpisah. Tiap pose mencatat
  `map_version_id` dan `align_hash` (sidik alignment, `mesh_jobs.align_hash`) saat pose itu dihitung.
- Selama area menjadi anggota MapSet:
  - terbit otomatis (`publish_ready`) melewati area itu
  - menerbitkan versi baru hanya lewat tombol **Ganti versi** di editor MapSet: versi kandidat diregistrasi ke
    anggota lain, admin meninjau, lalu satu transaksi menerbitkan versi dan menerapkan pose barunya
  - menerapkan kalibrasi (`/api/calibration/{id}/apply`, `/api/alignments/{id}/revert`) untuk versi terbitnya
    diizinkan (keputusan K2, 7 Des, menggantikan penolakan 409 semula). Pose anggota itu menjadi
    `alignment_changed`. Induk dipulihkan dengan `origin-version` pada versi yang sama, anggota dengan registrasi
    ulang lalu apply. Respons kalibrasi menautkan ke MapSet-nya
- Induk (disetujui Bagus 7 Des, opsi A): **Ganti versi** juga berlaku untuk induk, tanpa registrasi. Pose induk
  tetap identitas, hanya versi dan `align_hash` yang diperbarui. Pose anggota lain dipertahankan dan hanya tetap benar
  bila versi baru induk diselaraskan ke kerangka gedung yang sama, jadi editor menampilkan peringatan. Karena induk
  biasanya area yang dilayani v1, versi baru dimuat di latar dulu, baru diterbitkan dan ditukar dalam satu transaksi
  bersama pose identitasnya. Jalur yang sama dipakai untuk menerima versi induk yang sudah diterbitkan lewat CLI.
- Registrasi yang tidak punya anggota acuan berpose segar gagal dengan alasan `no_ready_target` (beserta daftar
  anggota yang dilewati dan `freshness`-nya), terpisah dari `no_overlap`.
- Mengeluarkan area dari MapSet mengembalikan semua perilaku biasa.
- Kalibrasi tiap lantai sebaiknya tetap diselesaikan sebelum lantai itu dimasukkan ke MapSet, supaya registrasi
  tidak perlu diulang.
- Setiap pose anggota mencatat pose acuannya (`reference_entry_id`, `reference_pose_id` di `stats`). Pose hasil
  registrasi mengacu ke anggota target, pose manual mengacu ke induk. Bila pose acuan berganti, `freshness` menjadi
  `reference_changed` (keputusan K1, 7 Des). Ini peringatan, bukan pemblokir, dan anggota berstatus itu tidak
  dipakai sebagai acuan registrasi.

Alternatif yang ditimbang: pose disusun ulang otomatis setiap kali alignment berubah. Ditolak untuk putaran ini
karena alignment baru bisa mengubah skala dan kemiringan, yang tidak bisa diwakili pose 4-DoF.

## 7. Model data

| Tabel | Kolom penting | Aturan |
|---|---|---|
| `map_set` | `building_id`, `slug`, `name`, `origin_area_id`, `created_by`, `created_at` | `slug` unik per gedung. Induk tidak bisa diubah |
| `map_set_entry` | `map_set_id`, `area_id`, `label` (mis. "Lantai 9"), `revision` | `area_id` unik secara global (satu area, satu MapSet). Area harus satu gedung dengan MapSet |
| `map_set_pose` | `entry_id`, `tx`, `ty`, `tz`, `yaw_deg`, `map_version_id`, `align_hash`, `source` (`origin`, `registration`, `manual`, `revert`), `status` (`proposed`, `applied`, `superseded`), `stats`, `created_by`, `created_at`, `applied_at` | Paling banyak satu `applied` per entri (indeks unik bersyarat, seperti `Alignment`) |
| `map_set_registration` | `entry_id`, `map_version_id`, `status`, `progress`, `error`, `result_pose_id`, waktu | Satu pekerjaan aktif per entri |
| `nav_link` | `map_set_id`, `kind` (`stairs`, `elevator`), ujung A (`area_id`, `x`, `y`, `z` di G area A), ujung B (sama), `bidirectional`, `cost_factor`, `name` | Ujung disimpan di G areanya sendiri supaya ikut bergeser bersama peta |

`revision` di entri dipakai untuk penguncian optimistik. Simpan pose dengan revisi basi dijawab 409, sama seperti
`nav_revision`.

## 8. Registrasi otomatis dari tumpang tindih

Dipicu saat entri ditambahkan, saat admin menekan "Registrasi ulang", atau oleh Ganti versi. Berjalan sebagai
pekerjaan latar di host layanan, karena butuh model localizer, bukan perkakas mesh. Pola antrean, status, dan
progres mengikuti pekerjaan yang sudah ada.

1. **Pilih frame kandidat.** Bandingkan deskriptor global gambar basis data peta baru B (`global-r512.h5`) dengan
   deskriptor global tiap anggota yang sudah ada. Ambil K frame B yang paling mirip untuk tiap anggota. K
   ditentukan builder, awal 60.
2. **Lokalisasi.** Lokalisasi frame itu ke localizer anggota A dengan mesin yang sama dengan lokalisasi kandidat
   (`/versions/{id}/localize`). Pose frame di G_b sudah diketahui dari SfM B dan alignment B.
3. **Taksir 4-DoF secara robust.** Setiap frame yang berhasil memberi satu pasangan (pose di G_b, pose di G_a).
   Cari `T_A<-B` 4-DoF dengan RANSAC lalu kuadrat terkecil pada inlier. Ambang inlier awal 0,3 m dan 3 derajat.
   Logika konsensus 4-DoF `/localize-multi` (R5) bisa dipakai ulang bila cocok.
4. **Pilih anggota terbaik.** Anggota dengan inlier terbanyak yang lolos syarat mutu. Pose ke M dihitung dengan
   menyusun `T_M<-G_a` dan `T_A<-B`.
5. **Syarat mutu**, semuanya dilaporkan:
   - inlier minimal 10 frame (sama dengan `MIN_ARCORE_FRAMES`)
   - sebaran inlier minimal 3 m (frame tidak berkumpul di satu titik)
   - median residu translasi maksimal 0,25 m (sama dengan `MAX_ARCORE_MEDIAN_RESIDUAL_M`)
   - selisih kemiringan gravitasi antarpeta, peringatan bila lebih dari 3 derajat
6. **Hasil.** Pose `proposed` beserta statistik dan daftar frame inlier (posisi di M, residu). Admin menerapkan
   dengan satu klik. Kalau tidak lolos, statusnya `gagal` dengan alasan yang bisa dibaca ("tumpang tindih tidak
   ditemukan", "residu terlalu besar"), dan admin tetap bisa menyelaraskan manual.

Ambang di atas angka awal, belum dikalibrasi data lapangan. Disetel dengan data lantai 9 dan 10, bukan dengan set
uji.

## 9. Editor MapSet (dashboard)

- Halaman baru di konteks gedung: daftar MapSet, buat MapSet (pilih induk), tambah area anggota.
- Memakai ulang komponen editor 3D (Viewport PlayCanvas, Hierarchy, Inspector, StatusBar, kamera ala Unity).
  Pembagiannya diserahkan ke builder.
- **Hierarchy:** MapSet di akar, lalu satu node per anggota (label, area, versi). Induk berikon gembok. Di bawah
  tiap anggota ada daftar Penghubung yang ujungnya ada di area itu. Di susunan peta, konten area (ruangan, objek,
  area jalan) hanya baca. Menyuntingnya lewat mode sunting anggota (bagian 9.1).
- **Viewport:** mesh tiap anggota dengan transformnya. Ada toggle tampil per anggota dan "isolasi". Warna mesh per
  anggota bisa dibedakan.
- **Gizmo:** hanya translasi X/Y/Z dan rotasi sumbu Z. Gizmo tidak muncul untuk induk.
- **Inspector anggota:** isian `x`, `y`, `z`, `yaw`, status (`tersimpan`, `belum disimpan`, `basi`), tombol Simpan,
  Reset (kembali ke pose `applied`), Registrasi ulang, Ganti versi, dan riwayat pose dengan Kembalikan.
- **Laporan registrasi:** angka mutu bagian 8 butir 5, dan titik frame inlier di viewport berwarna menurut residu.
  Ini cara mata manusia memeriksa sambungan di tangga.
- **Penghubung:** alat "Tambah penghubung", klik ujung A di mesh satu anggota lalu ujung B di anggota lain. Bisa
  dipindah dengan gizmo, diberi nama, jenis, dan arah. Panel Masalah menandai ujung yang tidak berada di sel area
  jalan areanya (toleransi tarik 0,5 m).
- **Uji rute lintas anggota** (Rencana 5): pilih titik awal dan ruangan tujuan di anggota mana pun yang selantai,
  tampilkan jalurnya di grid gabungan. Rinciannya di bagian 9.1.
- **Editor area:** bila area itu anggota MapSet, tampilkan pita pemberitahuan dengan tautan ke MapSet, dan
  tombol kalibrasi atau terbit yang diblokir aturan bagian 6 menjelaskan alasannya.
- Pose dan penghubung berlaku untuk layanan setelah diterapkan atau disimpan. Tidak ada langkah terbit terpisah
  untuk MapSet. Area jalan tiap area tetap diterbitkan per area.

### 9.1 Satu pintu: sunting anggota dan uji rute (dirinci 15 Des untuk Rencana 5)

**Pendekatan.** Dua cara dipertimbangkan:

- **A, dipilih:** editor area yang ada dipakai ulang di dalam halaman MapSet, dengan anggota lain tampil sebagai latar.
  Penyuntingan tetap di kerangka G anggota itu, jadi angka yang disimpan tidak pernah dikonversi, dan undo, bake,
  serta terbit memakai kode yang sudah teruji.
- **B, ditolak:** menulis ulang alat sunting di viewport MapSet dalam kerangka M. Ini menggandakan sekitar 1.500 baris
  dan membuat setiap edit melewati konversi pose.

**Aturan:**

- `/mapset/?id=<id>` adalah susunan peta. `/mapset/?id=<id>&edit=<entry_id>` adalah mode sunting satu anggota, dengan
  pemilih anggota untuk pindah langsung ke anggota lain. `/area/?id=` tetap ada dan tidak berubah.
- **Latar** hanya berisi anggota selantai (selisih `floor_z` paling besar 1,0 m) yang posenya berlaku (`ok` atau
  `reference_changed`). Isinya mesh tembus pandang, area jalan terbit, dan titik ruangan. Latar tidak bisa dipilih,
  diubah, atau diklik, dan bisa disembunyikan.
- **Pratinjau gabungan** `GET /api/map-sets/{id}/nav` menghitung isi yang sama dengan `/v2/nav` langsung dari database,
  tanpa memuat model dan tanpa syarat `EUTOPOS_MAPSET`. Dasarnya grid yang SUDAH TERBIT dan pose yang SUDAH DISIMPAN.
- **Uji rute** memakai pratinjau itu dan `planRoute` milik halaman `/nav/`, jadi hasilnya sama dengan yang dilihat
  pengunjung. Pose yang belum disimpan memblokir uji rute dengan alasan yang jelas.
- **Masalah gabungan** (pulau, tujuan terputus, anggota tanpa area jalan, anggota yang dilewati) tampil di panel
  Masalah susunan peta, dengan tombol Fokus dan tombol untuk menyunting anggota yang terlibat.
- **Belum terbit:** mode sunting memberi tahu bila area jalan atau ruangan di layar berbeda dari yang terbit, karena uji
  rute gabungan belum memakainya.
- **Penghalang bocor:** sel yang terhalang di satu anggota tetap bisa dilalui bila anggota lain menyatakannya bisa
  dilalui (bagian 11). Mode sunting memperingatkan bila kotak penghalang belum menutup area jalan terbit anggota lain.
- **Salin dan tempel** objek atau ruangan antar-anggota satu MapSet memindahkan posisi dan arah lewat pose, jadi benda
  yang sama jatuh di tempat yang sama secara fisik.

### 9.2 POI langsung di susunan peta (permintaan Bagus 15 Des malam, Rencana 6)

POI hanya titik, jadi tidak perlu dibatasi per peta di antarmuka. Objek navigasi (tambalan, penghalang) tetap
disunting per anggota, karena area jalan dihitung dari mesh masing-masing.

- Di susunan peta, admin menambah, menggeser, mengganti nama, dan menghapus POI semua anggota. Semua pengguna bisa
  memilih dan melihatnya. Mode sunting anggota tetap bisa menyunting POI seperti sebelumnya.
- **Kepemilikan:** POI baru disimpan di anggota yang mesh-nya diklik, dalam G anggota itu. Menggeser POI tidak pernah
  memindahkannya ke anggota lain. Model data dan API tidak berubah.
- Angka posisi yang tampil di susunan peta adalah M. Konversi ke G memakai pose yang sedang TAMPIL, termasuk draf pose,
  karena pengguna menunjuk titik di mesh yang terlihat.
- **Nama** unik per anggota (aturan server). Nama yang sama di anggota berbeda boleh, dan `/nav/` sudah membedakannya
  dengan label anggota.
- **Terbitkan POI:** satu tombol menerbitkan semua anggota yang POI-nya berbeda dari yang terbit, satu per satu lewat
  `publish-graph` yang ada. Anggota dengan bake basi atau sumber `scan` dilewati dengan alasan dan tombol ke mode
  sunting. Kegagalan satu anggota tidak menghentikan yang lain, dan hasil tiap anggota ditampilkan.
- **Undo dan redo** berlaku untuk POI saja, memakai perintah yang sama dengan editor area.
- **Potong plafon** ada di susunan peta, dihitung dari lantai masing-masing anggota, dengan bawaan 2,3 m.

## 10. Layanan multi-peta dan kontrak v2

- Server memilih target layanan dari konfigurasi. `EUTOPOS_MAPSET` (slug) didahulukan dari `EUTOPOS_AREA`. Tanpa
  `EUTOPOS_MAPSET`, perilaku sama persis seperti sekarang.
- **Kontrak:** pose di M mengubah arti `pose_building` untuk anggota selain induk, dan `/navgraph` berisi banyak
  area. Sesuai aturan kontrak, mode MapSet dilayani endpoint baru `/v2/localize`, `/v2/localize-multi`,
  `/v2/nav`, dan `/v2/occluder.bin`, dengan `CONTRACT_VERSION = 2`. Endpoint v1 tetap ada dan dalam mode MapSet
  melayani area induk saja, sehingga APK lama tetap bekerja di lantai induk.
- Mode MapSet memuat localizer anggota yang sehat, paling banyak 8. Model fitur (MegaLoc, ALIKED, LightGlue)
  dimuat sekali dan dipakai bersama. Data peta (titik kunci dan deskriptor) tetap per anggota.
- **Anggota sehat:** `freshness` bernilai `ok` atau `reference_changed` (peringatan, keputusan K1) dan berkas petanya
  bisa dimuat. Anggota lain dilewati dengan alasan yang tampil di `/health`, dan tidak menghalangi anggota lain.
- Penyelarasan dan pose tiap anggota dibekukan bersama saat dimuat, lalu ditukar sekaligus saat berubah, jadi tidak
  pernah ada kombinasi penyelarasan baru dengan pose lama.
- **Petunjuk:** `/v2/localize` dan `/v2/localize-multi` menerima `hint_area_id` (opsional). `/v2/localize` juga
  menerima `prior_x`, `prior_y`, `prior_radius_m` seperti v1, dibaca di M. `prior_z` tidak jadi dipakai: lantai dipilih
  pengguna lewat tombol.
- **Memilih anggota (revisi 15 Des):** urutan "coba satu, terima yang pertama lolos" DITOLAK oleh pengukuran
  (bagian 19): peta yang salah sering menjawab `ok` dengan posisi meleset beberapa meter. Aturannya:
  1. Ekstrak fitur foto sekali.
  2. Kandidat: 4 anggota berskor retrieval tertinggi. Anggota `hint_area_id` selalu ikut.
  3. Cocokkan ke SEMUA kandidat. Pemenang = inlier terbanyak di antara yang lolos gerbang mutu.
  4. Bila ada kandidat lolos lain yang posisinya di M berbeda lebih dari 1,0 m dari pemenang, pemenang wajib punya
     inlier minimal 2 kali kandidat itu. Kalau tidak, jawabannya gagal dengan alasan `ambiguous_member`.
- **Multi-frame:** konsensus 4-DoF dijalankan per anggota dan hasil dari anggota berbeda tidak dicampur. Pemenang
  dipilih dengan aturan yang sama, memakai jumlah inlier frame yang sepakat.
- **Jawaban:** pose di M, `area_id` dan `map_version` anggota yang cocok, ditambah `map_set` (slug). Log
  `localize_request` mencatat anggota yang dicoba dan yang cocok.
- **Lompatan antarlantai:** server tidak menolak, karena itu tugas saringan lantai di klien (bagian 12).

## 11. Rute: satu grid per lantai (revisi 15 Des, menggantikan portal antar-grid)

- **Lantai** = anggota yang `floor_z`-nya di M (`pose.tz` + `NavBake.floor_z`) berselisih paling besar 1,0 m.
- **Grid gabungan:** untuk tiap lantai dibuat satu grid di M. Sel bisa dilalui bila pusatnya, dibawa ke G anggota
  mana pun di lantai itu, jatuh di sel yang bisa dilalui pada grid terbit anggota tersebut. Penyuntingan tetap per area.
- A* yang ada (`web/lib/navcore/route.ts`, `server/walkable.py`) dipakai apa adanya di atas grid gabungan.
- **Syarat tersambung:** area jalan dua anggota selantai harus bertumpang tindih. Kalau komponen grid gabungan
  terputus, itu ditampilkan sebagai masalah, bukan disambung otomatis.
- **Pindah lantai:** tidak ada rute lewat tangga. Bila tujuan di lantai lain, klien meminta pengguna pindah lantai
  sendiri lalu menekan tombol, dan lokalisasi dimulai ulang di lantai itu.
- **`/v2/nav`** mengembalikan per lantai: `floor_id`, label, `floor_z`, grid gabungan, dan tujuan (di M), ditambah
  daftar anggota dengan posenya dan daftar masalah (pulau terpisah, tujuan tak terjangkau, anggota tanpa grid).
- **Salah satu cukup:** sel yang terhalang di satu anggota tetapi bisa dilalui di anggota lain dianggap bisa dilalui,
  karena grid terbit tidak membedakan "terhalang" dan "tidak terpindai". Untuk menutup daerah tumpang tindih, kotak
  penghalang dipasang di semua anggota yang meliputinya.
- **`/v2/occluder.bin?area_id=...`** mengembalikan mesh penghalang satu anggota di G miliknya. Klien memasangnya dengan
  pose anggota. Mesh tidak digabung di server: anggaran segitiga tetap per area, dan perubahan pose tidak membangun
  ulang mesh.
- Tabel `nav_link` dan alat Penghubung di editor tetap ada tetapi tidak dibaca perutean.

## 12. Klien web `/nav/` (dirinci 15 Des untuk Rencana 4)

- **Memilih mode:** halaman meminta `/v2/nav` lebih dulu. 200 berarti mode MapSet. 404 berarti mode mati, lalu halaman
  memakai `/navgraph` dan perilakunya tidak berubah. Jawaban lain (503 saat peta dimuat, galat jaringan) tampil sebagai
  galat dengan tombol "Coba lagi", TIDAK diam-diam jatuh ke v1, supaya mode yang salah tidak luput saat uji lapangan.
  `?mapset=off` memaksa v1 untuk perbandingan.
- **Lantai dinyatakan pengguna.** Bila MapSet punya lebih dari satu lantai, pengguna memilih lantai tempatnya berdiri
  sebelum memulai AR. Tidak ada lantai bawaan. Bila hanya satu lantai, pertanyaan itu tidak tampil.
- **Saringan lantai (menggantikan rencana JumpGuard vertikal 1,5 m):** jawaban lokalisasi dari anggota di lantai lain
  ditolak sebelum masuk JumpGuard. Alasannya: lantai yang bertumpuk sering serupa, dan bagian 19 menunjukkan peta yang
  salah sering menjawab `ok`. JumpGuard yang ada juga hanya mengukur jarak horizontal, jadi dua jawaban dari lantai
  berbeda di titik yang sama akan dianggap sepakat lalu dirata-rata. Dengan saringan ini fix dari dua lantai tidak
  pernah tercampur, dan JumpGuard tidak perlu diubah.
- Setelah 2 jawaban bermutu berturut-turut dari lantai lain yang sama, HUD menyarankan pengguna memeriksa pilihan
  lantainya. Lantai tidak pernah berpindah sendiri.
- **Tujuan di lantai lain:** rute, pin, dan pengiriman foto berhenti. HUD meminta pengguna pindah lantai tanpa melihat
  HP, lalu menekan "Saya sudah di <lantai>". Tidak ada panduan AR di tangga (arahan pembimbing 9 Des, keselamatan).
- **Tombol lantai** mengganti grid, minimap, mesh penghalang, dan petunjuk anggota, mengosongkan JumpGuard, lalu
  memulai lokalisasi ulang tanpa menutup sesi AR.
- `hint_area_id` = `area_id` fix terakhir yang diterima di lantai itu, atau anggota pertama lantai itu. Petunjuk hanya
  memastikan anggota ikut dicocokkan, bukan membatasi pilihan server.
- Tinggi kamera diperiksa terhadap `floor_z` anggota yang menjawab, bukan lantai gabungan.
- Bila `map_set_revision` jawaban berbeda dari yang dimuat halaman, fix ditolak dan HUD meminta halaman dimuat ulang:
  pose anggota mungkin sudah berubah.
- Mesh penghalang dimuat per anggota lantai aktif dan dipasang dengan pose anggotanya.

## 13. Rujukan riset vendor (tingkat desain)

**MultiSet** (metadata `MultiSetSDK.dll` dari repo publik, Evidence REA `ev_5d89ad85…`, tanpa isi fungsi):

- MapSet berisi entri, tiap entri punya peta dan `relativePose`.
- Editor penyelarasan memasang mesh tiap peta sebagai anak satu objek MapSet dengan pose lokal = `relativePose`.
- Perubahan dilacak per peta (posisi dan rotasi sekarang dibanding awal, dengan ambang). Penyimpanan per entri ke
  endpoint data MapSet. Penyimpanan seluruh MapSet sekaligus belum diimplementasikan di SDK.
- Field urutan (`order`) tidak dibaca kode mana pun, jadi kunci induk tidak ditegakkan di klien.
- Permintaan lokalisasi membawa `hintMapCodes`, `hintPosition`, `hintFloorHeight`, `hintRadius`,
  `use2DFiltering`. Jawaban berupa satu pose di kerangka MapSet plus `mapCodes`.
- Belum diketahui: algoritma registrasi di server MultiSet.

**Immersal:**

- Align: peta terpisah di bawah satu ruang bersama, dan transform tiap peta disimpan di metadata.
- Stitch: peta dilebur, maksimal 8, hanya paket Enterprise.

## 14. Protokol capture (operasional, tanpa perubahan aplikasi)

- Dua sesi, satu per lantai. Tiap sesi dibuat sebagai area tersendiri di gedung yang sama.
- Tiap sesi menyapu tangga sampai 5 sampai 10 m ke lantai sebelah, dari dua arah pandang (naik dan turun).
- Tangga yang miskin tekstur: perlambat langkah, arahkan kamera ke dinding bertekstur, hindari menghadap kaca.
- Kalau registrasi gagal karena tumpang tindih kurang, tambah sesi penghubung khusus di tangga sebagai area ketiga.

## 15. Pembagian rencana

Empat rencana berurutan. Masing-masing bisa diuji sendiri.

1. **Server MapSet dan registrasi:** model data, API admin, aturan bagian 6 di jalur terbit dan kalibrasi,
   pekerjaan registrasi, uji sintetis.
2. **Editor MapSet:** halaman, hierarchy, gizmo 4-DoF, Simpan/Reset/riwayat, laporan registrasi, penghubung,
   pemberitahuan di editor area.
3. **Layanan multi-peta** (revisi 15 Des, dipecah dua):
   - **3A:** mode `EUTOPOS_MAPSET`, model bersama, pemilihan anggota, `/v2/localize`, `/v2/localize-multi`, `/health`.
   - **3B:** `/v2/nav` dengan grid gabungan per lantai dan `/v2/occluder.bin` per anggota.
4. **Klien `/nav/`:** endpoint v2, petunjuk anggota, tombol pindah lantai, saringan lantai (bagian 12).
5. **Editor satu pintu:** uji rute lintas anggota, dan menyunting POI dan area jalan semua anggota dari editor MapSet
   (bagian 9.1). Penyimpanan tetap per area.
6. **POI di susunan peta:** sunting POI semua anggota, satu tombol terbit, dan potong plafon (bagian 9.2).

**Bukti penerimaan:**

- **Uji sintetis:** pose acak dengan transformasi 4-DoF diketahui, derau, dan 30% pencilan harus pulih dalam 2 cm
  dan 0,2 derajat.
- **Fixture grid gabungan:** dua grid sintetis dengan pose berputar memberi satu jalur yang melintasi sambungan.
- **Data lapangan lantai 9 dan 10:**
  - registrasi lolos syarat bagian 8
  - frame di zona tangga yang dilokalisasi di kedua peta berselisih paling besar 0,3 m di M (pemeriksaan
    konsistensi, riset 5.1)
  - satu rute dari anggota induk ke tujuan di anggota selantai berhasil di `/nav/` tanpa mengganti area
  - pindah lantai lewat tombol berhasil di `/nav/`
  - APK lama tetap berlokalisasi di lantai induk lewat endpoint v1

## 16. Diserahkan ke builder

- Nilai K, ambang RANSAC, dan pembagian komponen editor.
- Bentuk persis respons API dan nama rute admin, selama memenuhi bagian 7, 10, dan 11.
- Cara memuat beberapa localizer (berbagi model fitur, cache), sesuai hasil pengukuran.
- Cara `/nav/` memilih mode MapSet.
- Penamaan dan teks UI (ikut i18n yang ada).

## 17. Risiko dan hal yang belum diketahui

- Memori GPU per localizer sudah diukur (bagian 19) dan muat di RTX 3070 8 GB dengan model bersama.
- Tangga sering miskin tekstur, jadi registrasi bisa gagal. Mitigasinya protokol bagian 14 dan penyelarasan
  manual.
- Mutu gravitasi tiap peta bergantung pada alignment masing-masing. Peringatan kemiringan di bagian 8 butir 5
  menangkapnya.
- Celah yang sudah ada sebelum desain ini: saat alignment area berubah, `content_migration` memindahkan `Room`,
  `RouteEdit`, dan `WalkableStroke`, tetapi tidak `NavObject` dan `NavBake`. Karena K2 mengizinkan kalibrasi
  anggota, celah ini diperbaiki lebih dulu di tiket 1C Task A (NavObject dipindah, bake ditandai basi).

## 18. Siklus hidup dan jalan pulih (7 Des, setelah Rencana 1)

Ditulis setelah celah "induk tidak bisa ganti versi" lolos dari Rencana 1. Setiap kejadian yang bisa membuat pose
basi atau salah harus punya jalan pulih lewat dashboard atau API. Keadaan basi yang hanya terdeteksi, tanpa jalan
pulih, dihitung sebagai celah. Isi tabel berdasar kode di `main` (`269a56b`).

| # | Kejadian | Induk | Anggota | Jalan pulih | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Pindai ulang, versi baru `ready` | Terbit otomatis dilewati | Terbit otomatis dilewati | Induk: `origin-version`. Anggota: registrasi versi kandidat lalu apply (ganti versi atomik) | Ada. Editor perlu daftar versi `ready` dan `candidate` per anggota (Rencana 2) |
| 2 | Kalibrasi ulang versi terbit | 409 | 409 | Induk: daftarkan ulang folder yang sama sebagai versi baru lewat CLI, kalibrasi, lalu `origin-version`. Atau hapus MapSet. Anggota: keluarkan, kalibrasi, masukkan lagi, registrasi ulang | Ditutup K2: kalibrasi diizinkan, pose `alignment_changed`, pulih lewat `origin-version` atau registrasi ulang (tiket 1C) |
| 3 | `manage publish` atau `manage align` lewat CLI | `version_changed` atau `alignment_changed`. Localizer tidak dimuat ulang | `version_changed` atau `alignment_changed` | Induk: `origin-version` (menerima), restart layanan bila area dilayani. Anggota: registrasi ulang lalu apply | Ada. CLI wajib `--force` untuk anggota MapSet (tiket 1C, panggilan Claude) |
| 4 | Pose acuan berubah: apply, simpan manual, atau revert pada anggota B, atau induk ganti versi | Semua anggota yang diregistrasi terhadap induk tetap `ok` | Anggota C yang posenya disusun lewat B tetap `ok` | Registrasi ulang anggota terdampak. Editor menawarkan tombol untuk semua yang `reference_changed` (Rencana 2) | Ditutup K1: `reference_changed` (tiket 1C) |
| 5 | Usulan pose untuk versi lama diterapkan setelah versi terbit berganti | Tidak berlaku | Apply menerbitkan ulang versi lama (ganti versi mundur) | Disengaja, tetapi editor wajib menampilkan "versi terbit akan berganti dari vX ke vY" dan meminta konfirmasi | Rencana 2, panggilan Claude |
| 6 | Folder peta hilang di disk | Registrasi anggota lain `map_unavailable` | Registrasi `map_unavailable`. `freshness` tetap `ok` | Pulihkan folder (operasional). Penandaan di jalur layanan | Rencana 3 |
| 7 | Anggota dikeluarkan | Tidak bisa (409) | Pose, registrasi, dan penghubungnya dihapus. Versi `ready` tertunda akan diterbitkan otomatis pada putaran berikutnya | Induk: hapus MapSet. Anggota: masukkan lagi (registrasi otomatis) | Ada. Editor memperingatkan versi `ready` yang akan terbit (Rencana 2) |
| 8 | MapSet dihapus | Kembali perilaku biasa | Kembali perilaku biasa, termasuk terbit otomatis versi `ready` | Buat ulang MapSet | Ada. Peringatan sama dengan nomor 7 |
| 9 | Layanan restart saat registrasi jalan | Tidak berlaku | `failed` dengan `interrupted` | Registrasi ulang | Ada |
| 10 | Area yang dilayani adalah anggota bukan induk | Tidak berlaku | Ganti versi 409 | Keluarkan, terbitkan, masukkan lagi. Mode MapSet di Rencana 3 | Diterima sampai Rencana 3 |
| 11 | Peran induk dipindah ke area lain | Tidak ada API | Tidak ada API | Hapus dan buat ulang MapSet. Pose bisa dihitung ulang dengan komposisi tanpa registrasi bila kelak dibutuhkan | Ditunda (YAGNI), panggilan Claude |
| 12 | Versi pensiun yang punya riwayat pose dihapus | Riwayat pose versi itu ikut terhapus | Sama | Tidak perlu. Versi terbit tidak bisa dihapus | Diterima (Ruling Rencana 1) |
| 13 | Versi anggota berganti, konten dan penghubung di G | Tetap di G | Tetap di G | Benar selama versi baru diselaraskan ke kerangka gedung yang sama. Panel Masalah menandai ujung penghubung di luar area jalan | Asumsi, tercantum di peringatan `origin-version` |
| 14 | Pose anggota basi saat kontennya disunting | Tidak berlaku | Suntingan di G tetap sah. Latar hilang dengan alasan | Pulihkan pose di susunan peta | Rencana 5 |
| 15 | Pose atau terbitan anggota lain berubah saat satu anggota disunting | Latar diperbarui | Latar diperbarui | Otomatis pada putaran berikutnya (30 detik). Suntingan tidak terganggu | Rencana 5 |
| 16 | Anggota dikeluarkan saat sedang disunting | Tidak bisa (409) | Mode sunting tidak menemukan entri | Pesan dan tautan ke susunan peta. Draf tetap tersimpan di area | Rencana 5 |

## 19. Pengukuran 15 Des 2026 (dasar revisi)

Dua anggota selantai yang bertumpang tindih di host layanan (RTX 3070, `cuda`). Anggota 1: 661 foto peta. Anggota 2: 261
foto peta. Foto uji independen: dua sesi pindai lain di zona yang sama, 568 dan 617 foto, tidak membentuk kedua peta.

**Memori GPU (`torch.cuda.memory_allocated`)**

| | Anggota 1 | Anggota 2 |
| --- | --- | --- |
| Localizer utuh sekarang | 1.257 MiB | 1.055 MiB |
| Di antaranya data peta | 335 MiB | 132 MiB |

Sekitar 920 MiB per localizer adalah model yang sama. Pencocokan dan PnP satu foto ke satu anggota: median 0,15 detik
(fitur sudah diekstrak). Kedua peta memakai ambang deteksi ALIKED yang sama (0,01), tetapi itu tidak dijamin untuk peta
lama, jadi fitur foto harus diekstrak per ambang yang berbeda.

**Sambungan.** Di zona tumpang tindih, posisi foto yang sama menurut kedua anggota berselisih median 0,13 sampai 0,25 m.

**Peta yang salah menjawab `ok`.** 304 foto milik anggota 1 dijawab `ok` oleh peta anggota 2. 152 di antaranya meleset
lebih dari 3 m, dengan inlier median 92 (persentil 90: 273), jauh di atas gerbang 50, dan hanya 30% bertanda
`ambiguous`.

**Aturan pemilihan** pada 344 foto uji yang punya acuan:

| Aturan | Meleset lebih dari 1 m |
| --- | --- |
| Induk dulu, terima yang pertama lolos | 46 |
| Skor retrieval terbaik dulu, terima yang pertama lolos | 20 |
| Inlier terbanyak dari semua anggota | 12 |

Syarat unggul 2 kali menahan 47 foto tambahan di kedua sesi, hampir semuanya di luar zona yang terpetakan.

**Batas pengukuran:** acuan posisi berasal dari konsensus lokal jawaban berinlier tinggi pada peta yang sama, bukan
meteran. Angkanya sah untuk membandingkan aturan, bukan sebagai klaim akurasi.

## 20. Uji coba grid gabungan 15 Des 2026 (dasar Rencana 3B)

Grid terbit dua anggota pada bagian 19 digabung dengan aturan bagian 11 (sel 0,10 m, kisi dijangkarkan ke induk).

- `floor_z` kedua anggota di M berselisih 0,07 m, jadi satu lantai.
- Sel induk tersalin persis (144,4 m2). Luas anggota kedua setelah diputar 43,9 m2 dari 43,8 m2.
- Tumpang tindih 21,5 m2. Komponen utama 153,6 m2 dan memuat kedua anggota.
- Kelima tujuan di anggota induk mendapat rute ke tujuan di anggota kedua (2,6 sampai 19,2 m).
- Tersisa dua pulau (10,3 dan 1,9 m2) yang sudah terputus di grid anggota kedua sendiri, bukan akibat penggabungan.
- Penggabungan dan pemeriksaan komponen memakan kurang dari 0,1 detik di laptop.
