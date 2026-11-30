# Runbook: Uji pakai Editor 3D

Dasar: [spec Editor 3D](specs/2026-11-29-editor-3d-bake-walkable-design.md) bagian 1, 2, 8, dan 9, serta
[Task 10](plans/2026-11-29-editor-3d-bake-walkable.md#task-10-protokol-uji-pakai).

**Keluaran tiap sesi:** empat hasil tugas, lembar waktu dan kesalahan, satu skor SUS bila lengkap, dan catatan
debrief. Simpan data sesi di luar repo.

## 1. Tujuan dan peserta

Ukur apakah developer yang biasa memakai Unity dan yang belum familiar dengan Unity dapat menyunting area jalan,
memperbaiki POI, dan menerbitkan hasil tanpa bantuan. Catat waktu, kesalahan, dan bagian yang membingungkan. Pemilik
editor memakai hasil ini untuk menilai kapan editor 2D boleh dipensiunkan. Keputusan itu diambil setelah meninjau
bukti dari kedua kelompok dan masalah yang masih menghalangi tugas inti.

- [ ] Rekrut **3 sampai 5 developer**, minimal satu yang terbiasa Unity dan satu yang tidak. Gunakan kode **P1**
  sampai **P5**. Catat pengalaman Unity secara singkat.
- [ ] Minta persetujuan lisan untuk mengikuti sesi, lalu minta persetujuan terpisah untuk rekaman layar. Peserta
  boleh menolak rekaman atau berhenti kapan saja.
- [ ] Simpan lembar catat, kutipan tanpa identitas, dan rekaman di folder terbatas di luar repo. Hindari nama,
  wajah, akun pribadi, dan notifikasi di rekaman. Bila rekaman ditolak, gunakan catatan fasilitator.

## 2. H-1 dan sebelum tiap peserta

### H-1

- [ ] Pastikan tersedia mesh T640 12b dan `camera-models.json`. Gunakan pasangan aset yang sama untuk semua sesi.
- [ ] Siapkan laptop pada daya listrik, Chrome dengan WebGL, mouse dengan roda, dan zoom halaman 100%. Pakai ukuran
  jendela yang sama untuk semua peserta. Catat ukuran viewport dan versi Chrome. Matikan notifikasi dan tutup
  tab yang memuat data pribadi.
- [ ] Siapkan stopwatch, lembar catat, dan Tabel II SUS. Untuk T2 dan T3, tampilkan Top dengan bingkai seluruh mesh
  pada awal tugas. Siapkan gambar penunjuk dari pilot untuk memastikan lokasi yang ditunjuk konsisten.
- [ ] Setel jalur sekali per terminal (sesuaikan dengan mesin fasilitator), lalu build. Jika build gagal, catat output
  sebelum menjadwalkan sesi.

```powershell
$repo = 'D:/wt/editor-3d-bake'                                   # checkout cabang editor 3D
$venv = 'D:/Dev/Projects/eutopos-vps/.venv/Scripts'              # venv Python repo
$mesh = 'D:/spike-lapangan/mesh-spike-12b/T640.glb'              # mesh 12b (di luar repo)
$cams = 'D:/spike-lapangan/mesh-spike-12/camera-models.json'    # pusat kamera (di luar repo)
Set-Location "$repo/web"
npm run build
```

### Mulai satu sesi

Terminal A. Buat path baru untuk setiap peserta. Ganti `P1` sesuai kode peserta atau pakai `PILOT` untuk pilot.
Catat path yang dicetak sebagai `Data lokal`.

```powershell
Set-Location $repo
$env:PATH = "$venv;C:\Program Files\Git\usr\bin;" + $env:PATH
$participant = 'P1'
$sessionName = 'eutopos-uji-editor3d-' + $participant + '-' + [guid]::NewGuid().ToString('N')
$data = Join-Path ([IO.Path]::GetTempPath()) $sessionName
python -m spike.editor_dev_server --mesh $mesh --cameras $cams --data $data
```

Terminal B. Jalankan satu kali setelah server melaporkan siap. Koordinat memakai kerangka gedung G dalam meter.
Nama ruangan adalah label skenario. Objek zona dan penghalang dibuat oleh peserta selama tugas.

```powershell
$base = 'http://127.0.0.1:8765/api/areas/floor10-dev'
$lobby = @{ name = 'Lobi'; x = -19; y = 1 } | ConvertTo-Json -Compress
$radiology = @{ name = 'Radiologi'; x = -21; y = 7 } | ConvertTo-Json -Compress
Invoke-RestMethod -Method Post -Uri "$base/rooms" -ContentType 'application/json' -Body $lobby
Invoke-RestMethod -Method Post -Uri "$base/rooms" -ContentType 'application/json' -Body $radiology

$settings = Invoke-RestMethod -Uri "$base/nav-settings"
$switch = @{ revision = $settings.revision; source = 'mesh' } | ConvertTo-Json -Compress
Invoke-RestMethod -Method Patch -Uri "$base/nav-settings" -ContentType 'application/json' -Body $switch
```

- [ ] Buka [area uji lokal](http://127.0.0.1:8765/area/?id=floor10-dev), pilih 3D, tunggu status bake dan panel
  Masalah siap. Pastikan ada dua POI, nol objek, dan Radiologi berjarak sekitar 2,3 m serta terputus.
- [ ] Pastikan `GET /nav-published` mengembalikan `walkable: null` dan `published_at: null`. Mulai dari Iso dengan
  pilihan kosong. Peserta melanjutkan T1 sampai T4 di sesi yang sama.

### Reset sebelum peserta berikutnya

Tutup tab, hentikan server dengan `Ctrl+C`, lalu hapus hanya folder data uji milik sesi itu. Gunakan `$data`
yang sama di Terminal A. Catatan dan rekaman tetap disimpan di folder terpisah.

```powershell
$expected = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) $sessionName))
$resolved = (Resolve-Path -LiteralPath $data).ProviderPath
if ($resolved -ne $expected -or $sessionName -notmatch '^eutopos-uji-editor3d-(P[1-5]|PILOT)-[a-f0-9]{32}$') {
  throw 'Folder ini bukan folder data uji yang dibuat untuk sesi ini.'
}
Remove-Item -LiteralPath $resolved -Recurse
```

## 3. Skrip fasilitator

Bacakan sebelum membuka tugas.

> Kami sedang menguji editor ini. Ceritakan dengan suara keras apa yang Anda cari, apa yang Anda perkirakan akan
> terjadi, dan apa yang membingungkan. Anda boleh berhenti kapan saja. Kami mencatat tindakan dan waktu dengan
> kode peserta. Apakah Anda setuju mengikuti sesi?
>
> Apakah Anda juga setuju jika layar direkam? Anda tetap bisa ikut walau memilih tanpa rekaman.
>
> Saya akan membacakan satu tugas setiap kali. Kerjakan dengan cara yang menurut Anda masuk akal. Bilang
> “selesai” ketika Anda merasa hasilnya sesuai.

- Bacakan instruksi tugas tanpa menyebut nama tombol, preset, atau pintasan. Untuk lokasi yang ditunjuk, arahkan
  kursor ke lokasi yang sama sebelum selesai membacakan instruksi dan kembalikan kendali ke peserta.
- Gunakan Top pada awal T2 dan T3 meski peserta mengubah kamera pada tugas sebelumnya. Biarkan edit sebelumnya
  tersimpan. Setelah waktu mulai, peserta bebas mengubah tampilan.
- Mulai stopwatch setelah instruksi selesai dibacakan. Hentikan saat peserta menyatakan selesai atau menyerah.
  Verifikasi hasil setelah waktu berhenti. Bila menyatakan selesai tetapi kriteria belum terpenuhi, catat gagal.
- Saat peserta diam, gunakan prompt netral seperti “Apa yang sedang Anda pikirkan?” Beri petunjuk tindakan hanya
  setelah peserta macet **lebih dari 3 menit**. Catat waktu dan petunjuk persisnya. Jika tugas gagal dan perubahan
  menghalangi tugas berikutnya, pulihkan kondisi minimum di luar pengukuran dan catat tindakannya.

## 4. Tugas

Yang dibacakan ada di kolom kedua. Lokasi dan verifikasi hanya untuk fasilitator.

| Tugas | Bacakan | Lokasi dan verifikasi fasilitator |
|---|---|---|
| T1 | “Ruangan Radiologi tidak bisa dijangkau. Buat supaya rute bisa sampai ke sana.” | Terima tambalan lantai atau pemindahan POI bila semua isu Radiologi hilang dari panel Masalah. Titik lobi `(-21, 3)` adalah salah satu tujuan POI yang dapat diterima. |
| T2 | “Lorong ini khusus staf. Pastikan rute pengunjung tidak lewat sini.” | Tunjuk bagian sempit di sayap kanan atas pada tampilan Top, pusat `(-10, 10)`. Benar bila lapisan biru hilang pada potongan lorong. Cek lokasi dan jumlah sel, karena perubahan jumlah global saja belum membuktikan lorong yang benar tertutup. |
| T3 | “Bayangkan ada meja di sini. Cegah rute pengunjung melewati ruang di depannya.” | Tunjuk bidang biru sedikit ke kanan atas pin Lobi pada Top, sekitar `(-18,5; 1,8)` m. Benar bila ada penghalang fisik dan lapisan biru hilang di tapaknya, sementara akses Lobi ke Radiologi tetap terbuka. |
| T4 | “Terbitkan hasilnya.” | Dialog dikonfirmasi dan UI menampilkan waktu terbit. Cek `GET /nav-published` berisi grid dan waktu terbit. Untuk skenario baru, dialog menampilkan “Terbit pertama”. |

## 5. Lembar catat peserta

Kode: ______ | Unity (terbiasa/belum): ______ | Chrome dan viewport: ______ | Persetujuan sesi: ______ |
Persetujuan rekaman: ______

| Tugas | Hasil (tanpa bantuan / dengan bantuan / gagal) | Waktu (detik) | Jumlah Undo | Salah preset atau peran (jumlah dan detail) | Titik bingung atau kutipan singkat | Bantuan dan bukti hasil |
|---|---|---:|---:|---|---|---|
| T1 | | | | | | |
| T2 | | | | | | |
| T3 | | | | | | |
| T4 | | | | | | |

Waktu pada tugas gagal adalah waktu sampai menyerah atau menyatakan selesai dengan hasil salah. Catat gangguan
teknis, tugas yang tidak dicoba, serta pemulihan di luar stopwatch secara terpisah.

## 6. Kuesioner dan debrief

Setelah keempat tugas, berikan SUS **sebelum** membahas hasil atau memberi umpan balik. Minta peserta membaca
**sepuluh pernyataan berbahasa Indonesia dengan urutan dan redaksi persis dari Tabel II** dan mengisi satu angka per
butir di bawah. Contoh petikan: “Saya berpikir akan menggunakan sistem ini lagi.” dan “Saya merasa sistem ini
rumit untuk digunakan.” Ambil redaksi lengkap dari Tabel II paper resmi lewat DOI di bawah (IEEE Xplore; pakai akses
perpustakaan kampus bila berbayar) dan cetak untuk peserta. Jangan menyimpan salinan PDF paper di repo.

Adaptasi Bahasa Indonesia oleh Sharfina dan Santoso, ICACSIS 2016, diperiksa dari paper dan metadata DOI. Studi
melaporkan uji keterpahaman pada 10 responden dan uji konsistensi internal pada 108 mahasiswa dengan
Cronbach’s alpha 0,841. Angka tersebut berasal dari studi adaptasi, sementara sesi ini mengukur penggunaan editor.
[Paper dan DOI](https://doi.org/10.1109/ICACSIS.2016.7872776) ·
[Metadata Crossref](https://api.crossref.org/works/10.1109/ICACSIS.2016.7872776)

Skala: **1** sangat tidak setuju, **2** tidak setuju, **3** netral, **4** setuju, **5** sangat setuju. Bila peserta
merasa tidak dapat menjawab suatu pernyataan, instrumen asli mengarahkan ke titik tengah. Jika ada butir yang tetap
kosong, tandai kuesioner tidak lengkap.

| Butir Tabel II | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Jawaban peserta (1 sampai 5) | | | | | | | | | | |
| Kontribusi (0 sampai 4) | | | | | | | | | | |

Hitung kontribusi ganjil `jawaban - 1` dan genap `5 - jawaban`. Jumlahkan kontribusi dan kalikan **2,5**.
Skor SUS berada pada rentang **0 sampai 100** dan dilaporkan sebagai skor, bukan persentase.
Metode penilaian: Brooke, J. (1996). SUS: A "quick and dirty" usability scale. Dalam P. W. Jordan dkk. (Ed.),
*Usability Evaluation in Industry* (hlm. 189-194). Taylor & Francis.

Setelah SUS, tanyakan:

1. Bagian mana yang paling membingungkan? Apa yang Anda harapkan terjadi saat itu?
2. Bagian mana yang paling membantu Anda menyelesaikan tugas?
3. Apa yang hilang dibanding Unity atau alat lain yang pernah Anda pakai?

## 7. Analisis setelah semua sesi

Hitung tingkat selesai sebagai `(tanpa bantuan + dengan bantuan) / jumlah yang mencoba`. Laporkan juga tingkat
selesai tanpa bantuan dengan penyebut yang sama. Median waktu memakai percobaan sukses dan dipisah menurut bantuan.
Laporkan jumlah percobaan yang dipakai. Jika suatu kategori tidak punya percobaan sukses, isi `tidak ada`. Keluarkan
pilot dari ringkasan peserta.

| Tugas | Mencoba | Tanpa bantuan | Dengan bantuan | Gagal | Tingkat selesai / tanpa bantuan | Median detik tanpa bantuan (n) | Median detik dengan bantuan (n) |
|---|---:|---:|---:|---:|---|---|---|
| T1 | | | | | | | |
| T2 | | | | | | | |
| T3 | | | | | | | |
| T4 | | | | | | | |

| Kode | Pengalaman Unity | Skor SUS (0 sampai 100) |
|---|---|---:|
| P1 | | |
| P2 | | |
| P3 | | |
| P4 | | |
| P5 | | |
| Rata-rata (isi jumlah kuesioner lengkap) | | |

Kelompokkan temuan menurut langkah, misalnya orientasi kamera, pemilihan dan placement, memahami hasil bake, atau
penerbitan. Pilih tingkat tertinggi yang cocok dengan dampak yang diamati.

| Tingkat | Aturan pemberian tingkat |
|---|---|
| Ringan | Ada keraguan atau satu kesalahan yang pulih sendiri tanpa mengubah hasil tugas. |
| Sedang | Aksi berulang, salah alur, atau bantuan diperlukan. Hasil akhirnya masih bisa diperbaiki. |
| Berat | Tugas inti terblokir, hasil salah dianggap selesai, atau perubahan/penerbitan yang keliru tidak bisa dipulihkan melalui alur sesi. |

| Kelompok dan masalah | Bukti atau kutipan anonim | Tugas dan jumlah peserta terdampak | Tingkat dan alasan |
|---|---|---|---|
| | | | |

Lingkup hasil: 3 sampai 5 peserta, satu area, satu mesh, dan server pengembangan lokal. Laporkan pola serta contoh
yang diamati sebagai temuan kualitatif dan angka deskriptif untuk sesi ini. Pisahkan perbedaan Unity dan non-Unity
yang teramati dari klaim umum. Penerimaan pengguna dan keputusan memensiunkan 2D memerlukan sesi peserta nyata.

## 8. Temuan pilot

Pilot 30 November 2026 menggunakan Chrome desktop headless pada viewport 1680 × 1170, T640 12b, dan SQLite
baru di server loopback. Aksi dilakukan lewat UI dengan otomasi browser. Stopwatch mulai setelah instruksi
simulasi ditampilkan dan berhenti saat kondisi selesai teramati. Durasi adalah acuan batas bawah operator yang
sudah mengenal editor. Durasi tersebut tidak mencakup pencarian solusi atau think-aloud pengguna baru.

| Tugas | Waktu (detik) | Hasil pilot |
|---|---:|---|
| T1 | 0,339 | POI dipindah dari G `(-21, 7)` ke `(-21, 3)` lewat Inspector. Isu jauh 2,3 m dan isu terputus hilang. Grid tetap 15.854 sel. Setelah terbit, API rute Lobi ke Radiologi menjawab `ok` dengan panjang 2,83 m. |
| T2 | 0,914 | Zona 2 × 2 m di sekitar G `(-9,98; 10,02)` menutup lorong. Sel walkable dalam tapaknya berubah dari 359 ke 0. Total turun dari 15.854 ke 15.386. |
| T3 | 0,896 | Penghalang 1 × 1 m di sekitar G `(-18,47; 1,83)` menutup area di depan meja simulasi. Sel walkable dalam tapaknya berubah dari 100 ke 0. Total turun ke 15.194. |
| T4 | 0,610 | Dialog menunjukkan “Terbit pertama”. `PUT /bake`, `POST /publish-graph`, dan `GET /nav-published` menjawab HTTP 200. Status draf Segar dan grid terbit sama dengan bake terakhir, 15.194 sel. |

**Penggantian T3.** Pemeriksaan 36 kombinasi posisi dan tinggi kotak Abaikan serpihan pada mesh ini menemukan
maksimal empat sel lokal tambahan. Pemeriksaan ini belum membuktikan ada serpihan melayang yang memblokir satu
jalan dan bahwa penghapusannya membuka jalan tersebut. T3 akhir memakai Penghalang di depan meja simulasi,
sesuai opsi tiket. Tidak ada objek tambahan yang disimpan saat pemeriksaan serpihan.

| Temuan pilot | Tingkat | Bukti dan implikasi |
|---|---|---|
| Pesan placement muncul di atas kanvas | Ringan | Pembukaan preset menambah satu baris petunjuk di atas viewport. Koordinat layar yang diambil sebelum placement perlu dicek ulang sebelum klik. |
| Nilai koordinat panjang terpotong di kolom Inspector | Ringan | Pada tangkapan layar T2 dan T3, beberapa digit nilai X/Y tidak seluruhnya terlihat di kolom sempit. Nilai lengkap bisa dibaca lewat fokus pada kolom atau catatan API fasilitator. |

Konsol pilot tidak mencatat galat. Tidak ada peserta manusia, skor SUS, atau rekaman peserta pada pilot.
Simpan bukti di luar repo. Berkas utama adalah `00-awal.png`, `01-t1-radiologi.png`,
`03-t2-lorong-staf.png`, `04-t3-penghalang.png`, dan `05-t4-terbit.png`. Berkas
`02-lorong-sebelum.png` dapat digunakan sebagai gambar penunjuk untuk T2 dan T3. Server pilot dihentikan
dan folder data pilot dihapus. Temuan dicatat tanpa perubahan kode.
