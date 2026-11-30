# Editor area hanya 3D: POI, area jalan, uji rute, dan terbit di atas mesh (desain)

Tanggal: 30 November 2026. Status: draf, menunggu persetujuan Bagus.
Dasar: `main` `e510f0f` (editor 3D, PR #120). Bergantung pada rencana mesh-worker
(`docs/plans/2026-11-30-mesh-worker-otomatis.md`, PR #121), termasuk Task 7b (unduhan mesh).

## 1. Maksud

Satu editor untuk area: semua penyuntingan, dari POI sampai area jalan, dikerjakan di atas mesh 3D. Tab 2D dihapus,
tetapi baru di langkah terakhir, setelah editor 3D terbukti setara lewat uji pakai (arahan Bagus 30 Nov: "tetap
ingin menghapus 2D nantinya, tapi jangan sekarang, kita test dulu").

Lokalisasi tidak berubah. `/localize` memakai model SfM (`sfm/` dan `features.h5`, `server/localizer.py`), bukan
mesh. Mesh hanya kanvas penyuntingan dan sumber bake area jalan; mesh dan model SfM berada di kerangka selaras yang
sama, jadi POI yang ditaruh di mesh cocok dengan pose yang diterima HP.

## 2. Keadaan sekarang (dibaca dari `e510f0f`)

| Fitur | Tab 2D | Editor 3D |
|---|---|---|
| Buat, ganti nama, hapus ruangan (POI) | Ya (`POST/PATCH/DELETE rooms`) | Tidak; hanya pindah (`moveRoomCmd`) |
| Uji rute titik ke ruangan, animasi jalan | Ya (`POST route`) | Tidak |
| Foto scan terdekat dari titik | Ya (`GET photo`) | Tidak |
| Kuas area jalan (sumber scan) | Ya (`strokes`) | Tidak, dan tidak dibutuhkan (lihat 4) |
| Objek navigasi, bake, masalah, hierarki | Tidak | Ya |
| Terbitkan ke aplikasi | Ya | Ya (dialog sendiri) |

`plan` dan `plan.png` hanya dipakai halaman 2D. `edits` (suntingan graf rute) tidak punya UI di mana pun.

## 3. Pendekatan

| Pendekatan | Isi | Untung | Rugi |
|---|---|---|---|
| **A. Pindah bertahap ke Editor3D, 2D tetap sampai setara (dipilih)** | Tambah POI, uji rute, dan foto scan ke editor 3D satu per satu; 2D tidak disentuh sampai uji pakai lulus; lalu hapus 2D | Bisa diuji per irisan; 2D tetap jadi cadangan selama transisi; sesuai urutan Bagus | Dua editor hidup berdampingan beberapa waktu |
| B. Tulis ulang halaman area sekaligus | Halaman baru hanya 3D | Tanpa masa transisi | Besar, tidak bisa diuji bertahap, tanpa cadangan saat ada regresi |
| C. Kanvas 2D sebagai panel di dalam editor 3D | Pandangan atas 2D disematkan | Kebiasaan lama tetap | Dua implementasi peta tetap dirawat, bertentangan dengan tujuan |

A dipilih (keputusan Claude, Bagus menyerahkan caranya): satu-satunya yang memberi uji dulu baru hapus.

## 4. Keputusan

1. **Area wajib punya mesh (Bagus, 30 Nov, opsi 2).** Editor hanya terbuka bila versi aktif area punya `mesh.glb`.
   Tanpa mesh, halaman area menampilkan status mesh dari mesh-worker (antre, berjalan dengan tahap, gagal dengan
   alasan, menunggu penyelarasan) dan tombol "Bangun ulang mesh" untuk admin (API Task 6 rencana mesh-worker). Graf
   yang sudah terbit untuk area itu tetap dilayani apa adanya; area lama cukup dibangun ulang mesh-nya sekali.
2. **Sumber area jalan selalu mesh untuk penyuntingan.** Area bersumber scan yang membuka editor 3D tetap melihat
   tombol "Pakai bake mesh" yang sudah ada (pindah satu arah); kuas scan tidak dipindah ke 3D.
3. **POI di 3D.** Mode "Tambah POI": klik di mesh atau lantai memakai pemilihan titik yang sama dengan penempatan objek
   (`Viewport` `placing`, jatuh ke bidang `floorZ` bila piksel kosong); hanya `x, y` disimpan (model `Room` tetap).
   Lalu isian nama. Ganti nama dan hapus di Inspector saat ruangan dipilih. Buat, ganti nama, dan hapus masuk
   `CommandStack` (undo/redo) seperti `moveRoomCmd`; galat 409 nama ganda ditampilkan di isian. Endpoint `rooms` yang
   ada dipakai tanpa perubahan.
4. **Uji rute di 3D.** Mode "Uji rute", juga untuk non-admin: klik titik mulai, pilih ruangan tujuan, garis rute
   digambar 5 cm di atas `floorZ`, tombol "Simulasikan jalan" menggerakkan penanda. Endpoint `route` yang ada dipakai
   (ia memakai grid aktif; draf bake basi memberi 409 `bake is stale`, ditampilkan apa adanya sampai spec terbit
   satu pintu menggantinya). Logika animasi (`WALK_MPS`, `ARRIVE_M`, interpolasi) dipindah dari halaman 2D ke
   `web/lib/` sebagai fungsi murni lalu dipakai keduanya, bukan disalin.
5. **Foto scan di 3D.** Mode "Lihat" (bawaan): klik titik di lantai memanggil `photo?x&y` yang ada dan menampilkan foto
   plus arah kamera di panel samping, seperti 2D.
6. **Hapus 2D (langkah terakhir, gerbang Bagus).** Setelah Bagus menyatakan uji pakai lulus: halaman area langsung
   menampilkan editor 3D tanpa tombol 2D/3D; komponen peta 2D, mode, kuas, dan `planImageUrl`/`areaApi.plan` di web
   dihapus. Endpoint server (`plan`, `plan.png`, `strokes`, sumber scan) TIDAK dihapus di spec ini; pembersihan server
   dilakukan terpisah setelah dicek tidak ada pemanggil di repo lain.

## 5. Urutan

1. Prasyarat: mesh-worker (PR #121) dan Task 7b tergabung; tanpa itu hanya v3 yang punya mesh dan unduhan 7,5 menit.
2. Irisan 1: POI buat, ganti nama, hapus, undo di 3D.
3. Irisan 2: uji rute dan simulasi di 3D.
4. Irisan 3: foto scan di 3D; halaman tanpa mesh menampilkan status mesh.
5. Uji pakai: Bagus menyunting satu area dari nol (POI, objek, bake, terbit, uji HP) hanya dengan editor 3D.
6. Irisan 4: hapus 2D (keputusan 6).

Setiap irisan satu PR kecil; 2D tetap berfungsi sampai irisan 4.

## 6. Bukan tujuan

Tidak mengubah lokalisasi, format `/navgraph`, aplikasi HP, atau cara bake. Tidak menyunting area tanpa mesh. Editor
tetap hanya untuk area yang sedang dilayani (`area_api._area`, 409 `area not served`); menyunting area yang belum
dilayani masuk spec terpisah (keputusan Bagus 30 Nov), karena penyelarasan dan pemandangan dibaca dari localizer yang
dimuat. Tidak
membuat UI untuk `edits`. Tidak mengubah aturan terbit; spec `2026-11-30-terbit-satu-pintu-design.md` (draf ditahan)
perlu ditulis ulang setelah spec ini disetujui, karena masalah dua tabnya hilang tetapi masalah pesan dan syarat
terbitnya tetap.

## 7. Pengujian

- `node --test`: perintah buat, ganti nama, hapus ruangan bisa di-undo dan di-redo dengan id server yang benar;
  interpolasi simulasi jalan (pindahan dari 2D) dengan kasus yang sama; konversi titik rute G ke kerangka tampilan
  `(x, z, -y)`.
- Browser: tiap irisan di area v3 (desktop dan 390 px): tambah POI, ganti nama ganda (pesan 409), hapus lalu undo,
  uji rute sampai tiba, rute tak terjangkau, foto scan muncul, area tanpa mesh menampilkan status.
- Tanpa tes server baru kecuali bila endpoint berubah (tidak direncanakan).

## 8. Diserahkan ke pembangun

Letak tombol mode di `Toolbar`, bentuk pin POI dan garis rute, teks persis (id dan en) mengikuti nada i18n yang ada.
