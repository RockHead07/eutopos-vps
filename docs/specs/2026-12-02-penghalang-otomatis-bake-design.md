# Editor 3D: penghalang otomatis pada bake area jalan (desain)

Status: disetujui Bagus 2 Des 2026. Implementasi berjalan: Task 1 selesai (belum di-commit), diagnosis (bagian 6) berikutnya. Rencana: `docs/plans/2026-12-02-penghalang-otomatis-bake.md`.

Latar: `docs/specs/2026-11-29-editor-3d-bake-walkable-design.md` (bake walkable dari mesh, terutama 6.3 urutan
bake), pekerja mesh otomatis (`docs/specs/2026-11-30-mesh-worker-otomatis-design.md`, sudah menyala di produksi 2 Des).
Ini proyek pertama dari empat proyek pematangan editor 3D yang disepakati 2 Des, berurutan: (1) penghalang otomatis,
(2) kontrol kamera ala Unity, (3) oklusi ujung ke ujung, (4) desain ulang UI. Tiga proyek lain punya desainnya sendiri.

## 1. Maksud dan alasan

Bagus menguji area jalan hasil bake dan menemukan jalur yang kadang menembus pilar. Grid area jalan itulah yang
diterbitkan ke aplikasi HP dan dipakai A* (`WalkableGrid.Plan` di eutopos-mobile), jadi pengguna bisa diarahkan
menembus pilar. Permintaan Bagus: objek yang tidak menyatu dengan lantai dianggap penghalang, seperti collider di Unity.

Sebabnya dari cara kerja Recast: Recast merasterisasi permukaan segitiga menjadi span voxel lalu memfilter berdasarkan
ruang kepala dan tinggi anak tangga ([recastnav.com](https://recastnav.com/md_Docs__1_Introducation.html)); Recast
tidak tahu mana benda padat. Mesh hasil scan berupa cangkang yang bisa berlubang, sehingga sel di celah cangkang atau
di dalam pilar dapat lolos sebagai area jalan. Unity tampak benar karena geometrinya buatan tangan dan tertutup, dan
collider-nya volume sederhana ([Unity, Building a NavMesh](https://docs.unity3d.com/2021.3/Documentation/Manual/nav-BuildingNavMesh.html)).

## 2. Tujuan, bukan tujuan, anti-tujuan

Tujuan:
- Sel yang di atasnya ada geometri mesh pada rentang tinggi badan tidak menjadi area jalan, tanpa kerja manual.
- Celah kecil di cangkang pilar dan rongga kecil di dalamnya tertutup.
- Jarak aman radius agen tetap berlaku di sekitar penghalang otomatis, sama seperti penghalang lain.
- Penyebab per pilar di data v3 dibuktikan dulu sebelum aturan dipasang (bagian 6).

Bukan tujuan:
- Proksi padat 3D (voksel tertutup) sebagai masukan Recast. Dicatat sebagai jalan lanjutan bila hasil uji menunjukkan
  aturan ini belum cukup.
- Perubahan aplikasi HP atau format terbitan. HP tetap membaca grid walkable yang diterbitkan.
- Area multilantai, tangga, dan ramp ke lantai lain. Area tetap satu lantai (keputusan 5 desain 29 Nov).
- Oklusi, kontrol kamera, dan tampilan UI (proyek terpisah).

Anti-tujuan (gagal walau secara teknis jalan):
- Pintu, lorong sempit yang sah (lebar sekitar 0,8 m ke atas), atau ruangan kecil yang berpintu ikut tertutup.
- Perubahan diam-diam: Bagus tidak bisa melihat sel mana yang ditutup aturan otomatis dan kenapa.
- Bake menjadi lambat sampai mengganggu penyuntingan (lihat batas waktu di bagian 4).

## 3. Pendekatan yang dipertimbangkan

| Pendekatan | Untung | Rugi |
|---|---|---|
| **A. Proyeksi rentang tinggi ke grid okupansi (dipilih)**: geometri pada rentang tinggi badan diproyeksikan ke grid 2D sebagai penghalang, lalu celah ditutup dan rongga kecil diisi | Praktik standar robot navigasi di gedung hasil scan: OctoMap menerbitkan `projected_map` dari sel terisi pada `occupancy_min_z` sampai `occupancy_max_z` ([octomap_server](https://wiki.ros.org/octomap_server), [sumber](https://docs.ros.org/en/api/octomap_server/html/OctomapServer_8cpp_source.html)). Masuk ke pipeline bake sekarang, murni TypeScript, bisa dites | Tidak menolong bila geometri pilar memang hilang dari mesh (bukan sekadar bolong kecil) |
| B. Proksi padat 3D | Paling kokoh, setara collider padat | Berat di browser, rumit, perlu pengisian volume 3D |
| C. Hanya kotak `obstacle` manual (sudah ada) | Sudah jalan | Tidak skala ke setiap pilar di setiap gedung |

Bagus memilih A pada 2 Des, dilengkapi empat hal: diagnosis lebih dulu, penandaan berdasarkan tumpang tindih (bukan
titik tengah), penutupan celah, dan volume manual tetap tersedia. Catatan dari laporan pengguna OctoMap: sel yang hanya
menyerempet rentang tinggi tetapi titik tengahnya di luar dihitung kosong
([ROS Answers](https://answers.ros.org/question/297045/multiple-projected-maps-from-octomap-server-with-different-heights/));
karena itu desain ini menandai berdasarkan tumpang tindih.

## 4. Kondisi sekarang dan batasan

- Bake berjalan di browser (Web Worker) dengan `@recast-navigation/core` 0.44.0, `web/lib/navbake/bake.ts`. Urutan:
  buang segitiga dalam `ignore`, taksir `floorZ`, gabung segitiga mesh dan Plane `walkable`, rasterisasi, filter low
  hanging, ledge, dan low height, `buildCompactHeightfield`, tandai kotak `obstacle` dan `no_walk` sebagai area null,
  erosi radius agen, lalu baca lapisan lantai `[floorZ - ch, floorZ + step + ch]`.
- Parameter default (`server/db.py` `AreaNav`): radius agen 0,2 m, tinggi agen 1,8 m, anak tangga 0,10 m, kemiringan
  15 derajat, tinggi sel 0,05 m. Ukuran sel grid 0,10 m (0,20 m untuk area besar, `server/walkable.py`).
- Geometri grid (`origin`, `cell_m`, `width`, `height`) datang dari server dan divalidasi saat simpan
  (`navmesh.validate_bake`); desain ini tidak mengubah dimensi grid.
- Data v3 lantai 10: mesh 458.184 segitiga, bake sekarang sekitar 0,5 sampai 0,6 detik di laptop.
- Batas waktu: tambahan waktu bake dari desain ini paling lama 1 detik pada mesh v3 di laptop pengembangan.

## 5. Desain

### 5.1 Masukan penghalang

Segitiga mesh yang tersisa setelah pembuangan `ignore` (langkah yang sudah ada). Segitiga Plane `walkable` tidak ikut.
Rentang tinggi badan: `zLo = floorZ + step_height_m + ch` sampai `zHi = floorZ + agent_height_m`. Bagian bawah dibuat
sedikit di atas anak tangga supaya lantai dan undakan rendah tidak dianggap penghalang; bagian atas sampai tinggi agen
supaya kusen pintu di atas tinggi badan tidak menutup pintu.

### 5.2 Rasterisasi konservatif

Sebuah sel ditandai penghalang bila ada segitiga yang (a) rentang z-nya beririsan dengan `[zLo, zHi]` dan (b) jejak XY
bagian segitiga di dalam rentang itu beririsan dengan sel. Irisan dihitung dari bentuk segitiga, bukan titik tengah
sel atau centroid segitiga. Cara memotong segitiga ke rentang z dan uji irisan segitiga dengan sel diserahkan ke
pembangun (bagian 9), asalkan konservatif: lebih baik menandai satu sel lebih daripada meloloskan dinding tipis.

### 5.3 Penutupan celah (closing)

Dilatasi lalu erosi pada mask penghalang dengan elemen bulat berjari-jari `CLOSE_M = 0,15 m` (dibulatkan ke sel).
Celah sampai sekitar 0,3 m di cangkang tertutup, sedangkan pintu dan lorong 0,8 m ke atas tetap terbuka. Konstanta,
bukan parameter area, sampai ada data yang menuntut lain.

### 5.4 Pengisian rongga kecil

Komponen terhubung (4 arah) dari sel bukan penghalang yang seluruh tepinya dibatasi penghalang, tidak menyentuh tepi
grid, dan luasnya kurang dari `ENCLOSED_MAX_M2 = 4 m²` diubah menjadi penghalang. Ini mengisi bagian dalam pilar dan
lemari. Ruangan yang berpintu tidak tertutup penuh, dan ruangan tertutup penuh di atas 4 m² tidak diubah.

### 5.5 Penerapan ke Recast

Sel penghalang otomatis dijadikan area null pada compact heightfield **sebelum** `erodeWalkableArea`, sehingga erosi
radius agen memberi jarak aman di sekeliling pilar persis seperti kotak `obstacle`. Sel yang berada di bawah Plane
`walkable` dikecualikan dari penghalang otomatis: Plane adalah keputusan eksplisit Bagus dan mengalahkan aturan otomatis.
Kotak `obstacle`, `no_walk`, dan `ignore` tetap bekerja seperti sekarang.

### 5.6 Keterlihatan

- `BakeOutput` menambah `obstacleCells: number` (jumlah sel penghalang otomatis setelah 5.3 dan 5.4) dan mask
  penghalang dalam encoding bit yang sama dengan grid walkable.
- Hierarchy editor menambah lapisan "Penghalang (otomatis)" di bawah "Walkable (automatic)", digambar seperti lapisan
  walkable dengan warna penghalang yang sudah dipakai kotak `obstacle`, dengan tombol mata.
- Baris status bake menambah jumlah sel penghalang, misalnya `… · 1.234 sel penghalang`.
- Mask tidak dikirim ke server dan tidak diterbitkan; yang diterbitkan tetap grid walkable hasil akhir.
- String `recastVersion` yang disimpan bersama bake mendapat akhiran versi aturan, misalnya `0.44.0+penghalang1`,
  supaya baris `nav_bake` menunjukkan aturan mana yang menghasilkannya. Server hanya mensyaratkan string tidak kosong
  (`server/nav_api.py`), jadi tanpa perubahan server. Keputusan Claude.

### 5.7 Peluncuran

Server tidak berubah dan status "Bake draft" tidak memperhitungkan versi aturan, jadi grid yang sudah terbit tetap
grid lama sampai diterbitkan ulang. Setelah merge dan deploy, Bagus membuka editor area v3 dan menekan **Publish…**;
baru setelah itu aplikasi HP memakai grid dengan penghalang otomatis. Keputusan Claude: tidak menambah logika "usang
karena versi aturan" di server, karena hanya ada satu area aktif dan terbit ulang manual cukup.

## 6. Diagnosis lebih dulu (gerbang)

Sebelum 5.2 sampai 5.5 dibangun, buktikan penyebab pada data v3 (`testing-lantai-10-v3`, mesh `0000b8eb...`):
1. Hitung mask 5.1 dan 5.2 dari mesh v3 dan bandingkan dengan grid walkable hasil bake sekarang: sel yang walkable
   padahal di atasnya ada geometri setinggi badan.
2. Kelompokkan sel itu menjadi kluster, beri koordinat G, dan buat gambar tampak atas (mesh, walkable, kluster).
3. Untuk setiap kluster pilar yang terlihat, golongkan penyebabnya: cangkang bercelah, bagian dalam berongga, atau
   **sisi pilar hilang dari mesh** (misalnya terbuang oleh pembersihan membran atau tidak terekonstruksi).

Keputusan gerbang:
- Bila sebagian besar kluster bercelah atau berongga: lanjut dengan desain ini.
- Bila sebagian besar sisi pilar hilang dari mesh: hentikan, kembali ke Bagus. Penghalang lalu perlu diturunkan dari
  titik dense di pekerja mesh (server), yang mengubah lingkup desain.

Data diagnosis diambil baca-saja dari produksi lewat SSH: `mesh.glb` v3 dari folder versi dan daftar objek navigasi
area dari database (dengan `default_transaction_read_only`). Bake dijalankan ulang di Node dengan modul yang sama dengan
editor. Kluster ditandai di gambar dengan nomor, dan **Bagus mengonfirmasi** kluster mana yang memang pilar dan di mana
ia melihat jalur menembus pilar, karena hanya ia yang tahu kondisi lapangan. Hasil diagnosis dicatat di dokumen ini
(bagian baru) sebelum implementasi.

## 7. Pengujian

Uji unit (`node --test`, data sintetis, gaya `web/lib/navbake/bake.test.ts`):
- Pilar berongga (cangkang empat dinding 0,6 x 0,6 m, tanpa tutup): cangkang dan bagian dalam tidak walkable, dan
  sel sejauh radius agen di sekelilingnya juga tidak.
- Pilar dengan celah 0,1 m di satu sisi: tetap tertutup oleh closing.
- Pintu 0,9 m di dinding: tetap walkable melewati pintu.
- Kusen di atas tinggi agen (balok 2,0 m di atas lantai): sel di bawahnya tetap walkable.
- Undakan setinggi anak tangga: tidak menjadi penghalang.
- Ruangan 5 x 5 m tertutup penuh: tidak diisi; lemari 0,5 x 1 m tertutup: diisi.
- Plane `walkable` di atas area yang terkena aturan otomatis: walkable.
- Segitiga yang hanya menyerempet rentang tinggi dengan titik tengah di luarnya: tetap menandai sel.
- Tes yang sudah ada di `bake.test.ts` tetap lulus tanpa diubah.

Uji pada data nyata:
- Bake v3 sebelum dan sesudah: jumlah sel walkable, jumlah sel penghalang, daftar Problems (pulau), dan gambar tampak
  atas kluster dari bagian 6 tidak lagi walkable.
- Waktu bake v3 di laptop: tambahan paling lama 1 detik.
- Uji rute di editor melintasi pilar-pilar yang ditemukan diagnosis.
- Uji lapangan di lantai 10 dengan aplikasi HP setelah terbit.

## 8. Risiko

1. Sisi pilar hilang dari mesh: aturan tidak bisa menandai yang tidak ada. Ditangani gerbang bagian 6.
2. Benda rendah yang sah di rentang tinggi badan (pot, meja resepsionis) ikut menjadi penghalang. Itu benar secara
   navigasi; bila keliru, Bagus memakai kotak `ignore` atau Plane `walkable`.
3. Serpihan mesh melayang (noise rekonstruksi) menjadi penghalang palsu. Diatasi dengan kotak `ignore`; bila banyak,
   diagnosis akan menunjukkannya dan ambang ukuran serpihan dibahas ulang.
4. Closing menutup celah sah yang sangat sempit (di bawah sekitar 0,3 m). Celah selebar itu tidak bisa dilewati orang.

## 9. Yang diserahkan ke pembangun

- Cara memotong segitiga ke rentang z dan menguji irisannya dengan sel (misalnya potong poligon lalu rasterisasi
  konservatif), asalkan memenuhi 5.2 dan tes "menyerempet".
- Cara menandai area null per sel di compact heightfield (akses langsung area span bila tersedia di binding, atau
  `markConvexPolyArea` per kotak sel), asalkan sebelum erosi dan dalam batas waktu bagian 4.
- Struktur kode di `web/lib/navbake/` (fungsi murni yang bisa dites tanpa Recast untuk 5.2 sampai 5.4).
- Alat diagnosis bagian 6: skrip sekali pakai di luar build produksi, keluarannya gambar dan tabel kluster.

## 10. Catatan pemeriksaan desain

Pemeriksa segar (subagen) gagal karena kuota mingguan habis sampai 6 Des 04.00 WIB; pemeriksaan sebagai pembangun
dilakukan Claude sendiri (lebih lemah daripada pembaca segar). Celah yang diputuskan Claude: sumber data dan konfirmasi
Bagus pada diagnosis (bagian 6), akhiran versi aturan di `recastVersion` (5.6), dan peluncuran lewat terbit ulang manual
(5.7). Celah yang diputuskan pembangun tetap di bagian 9.
