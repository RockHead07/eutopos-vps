# MapSet: beberapa peta lantai dalam satu kerangka gedung (desain)

Tanggal: 7 Desember 2026. Status: draf, menunggu persetujuan Bagus.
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
5. Navigasi lintas lantai. Area jalan tiap anggota disambung dengan objek Penghubung (tangga, lift) yang ditaruh
   di editor MapSet.
6. Klien web `/nav/` memakai layanan MapSet: mengirim petunjuk area terakhir dan tinggi, merutekan lintas lantai,
   dan menampilkan label lantai.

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
  tiap anggota ada daftar Penghubung yang ujungnya ada di area itu. Konten area (ruangan, objek, area jalan) tampil
  di viewport tapi hanya baca. Penyuntingannya tetap di editor area.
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
- **Uji rute lintas lantai:** pilih titik awal dan ruangan tujuan di anggota mana pun, tampilkan jalurnya.
- **Editor area:** bila area itu anggota MapSet, tampilkan pita pemberitahuan dengan tautan ke MapSet, dan
  tombol kalibrasi atau terbit yang diblokir aturan bagian 6 menjelaskan alasannya.
- Pose dan penghubung berlaku untuk layanan setelah diterapkan atau disimpan. Tidak ada langkah terbit terpisah
  untuk MapSet. Area jalan tiap area tetap diterbitkan dari editor area.

## 10. Layanan multi-peta dan kontrak v2

- Server memilih target layanan dari konfigurasi. `EUTOPOS_MAPSET` (slug) didahulukan dari `EUTOPOS_AREA`. Tanpa
  `EUTOPOS_MAPSET`, perilaku sama persis seperti sekarang.
- **Kontrak:** pose di M mengubah arti `pose_building` untuk anggota selain induk, dan `/navgraph` berisi banyak
  area. Sesuai aturan kontrak, mode MapSet dilayani endpoint baru `/v2/localize`, `/v2/localize-multi`,
  `/v2/nav`, dan `/v2/occluder.bin`, dengan `CONTRACT_VERSION = 2`. Endpoint v1 tetap ada dan dalam mode MapSet
  melayani area induk saja, sehingga APK lama tetap bekerja di lantai induk.
- Mode MapSet memuat localizer semua anggota. Cara memuat (sekaligus atau sesuai permintaan dengan cache)
  ditentukan hasil pengukuran rencana 3. Batas awal 4 anggota.
- **Petunjuk:** `/v2/localize` dan `/v2/localize-multi` menerima `hint_area_id` dan `prior_z` (opsional).
  `/v2/localize` juga menerima `prior_x`, `prior_y`, `prior_radius_m` seperti v1, dibaca di M. `/localize-multi`
  v1 tidak punya prior, dan v2 tidak menambahkan prior XY.
- **Urutan kandidat:**
  1. `hint_area_id` kalau ada
  2. kalau ada prior: anggota yang kotak batasnya (di M, plus margin radius) memuat prior, diurutkan menurut
     kedekatan `prior_z` dengan `floor_z` anggota
  3. tanpa petunjuk: urutkan menurut skor retrieval global terbaik per anggota
- Coba PnP di kandidat pertama. Kalau tidak lolos gerbang mutu yang sudah ada, coba kandidat kedua (maksimal 2).
  Kalau petunjuk dipakai dan semua gagal, ulangi sekali tanpa petunjuk (gagal terbuka, prinsip 3).
- **Multi-frame:** semua frame dalam satu permintaan dilokalisasi ke anggota yang sama. Anggota dicoba menurut
  urutan di atas, dan konsensus 4-DoF dijalankan per anggota. Hasil dari anggota berbeda tidak dicampur.
- **Jawaban:** pose di M, `area_id` dan `map_version` anggota yang cocok, ditambah `map_set` (slug). Log
  `localize_request` mencatat anggota yang dicoba dan yang cocok.
- **Lompatan antarlantai:** server tidak menolak, karena itu tugas JumpGuard di klien (bagian 12).

## 11. Rute lintas lantai

Rute sekarang tidak memakai graf simpul. `/nav/` dan uji rute editor menjalankan A* di grid area jalan terbit
(`web/lib/navcore/route.ts`, `server/walkable.py`). Graf simpul hanya dipertahankan untuk APK lama. Desain ini
mengikuti grid.

- **`/v2/nav`** mengembalikan per anggota: `area_id`, `label`, pose `T_M<-G_a`, `floor_z` (di G area dan di M),
  grid area jalan terbit apa adanya (di G area), dan ruangan (di G area). Ditambah daftar penghubung dengan ujung di
  G areanya masing-masing dan di M.
- **Algoritma** (portal antar-grid):
  1. Ubah titik awal dan tujuan ke G anggota masing-masing.
  2. Kalau satu anggota, A* grid biasa.
  3. Kalau beda anggota, cari jalur terpendek di graf kecil yang simpulnya ujung-ujung penghubung. Biaya sisi
     dalam satu anggota = panjang A* grid antar dua titik itu. Biaya penghubung = panjang 3D dikali
     `cost_factor`.
  4. Jalur akhir = potongan A* tiap anggota yang ditransformasi ke M dengan `z = floor_z` anggota, disambung ruas
     penghubung yang `z`-nya berinterpolasi antara kedua ujung.
- Algoritma yang sama di Python (uji rute editor) dan TypeScript (`/nav/`), dengan fixture bersama seperti
  `tests/fixtures/walkable_cases.json`.
- Ujung penghubung yang tidak berada di sel area jalan (toleransi tarik 0,5 m) dilewati dan dilaporkan.
- `/v2/occluder.bin` menggabungkan occluder semua anggota setelah ditransformasi.

## 12. Klien web `/nav/`

- Memakai endpoint v2 bila halaman dibuka dengan MapSet (cara memilihnya, misalnya parameter URL, diserahkan ke
  builder). Tanpa MapSet, perilaku tidak berubah.
- Kirim `hint_area_id` = `area_id` terakhir yang diterima, dan `prior_z` = tinggi kamera di M menurut pelacakan
  ARCore sejak koreksi terakhir.
- Tampilkan label lantai dari jawaban.
- Rute memakai algoritma bagian 11. Pita panah dan chevron mengikuti `z` titik jalur, tidak lagi satu `floor_z`
  global. Di tangga, jalurnya naik atau turun.
- JumpGuard: perpindahan `area_id` yang disertai lompatan vertikal lebih dari 1,5 m, tanpa gerak vertikal ARCore
  yang sepadan sejak koreksi terakhir, diperlakukan sebagai lompatan yang perlu bukti tambahan, bukan langsung
  diterima. Angka 1,5 m disetel builder dengan bangku replay.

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
3. **Layanan multi-peta:** dibuka dengan pengukuran memori dan latensi dua localizer di host layanan. Lalu mode
   `EUTOPOS_MAPSET`, endpoint v2, rute portal (Python) dan uji rute lintas lantai di editor.
4. **Klien `/nav/`:** endpoint v2, petunjuk, rute portal (TypeScript), jalur ber-`z`, JumpGuard lintas lantai.

**Bukti penerimaan:**

- **Uji sintetis:** pose acak dengan transformasi 4-DoF diketahui, derau, dan 30% pencilan harus pulih dalam 2 cm
  dan 0,2 derajat.
- **Fixture rute portal:** dua grid sintetis dengan satu penghubung memberi jalur yang sama di Python dan
  TypeScript.
- **Data lapangan lantai 9 dan 10:**
  - registrasi lolos syarat bagian 8
  - frame di zona tangga yang dilokalisasi di kedua peta berselisih paling besar 0,3 m di M (pemeriksaan
    konsistensi, riset 5.1)
  - satu rute dari lantai 9 ke ruangan di lantai 10 berhasil di `/nav/`
  - APK lama tetap berlokalisasi di lantai induk lewat endpoint v1

## 16. Diserahkan ke builder

- Nilai K, ambang RANSAC, dan pembagian komponen editor.
- Bentuk persis respons API dan nama rute admin, selama memenuhi bagian 7, 10, dan 11.
- Cara memuat beberapa localizer (berbagi model fitur, cache), sesuai hasil pengukuran.
- Cara `/nav/` memilih mode MapSet.
- Penamaan dan teks UI (ikut i18n yang ada).

## 17. Risiko dan hal yang belum diketahui

- Memori GPU per localizer belum diukur. Kalau dua localizer tidak muat, butuh muat sesuai permintaan dengan cache,
  dengan latensi pertama yang lebih tinggi.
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
