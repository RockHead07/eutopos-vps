# Riset Immersal Mapper dan mesh GLB dari Android

## Temuan

Immersal menyatakan bahwa textured mesh Mapper 2.0 tersedia dari **Manual Mode**. Ponsel menyimpan foto individual, lalu mengirimkannya ke server untuk konstruksi. Real-Time Mode menampilkan point cloud selama pemindaian. Jadi perbandingan yang tepat dengan GLB Eutopos adalah keluaran server dari capture foto manual, dengan asal aset pembanding yang diketahui. [Halaman produk Immersal Mapper](https://immersal.com/app) · [Dokumentasi Mapper 2.0](https://developers.immersal.com/docs/mapsmapping/howtomap/mapper-2.0/)

API publik menerima gambar dan metadata pose, intrinsik, dan sesi tracking. Dokumentasi `captureb64` mendeskripsikan gambar PNG grayscale atau RGB dan tidak mencantumkan depth map. `construct` meminta pekerjaan server. `preservePoses` adalah opsi dengan default API false, sedangkan `dense` mengendalikan pembuatan model dense. Developer Portal membedakan peta lokalisasi `.bytes`, sparse PLY, dense PLY berwarna verteks, dan textured GLB. Tahapan internal densifikasi, meshing, dan pemilihan tekstur Immersal belum teridentifikasi dari sumber publik yang diperiksa. [REST API](https://developers.immersal.com/docs/rest-api/#capture-image-binary) · [Source SDK pada commit yang diperiksa](https://github.com/immersal/imdk-unity/blob/fba192e7523475c2b444fb4fb4e6d1c1ad2dfda4/Runtime/Scripts/REST/REST.cs) · [Pengaturan dense](https://developers.immersal.com/docs/mapsmapping/advanced/mapoptimizationandcustomization/) · [Keluaran Developer Portal](https://developers.immersal.com/docs/mapsmapping/developerportal/)

Dokumentasi Mapper lama menyebut unggahan RGB menghasilkan tekstur berwarna. Ini bukti hubungan warna input dan keluaran pada versi tersebut. Parameter kualitas, resolusi, aturan pemicu, dan pemilihan frame APK Mapper 2.0 masih belum terukur. Immersal juga mendokumentasikan jalur yang memakai model dari Polycam, 360°, atau LiDAR dengan opsi dense dimatikan, sehingga provenance GLB yang dipakai sebagai pembanding penting. [Mapper lama](https://developers.immersal.com/docs/mapsmapping/howtomap/immersal-mapper/) · [Jalur Polycam](https://developers.immersal.com/docs/mapsmapping/advanced/polycam-pipeline/) · [Pengaturan dense](https://developers.immersal.com/docs/mapsmapping/advanced/mapoptimizationandcustomization/)

## Pemeriksaan REA dan batas bukti

REA CLI 6.9.0 terpasang dan dapat dijalankan. Sesi ini tidak mengekspos REA MCP. Saya menjalankan `rea inspect-artifact` terhadap arsip Android `nativebindings.aar` dari repo resmi pada ref `fba192e7523475c2b444fb4fb4e6d1c1ad2dfda4`. Git blob cocok dengan pohon SDK. REA mengenali ZIP dan menginventarisasi `AndroidManifest.xml` dan `classes.jar`. Analisis ini memeriksa satu arsip SDK Android. Algoritme cloud berada di luar cakupan artefak itu. Percobaan terhadap APK Eutopos dengan `inspect-android-package` menghasilkan `capability_unavailable` karena provider membutuhkan JAR JADX headless MCP yang belum dikonfigurasi. [Artefak SDK resmi](https://github.com/immersal/imdk-unity/blob/fba192e7523475c2b444fb4fb4e6d1c1ad2dfda4/Runtime/Plugins/Android/nativebindings.aar)

~~~text
git blob  0d3ffd500cbc8ad2afd6f7deb575f9bc49d75085
SHA-256   2c5ce20daafe36cc7a957ec9406421775a977746dfebf1ce6d2c372d357c61cd
REA       ev_ea8c4bda4a17c4e5ab1b4637c1b4a7fcd5893357f90c8da845d5b338bed7dd14
provider  rea-artifact-graph
~~~

Bukti kontrak capture dan konstruksi berasal dari dokumentasi dan source SDK, terpisah dari hasil inventaris REA.

## Mengapa GLB Eutopos terfragmentasi

| Temuan | Bukti dan arti |
| --- | --- |
| Capture Android beresolusi cukup untuk pembanding awal | `configs.json` sesi P1–P2 mencatat pilihan 1920 × 1080 pada 30 fps. Seluruh 123 catatan foto mencatat ukuran tegak 1080 × 1920. `FrameCapture` menyimpan JPEG kualitas 90 dan intrinsik yang diputar mengikuti citra. Efek kompresi dan selisih resolusi dengan Mapper 2.0 belum diuji. |
| SfM menemukan struktur yang cukup untuk mendaftarkan kamera | Masukan dense 10c memuat 116 pose kamera terdaftar dan 5.942 titik sparse. Jumlah kamera terdaftar tidak mengukur cakupan permukaan lantai dan dinding. |
| Bukti terkuat ada di tahap geometric stereo | Depth geometric yang benar-benar dipakai untuk fusion kehilangan 90,58% piksel dalam agregat. Depth photometric mencatat 0,032% piksel hilang, tetapi angka itu tidak menunjukkan bahwa estimasinya lolos konsistensi antarpandangan. Fusion menghasilkan 347.214 titik. |
| Geometri dan tampilan diverifikasi terpisah | GLB final berisi 289.998 segitiga, satu node, atribut POSITION dan COLOR_0, serta nol tekstur dan nol citra. Komponen terbesar sekitar 69,1%. Warna per verteks hanya mewarnai geometri yang tersisa. UV dan atlas foto bisa menambah detail visual pada permukaan yang sudah ada. |

[Sesi Android dan hasil SfM](D:/spike-lapangan/capture-p1-p2-terpandu-20261121/HASIL-BUILD-P1-P2.md) · [Metrik dense 10c](D:/spike-lapangan/riset-immersal-mesh/dense-spike-10c/metrics.json) · [GLB yang diperiksa](D:/spike-lapangan/riset-immersal-mesh/dense-spike-10c/mesh_dense_spike_10c.glb) · [Handoff mesh, bagian 9](D:/Dev/Projects/eutopos-vps/docs/mesh-spike-2026-11.md)

**Diagnosis.** Output menunjukkan masalah cakupan depth sebelum ekspor. Permukaan polos dan reflektif serta variasi sudut dan baseline yang kurang membantu adalah dugaan yang didukung perilaku MVS dan pedoman capture, dengan penyebab per permukaan belum diukur. COLMAP mendokumentasikan bahwa Poisson rentan terhadap lubang dan outlier pada point cloud. Tahap 10c memakai Poisson dan belum menjalankan Delaunay. Tekstur bisa menambah detail dan membuat permukaan relatif kasar lebih terbaca, dengan akurasi permukaan tetap diperiksa sebagai metrik terpisah. [Panduan pemetaan Immersal](https://developers.immersal.com/docs/mapsmapping/howtomap/) · [FAQ mesh COLMAP](https://colmap.github.io/faq.html#surface-mesh-reconstruction) · [Tutorial dense COLMAP](https://colmap.github.io/tutorial.html#dense-reconstruction)

Kemampuan Android menyediakan pose ARCore membantu registrasi dan skala. Raw Depth adalah sumber tambahan dengan peta confidence dan cakupan sendiri. Android sebagai platform, mode manual, dan format GLB masing-masing tidak mengukur kualitas depth atau kelayakan editor. [ARCore Raw Depth](https://developers.google.com/ar/develop/java/depth/raw-depth)

## Eksperimen pembeda

1. Pilih satu ruas yang bisa diukur dan memiliki dinding bertekstur, dinding polos, lantai, serta satu pintu. Gunakan satu Android dan pencahayaan yang sama. Pada pass manual, bidik bidang yang sama dari setidaknya tiga posisi yang bergeser, dengan overlap sekitar sepertiga sampai setengah. Untuk lorong, pastikan sudut, dinding, pintu, dan lantai masing-masing mendapat cakupan. Eutopos Capture sudah punya rana manual, sehingga hipotesis coverage dapat diuji sebelum mengubah aplikasi. [Panduan overlap dan parallax](https://developers.immersal.com/docs/mapsmapping/howtomap/) · [Rana manual Eutopos](D:/wt/capture-design/Assets/Eutopos/Capture/CaptureController.cs)
2. Untuk membedakan pengaruh pipeline, jalankan **set gambar RGB dan metadata yang sama** di kedua pipeline bila akses dan pengiriman data disetujui. Simpan identitas foto, intrinsics, dan pose yang dikirim. Validasi reproyeksi sebelum memakai konversi pose Unity ke format vendor. Dokumentasi Custom Images dan REST memakai istilah berbeda untuk tata letak matriks, sehingga pakai contoh yang terverifikasi dan uji sumbu sebelum membandingkan hasil. Perbandingan memakai dua aplikasi dan dua lintasan yang berbeda hanya menguji gabungan app, capture, dan backend. [Custom Images](https://developers.immersal.com/docs/mapsmapping/advanced/custom-images/) · [REST capture](https://developers.immersal.com/docs/rest-api/#capture-image-binary)
3. Bandingkan Eutopos dan Immersal dalam clay render dengan kamera, crop, skala, dan pose pandang yang sama, lalu bandingkan render dengan tekstur masing-masing. Ukur cakupan geometric depth per kelas permukaan, kesinambungan lantai dan dinding, dan galat ke titik ukur. Untuk editor, periksa apakah POI bisa di-snap ke lantai dan pintu yang benar. Tetapkan kriteria sebelum melihat keluaran.
4. Percobaan paling murah di pipeline lokal adalah memakai dataset yang sudah ada untuk membedakan coverage sebelum dan sesudah filter geometric, lalu menilai titik hasil fusion pada daerah lantai dan dinding. Bila coverage sudah cukup, coba mesher alternatif dan texture atlas sebagai dua perubahan terpisah. Bila dua tahap memberikan permukaan yang masih berlubang, uji pass manual satu ruas sebagai perubahan input berikutnya. [Pilihan dan trade-off COLMAP](https://colmap.github.io/faq.html)

Kesimpulan saat ini berlaku pada dataset dan konfigurasi Eutopos yang diuji. Immersal menyediakan jalur Android ke textured GLB yang terdokumentasi. Besarnya kontribusi protokol foto, pemrosesan depth, meshing, dan texturing pada perbedaan hasil masih perlu pembanding dengan input yang sama.
