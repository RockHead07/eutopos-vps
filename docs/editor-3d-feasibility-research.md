# Riset: Kelayakan Editor Navigasi 3D Isometric di Dashboard Web

Riset untuk satu pertanyaan pemilik (Bagus): **apakah editor indoor navigation di dashboard bisa berbentuk 3D
dengan perspektif ala isometric** (bukan peta 2D tampak atas), untuk mengatur POI, area walkable, dan
pathfinding "ala NavMesh Unity", dengan latar 3D yang **bukan point cloud**.

**Cara verifikasi.** Kode eutopos dibaca dari `origin/main` (`9dbafa0`) lewat worktree `D:\wt\quick-align`
(`feat/quick-align`, `8582cd1`, isinya sama untuk berkas yang dirujuk); `main` lokal di repo utama tertinggal
dan belum memuat `SplatViewer.tsx`. API PlayCanvas dibaca langsung dari paket terpasang `playcanvas` **2.23.3**
(`build/playcanvas.d.ts`, `build/playcanvas.mjs`, `scripts/esm/camera-controls.mjs`) di
`D:\wt\building\web\node_modules`. Versi dan lisensi paket npm dicek ke `registry.npmjs.org`, lisensi repo ke
GitHub API. Dokumentasi vendor dibaca dari situs resmi. Kode Immersal dibaca dari `immersal/imdk-unity` commit
`fba192e`. Tanda ⚠️ berarti belum terverifikasi penuh. Tanggal pengecekan: 20 November 2026.

**Tiga label dipakai tegas:** **Fakta** (bersumber, ada URL atau path kode), **Inferensi** (tafsiran saya
dari fakta), **Rekomendasi** (usulan untuk eutopos).

## Ringkasan eksekutif

1. **Do-able, tanpa dependensi baru.** PlayCanvas 2.23.3 yang sudah terpasang punya semua bahan editor 3D:
   kamera orthographic (`PROJECTION_ORTHOGRAPHIC`, `orthoHeight`), gizmo transform dengan snap
   (`TranslateGizmo`, `snap`, `snapIncrement`), `ViewCube`, `Ray`/`Plane` untuk picking, dan `Picker` yang bisa
   mengambil titik dunia dari splat. Renderer splat-nya punya cabang khusus orthographic di kode sumber.
2. **"Isometric" di sini adalah tampilan, bukan model data baru.** Data editor sekarang (goresan walkable di
   grid 10 cm, ruangan sebagai titik x,y, graf rute) sudah berada di kerangka gedung G meter per lantai. Editor
   3D cukup memproyeksikan data itu ke bidang lantai z=0; kontrak `/navgraph` ke aplikasi mobile tidak perlu
   berubah (inferensi dari kode).
3. **Latar yang realistis: splat (sudah ada) dengan plafon dipotong, atau "cangkang" sederhana yang
   di-extrude dari batas walkable.** Mesh dari video sudah terbukti gagal di spike 5 sampai 8 November;
   bidang lantai berhasil (0,88 derajat), dinding tidak (90,8% panjang dinding palsu).
4. **Klik di 3D sebaiknya mengenai bidang lantai matematis, bukan splat.** Picking splat memang ada
   (`getWorldPointAsync`), tetapi geometri splat di area polos berisi lembaran palsu dekat kamera (temuan
   spike), jadi titik yang terambil bisa melayang. Ray ke bidang z=0 deterministik dan murah.
5. **"NavMesh ala Unity" sudah ada secara fungsi.** `server/walkable.py` adalah grid walkable yang dierosi
   radius agen 0,2 m lalu dicari dengan A* plus line-of-sight. Itu navmesh berbasis grid. Di 3D cukup
   ditampilkan sebagai lapisan biru di lantai seperti Unity.
6. **recast-navigation-js layak secara teknis** (MIT, WASM, ada paket `@recast-navigation/playcanvas` dengan
   peer `playcanvas ^2.0.0`, versi 0.44.0, 30 Oktober 2026), tetapi untuk satu lantai datar ia hanya
   menghitung ulang apa yang sudah dihasilkan grid. Nilai tambahnya baru nyata untuk tangga/ramp antar-lantai.
   Ini dependensi baru: butuh izin.
7. **Pola industri yang paling dekat dengan permintaan Bagus adalah 2.5D extrude**, bukan mesh foto: Mappedin
   (extruded walls, multi-floor stacked, node/path diedit di Maker, ada AutoPath), OpenIndoor (dinding
   di-extrude 3 m dari data OSM). MultiSet justru memakai mesh scan + NavMesh Unity, dan di web mereka
   menyuruh developer membuat navmesh di alat Recast secara manual.
8. **PlayCanvas `splat-transform` (MIT, 3.12.0) bisa membuat voxel dan collision mesh dari splat**, termasuk
   "carve" ruang yang bisa dilalui kapsul agen. Ini kandidat eksperimen, bukan jalur utama: ia mewarisi
   sampah geometri yang sama dengan spike mesh, dan butuh GPU.
9. **Opsi yang direkomendasikan: Opsi A** (tampilan 3D di PlayCanvas, data tetap 2D per lantai, latar splat
   terpotong plafon plus cangkang extrude), besarnya pekerjaan **sedang**. Recast (Opsi B) ditunda sampai ada
   kebutuhan multi-lantai yang nyata. Pindah ke three.js (Opsi C) tidak sepadan.
10. **Risiko terbesar bukan rendering, tetapi UX menggambar walkable di tampilan miring**: kuas di proyeksi
    miring mudah meleset. Mitigasinya mode "Top" orthographic satu klik untuk menggambar, mode isometric untuk
    memeriksa. Editor 2D yang sekarang sebaiknya tidak dihapus sampai editor 3D terbukti.

---

## 0. Kondisi eutopos sekarang (fakta dari kode)

| Bagian | Isi | Sumber |
|---|---|---|
| Penampil 3D | `SplatViewer.tsx` memuat `scene.sog` via `pc.Asset(..., "gsplat")`, kamera perspektif dengan `CameraControls` (pitch -90 sampai 90 derajat, zoom 0,2 sampai 150 m), `pc.ViewCube`, skrip `Grid` lantai | `web/components/SplatViewer.tsx` baris 19-32, 200-213, 339-365, 401-410, 504-509 |
| Konversi sumbu | Gedung (x kanan, y depan, z atas) ke PlayCanvas (x kanan, y atas, z belakang): `(vx, vy, vz) -> (vx, vz, -vy)` | `web/lib/splatAxes.ts` |
| Editor area | SVG 2D: gambar denah raster + overlay walkable + titik ruangan + rute uji; mode `view`, `walkable` (kuas), `rooms` (seret), `test` | `web/components/AreaMap.tsx` |
| Denah raster | Kerapatan titik SfM pada z 0,2 sampai 2,2 m, resolusi 3 cm, tampak atas | `server/floorplan.py` `render_floorplan` |
| Walkable | Grid sel 0,10 m, di-seed dari jalur kamera (radius 0,5 m), ditambah/dikurangi goresan kuas, dierosi `AGENT_RADIUS_M = 0.2`, rute A* + line-of-sight; ada port C# `WalkableGrid` di mobile dengan fixture bersama | `server/walkable.py` |
| Terbitan ke mobile | `publish-graph` menyimpan `graph` (graf lama untuk APK lama) dan `walkable` (grid terenkode + `targets` ruangan); `/navgraph` menyajikan keduanya | `server/area_api.py` baris 307-335, `server/navgraph.py` baris 175-211 |
| Kerangka gedung | meter, z ke atas, lantai z=0, kamera 1,3 m; penyelarasan `arcore_pose` / `known_distance` | `server/calibration.py` (`height_m: float = 1.3`), `server/quick_align.py` |
| Point cloud | Endpoint `/api/areas/{id}/cloud.glb` sudah ada (ini yang ingin diganti latar bukan-point-cloud) | `server/area_api.py` baris 366 |

**Inferensi.** Seluruh data editor sudah 2D per lantai di kerangka G. Editor 3D isometric tidak menuntut
model data 3D baru; ia menuntut **tampilan** 3D dan cara memetakan klik layar ke (x, y) lantai.

---

## 1. Rendering 3D di browser untuk editor

### 1.1 PlayCanvas 2.23.3 (terpasang)

| Kebutuhan editor | Status | Sumber |
|---|---|---|
| Kamera orthographic | **Ada.** `camera.projection = PROJECTION_ORTHOGRAPHIC`, `orthoHeight` = setengah tinggi tampilan dalam world units. Dokumentasi menyebut orthographic *"often used for 2D and isometric games, as well as CAD-style visualizations"* | [Projection](https://developer.playcanvas.com/user-manual/graphics/cameras/projection/) |
| Splat di kamera orthographic | **Ada di kode.** Renderer gsplat membaca `uCameraOrtho` / `isOrtho` dan memakai cabang Jacobian khusus orthographic (`select(viewCenter.xyz, vec3f(0,0,1), ortho)`); LOD juga membedakan ortho | `playcanvas/build/playcanvas.mjs` baris ~87523, ~88133, ~90823, ~91310 |
| Kontrol kamera di ortho | **Sebagian.** `camera-controls.mjs` menghitung pan memakai `orthoHeight` saat ortho. ⚠️ Zoom pada skrip itu menggerakkan jarak kamera; di ortho jarak tidak mengubah ukuran tampilan, jadi zoom kemungkinan harus dipetakan ke `orthoHeight` sendiri (inferensi dari kode, belum diuji) | `playcanvas/scripts/esm/camera-controls.mjs` baris 76-115 |
| Gizmo transform | **Ada di engine.** `TranslateGizmo`, `RotateGizmo`, `ScaleGizmo` (turunan `TransformGizmo`), event `transform:start/move/end`, `snap` + `snapIncrement`, `coordSpace` `'world'`/`'local'`, `enableShape` untuk mematikan handle, `Gizmo.createLayer(app)` | `playcanvas.d.ts` baris 69057, 69174, 69455-69583, 70064; [API TranslateGizmo](https://api.playcanvas.com/engine/classes/TranslateGizmo.html) |
| ViewCube (snap ke Top/Front) | **Ada dan sudah dipakai** di `SplatViewer.tsx` | `playcanvas.d.ts` `class ViewCube`; `SplatViewer.tsx` baris 365 |
| Picking mesh/splat | **Ada.** `Picker(app, w, h, depth)`; `getSelectionAsync` mengembalikan `MeshInstance | GSplatComponent`; `getWorldPointAsync` mengembalikan titik dunia bila depth aktif. Untuk splat wajib `app.scene.gsplat.enableIds = true`. *"The depth buffer is required if you want to retrieve the 3D world position"* | [Splat Picking](https://developer.playcanvas.com/user-manual/gaussian-splatting/building/picking/), `playcanvas.d.ts` baris 77399-77630, 22104 |
| Raycast matematis | **Ada.** `Ray`, `Plane`, `BoundingBox`, `CameraComponent.screenToWorld` | `playcanvas.d.ts` (`class Ray`, `class Plane`, `screenToWorld`) |
| Menyembunyikan splat per posisi (memotong plafon) | **Ada dua jalan.** Runtime: hook shader `gsplatModifyVS` dapat *"hiding splats, or tinting them based on their position"* ⚠️ (halaman tidak menunjukkan contoh potong tinggi). Offline: `splat-transform --filter-box x,y,z,X,Y,Z` | [Custom Shaders](https://developer.playcanvas.com/user-manual/gaussian-splatting/building/custom-shaders/), [splat-transform README](https://github.com/playcanvas/splat-transform) |
| Lisensi | MIT | `node_modules/playcanvas/package.json` |

**Fakta yang tidak didokumentasikan:** halaman picking splat tidak membahas ambang opasitas atau splat
semi-transparan, dan tidak menyebut collision/raycast CPU terhadap splat.

### 1.2 Pembanding

| Aspek | PlayCanvas (terpasang) | three.js + R3F + drei | Babylon.js |
|---|---|---|---|
| Versi / lisensi | 2.23.3, MIT | three 0.187.0, R3F 9.8.2, drei 10.7.9, semua MIT | `@babylonjs/core` 9.37.1, Apache-2.0 |
| Ortho | `PROJECTION_ORTHOGRAPHIC` | `OrthographicCamera` | ⚠️ tidak dicek di sumber primer sesi ini |
| Gizmo | Di engine, `snap`/`snapIncrement` | `TransformControls` (addon): `mode`, `translationSnap`, `rotationSnap`, `space` | `GizmoManager`; *"Snapping can be enabled on any of the single-axis gizmos"* (`snapDistance`) |
| Splat | Native, format SOG dipakai sekarang | Butuh pustaka tambahan, misalnya Spark (`@sparkjsdev/spark` 2.4.0, MIT, peer three >=0.180) yang memuat .ply/.splat/.ksplat/.spz/.sog | `GaussianSplattingMesh` memuat PLY/splat/SPZ/SOG |
| Raycast splat | GPU picker + depth | Spark `SplatMesh` mendukung `THREE.Raycaster` lewat WASM yang *"iterates over all points"*, lambat untuk jutaan splat, `minRaycastOpacity` bawaan 0,2 | *"Standard ray-based picking falls back to bounding volume"*; akurat butuh `GPUPicker` |
| Navmesh | `@recast-navigation/playcanvas` | `@recast-navigation/three` | `RecastJSPlugin`, `getNavmeshData()` / `buildFromNavmeshData()` |
| Biaya untuk eutopos | Nol dependensi baru | 4 dependensi baru + tulis ulang `SplatViewer` | 1 dependensi besar baru + tulis ulang |

Sumber: npm registry (versi/lisensi), [three.js TransformControls](https://threejs.org/docs/pages/TransformControls.html),
[Spark SplatMesh](https://sparkjs.dev/docs/splat-mesh/), [Babylon gizmo](https://doc.babylonjs.com/features/featuresDeepDive/mesh/gizmo),
[Babylon Gaussian Splatting](https://doc.babylonjs.com/features/featuresDeepDive/mesh/gaussianSplatting),
[Babylon navmesh](https://doc.babylonjs.com/features/featuresDeepDive/crowdNavigation/createNavMesh).

**Inferensi.** Tidak ada kemampuan editor yang dimiliki three.js atau Babylon tetapi tidak dimiliki
PlayCanvas 2.23.3. Satu-satunya kelebihan nyata three.js adalah ekosistem R3F yang lebih "React-ish". Itu
tidak sebanding dengan menulis ulang penampil splat yang sudah jalan dan melanggar aturan tanpa dependensi baru.

**Rekomendasi.** Tetap di PlayCanvas.

---

## 2. Latar 3D bukan point cloud

| Kandidat | Bukti untuk data video/ARCore tanpa sensor kedalaman | Penilaian |
|---|---|---|
| **Gaussian splat** (sudah ada) | Sudah dirender di dashboard. Spike: 2DGS 576.256 Gaussian, val PSNR 21,28 | **Layak sebagai latar visual.** Masalah di tampilan isometric: plafon menutupi lantai, jadi splat di atas kira-kira 2 m harus disembunyikan (shader atau `--filter-box`) |
| **Mesh dari video** (2DGS + TSDF) | Spike tahap 1-6: K4 gagal, *"sampah geometri menempel di jalur kamera, lantai berusuk dengan lubang, dinding putih menjadi gumpalan"*; 24 varian sweep tidak mengubah apa pun | **Tidak layak** dengan data sekarang |
| **Cangkang bidang dari splat/SfM** | Lantai lulus (normal 0,88 derajat, konsisten SfM vs Gaussian 0,28 derajat); plafon konsisten (2,04x tinggi kamera); dinding gagal (setelah carving, 90,8% panjang dinding palsu, 3 segmen tersisa) | **Lantai layak, dinding tidak** |
| **Cangkang extrude dari walkable** (gaya peta indoor) | Tidak butuh data geometri baru: batas grid walkable yang sudah ada di-extrude setinggi tetap | **Layak dan deterministik**, tetapi dindingnya adalah batas area yang *boleh dilalui*, bukan dinding nyata (lebih sempit dari ruang nyata) |
| **Voxel/collision mesh `splat-transform`** | Fitur ada: `--voxel-external-fill` untuk ruang tertutup, `--voxel-carve` kapsul (bawaan tinggi 1,6, radius 0,2), `--collision-mesh smooth/faces`. Dokumen sendiri mengakui *gaps and leaks* bila dinding berlubang; GPU-only | ⚠️ **Belum diuji di eutopos.** Inferensi: dinding polos yang menjadi gumpalan/lembaran dekat kamera di spike akan ikut menjadi voxel padat palsu |

Sumber: `docs/mesh-spike-2026-11.md` §3.1, §3.3, §4; [splat-transform README](https://github.com/playcanvas/splat-transform);
[Collision Mesh guide](https://developer.playcanvas.com/user-manual/splat-transform/collision/).

**Inferensi.** Untuk data tanpa sensor kedalaman, satu-satunya geometri yang terbukti andal adalah **bidang
lantai** dan **tinggi plafon**. Semua latar "solid" yang lain harus diturunkan dari data yang sudah dipegang
manusia (walkable), bukan direkonstruksi dari foto. Itu sejalan dengan pola vendor di spike: mesh bersih
datang dari sensor kedalaman atau fusi banyak scan.

**Rekomendasi.** Dua lapis yang bisa di-toggle: (1) splat dengan plafon dipotong pada tinggi dari tahap 7
spike atau konstanta per lantai, untuk konteks foto-realistis; (2) cangkang extrude dari batas walkable,
untuk tampilan "peta indoor" yang bersih. Cangkang diturunkan dari walkable, tidak disimpan terpisah, jadi
tidak ada data salinan yang bisa melenceng.

---

## 3. "NavMesh ala Unity" di web

### 3.1 Fakta

- **Unity:** NavMesh dibuat dengan menambahkan komponen **NavMesh Surface** ke geometri scene lalu **Bake**;
  hasilnya tampil sebagai *"a blue overlay on the underlying scene geometry"*.
  [Unity AI Navigation 2.0](https://docs.unity3d.com/Packages/com.unity.ai.navigation@2.0/manual/CreateNavMesh.html)
- **recast-navigation-js:** *"WebAssembly port of Recast Navigation"*, MIT (Recast/Detour C++ di bawahnya
  berlisensi Zlib). Generator `generateSoloNavMesh`, `generateTiledNavMesh`, `generateTileCache` menerima array
  datar `positions` dan `indices` (tangan kanan, winding CCW). Path: `NavMeshQuery.computePath(start, end)`;
  ada `Crowd`. Serialisasi `exportNavMesh` / `importNavMesh` (Uint8Array). Visualisasi:
  `getNavMeshPositionsAndIndices(navMesh)`. Bisa dijalankan di Web Worker. Versi 0.44.0 (30 Oktober 2026);
  `@recast-navigation/playcanvas` peer `playcanvas ^2.0.0`; paket WASM ~2,0 MB unpacked.
  [repo](https://github.com/isaac-mason/recast-navigation-js), npm registry. Catatan kecil: contoh import map di
  README memetakan `@recast-navigation/playcanvas` ke URL paket `three` (salah ketik di README, baris 331).
- **Sumbu Recast adalah Y ke atas:** `rcConfig::cs` *"The size of each cell. (On the xz-plane.)"*, `ch`
  *"minimum increment along the y-axis"*. Parameter agen: `walkableHeight`, `walkableClimb`, `walkableRadius`,
  `walkableSlopeAngle`. [Recast.h](https://github.com/recastnavigation/recastnavigation/blob/main/Recast/Include/Recast.h)
- **Konsumsi di Unity tanpa NavMesh Unity:** DotRecast, port C# Recast & Detour, Zlib, menyebut Unity3D sebagai
  target; `DotRecast.Detour` memuat navmesh dan melakukan query. [DotRecast](https://github.com/ikpil/DotRecast).
  Klaim README-nya bahwa Recast menggerakkan navigasi Unity adalah klaim pihak ketiga, bukan dokumentasi Unity.
- **MultiSet di web:** navigasi WebXR menghitung rute di navmesh (*"any triangulated walkable surface"*) memakai
  `three-pathfinding`; navmesh dibuat **di muka** karena *"Unity's runtime NavMesh is not available on the
  web"*, dengan alat Recast di browser dari mesh .glb peta. Di Unity mereka bake NavMesh pada mesh scan, dan bila
  lantai scan tidak akurat disarankan *"place planes inside the map just slightly above the ground"*.
  [MultiSet WebXR navigation](https://docs.multiset.ai/web-sdk/webxr-sdk/features/navigation.md),
  [MultiSet NavMesh navigation](https://docs.multiset.ai/unity-sdk/ar-foundation/features/navmesh-navigation.md)

### 3.2 Inferensi

1. **Grid walkable eutopos sudah navmesh, hanya representasinya raster.** Seed dari jalur kamera, goresan
   manusia, erosi radius agen, A*: itu persis yang dilakukan Recast pada satu lantai datar (voxelisasi, erosi
   `walkableRadius`, region, poligon), minus tahap poligonisasi.
2. **Recast dari poligon walkable yang di-extrude** (lantai sebagai segitiga, dinding sebagai prisma) akan
   menghasilkan navmesh poligon yang secara bentuk hampir identik dengan grid yang sudah tererosi. Untuk satu
   lantai datar, keuntungannya kosmetik: path lebih halus dan file lebih kecil, sementara `_los` (line-of-sight)
   di `walkable.py` sudah menghaluskan rute.
3. **Recast benar-benar menambah nilai bila ada geometri 3D yang bermakna**: tangga, ramp, dua lantai yang
   tersambung, atau collision mesh dari `splat-transform`. Itu sama dengan petunjuk MultiSet: navmesh mereka
   bergantung pada mesh scan yang bagus, dan mereka sendiri menambal lantai dengan bidang manual.
4. **Ekspor ke mobile tidak perlu kontrak baru.** Poligon navmesh bisa dirasterisasi kembali ke format grid
   `walkable.encode` yang sudah dikonsumsi port C#, atau graf node dari pusat poligon/portal. Mengirim biner
   Detour ke mobile berarti menambah DotRecast di Unity: kontrak baru dan dependensi baru di dua repo.
5. **Satu pemilik data.** Bila Recast dipakai, sumbernya tetap goresan walkable; navmesh adalah turunan yang
   dihitung ulang, bukan data kedua yang disunting tangan.

### 3.3 Rekomendasi

Jangan tambahkan Recast sekarang. Tampilkan grid walkable yang sudah tererosi sebagai lapisan biru di lantai
3D (meniru visual Unity) dan pakai `test_route` yang sudah ada untuk menggambar rute 3D. Buka kembali Recast
ketika multi-lantai dengan tangga/lift masuk lingkup, dan saat itu minta izin dependensi.

---

## 4. Contoh industri

| Produk | Tampilan | Cara POI dan rute diedit | Sumber |
|---|---|---|---|
| **Mappedin** (SDK v6 + Maker) | 3D interaktif dengan **geometri extrude** (`Shading` memberi gradien pada dinding extrude), model 3D, kamera `pitch`/`bearing`/`zoom`, **multi-floor stacked** (`floorGap` bawaan `'auto'`, fallback 3 m, footprint lantai bawah, *open-to-below*) | Node dan path digambar di Maker (Draw tool E, klik kanan menaruh node, klik kanan pada path membuat satu arah); entrance node ditempel ke poligon; rute dari jaringan node | [llms.txt SDK v6](https://docs.mappedin.com/web/v6/latest/llms.txt), [TMultiFloorViewOptions](https://docs.mappedin.com/web/v6/latest/types/TMultiFloorViewOptions.html), [Help: nodes dan paths](https://intercom.help/mappedin/en/articles/9499995) |
| Mappedin AutoPath | **Pemasaran:** AutoPath disebut membangkitkan jaringan path otomatis | Hanya di blog (domain staging) | [blog](https://mappedin-olympus-staging.netlify.app/blog/product/map-editor/product-101-mappedin-maker) ⚠️ |
| **ArcGIS Indoors** | ⚠️ tampilan viewer tidak terverifikasi (halaman 404) | `Generate Indoor Network Features`: metode **Lattice** (bawaan), **Universal Circulation Network**, atau **Transitions Only**; transisi tangga/lift dari ekspresi unit, *"vertices of transition features ... snapped to pathway features"*; `Lattice Spacing` = jarak maksimum antar-node | [Generate Indoor Network Features](https://doc.esri.com/en/arcgis-pro/latest/tool-reference/indoors/generate-indoor-network-features.html), [Generate Indoor Pathways (deprecated)](https://doc.esri.com/en/arcgis-pro/latest/tool-reference/indoors/generate-indoor-pathways.html) |
| **MultiSet** | Mesh scan (GLB raw/bertekstur) di Unity atau WebXR | POI = GameObject di Unity atau array `IMapPOI` di kode; navmesh di-bake di Unity atau dibuat di alat Recast untuk web. Tidak ditemukan editor POI berbasis web | [WebXR navigation](https://docs.multiset.ai/web-sdk/webxr-sdk/features/navigation.md), [llms.txt](https://docs.multiset.ai/llms.txt) |
| **Immersal** | Unity (sampel) | **Graf waypoint**: `NavigationGraphManager` menyimpan `Waypoint` dengan `neighbours`, `FindPath(start, end)` di atas graf; bukan NavMesh | [imdk-unity](https://github.com/immersal/imdk-unity) `Samples~/Core/Scripts/Navigation/Graph/NavigationGraphManager.cs` (commit `fba192e`) |
| **OpenIndoor** (OSM) | 3D: `indoor=room` di-extrude 3 m, pintu dipotong di dinding, MapLibre + turf.js; berperan validasi sebelum unggah ke OSM. Situs *"unavailable since 2023-11"* | Data disunting di editor OSM, bukan di OpenIndoor | [OSM wiki OpenIndoor](https://wiki.openstreetmap.org/wiki/OpenIndoor) |
| OSM indoor (SIT) | Skema `indoor=room/area/corridor/wall/door`, `level=*` wajib | Editor web OsmInEdit (ISC) | [Simple Indoor Tagging](https://wiki.openstreetmap.org/wiki/Simple_Indoor_Tagging), [OsmInEdit](https://github.com/PanierAvide/OsmInEdit) |
| **Situm** | ⚠️ Tidak terverifikasi | ⚠️ Dari cuplikan pencarian artikel bantuan: path = graf node dan link, node ditambah dengan klik di peta, lantai disambung dengan link antar-lantai | [Situm wayfinding paths](https://situm.freshdesk.com/support/solutions/articles/35000168065-wayfinding-concepts-wayfinding-paths-routes-instructions) (404 saat dibuka) |
| **Pointr** | **Pemasaran:** peta 2D atau 3D, "native 3D buildings", aset 3D disiapkan Pointr | **Pemasaran:** CMS MapScale mengatur "wayfinding configurations"; tidak ada dokumentasi editor graf | [pointr.tech developers](https://www.pointr.tech/technology/developers) |
| **MazeMap** | ⚠️ Referensi JS API v2 punya bagian "3D Maps" dengan satu contoh; basis renderer tidak disebut | Tidak ditemukan | [MazeMap JS API docs](https://api.mazemap.com/js/v2.2.4/docs/) |
| **Niantic** | Tidak ditemukan editor indoor di sumber primer | Tidak ditemukan | Tidak diteliti mendalam |

**Inferensi.** Pemain indoor wayfinding murni (Mappedin, OpenIndoor, Pointr) menampilkan **2.5D extrude dari
data vektor**, bukan mesh foto. Pemain VPS (MultiSet, Immersal) menampilkan mesh scan dan menyerahkan
navigasi ke Unity (NavMesh atau graf waypoint). Belum ditemukan satu pun yang menyunting rute langsung di atas
splat. Yang diminta Bagus adalah gabungan keduanya: tampilan 2.5D extrude bergaya Mappedin dengan latar
splat bergaya VPS.

---

## 5. Pola UX editor 3D yang mudah

| Pola | Fakta pendukung | Penerapan di eutopos (rekomendasi) |
|---|---|---|
| Toggle perspektif/orthographic, snap ke sumbu | Unity Orientation overlay: *"Click on any of the conical axis arms to snap the Scene Camera"*; ortho *"useful in combination with clicking one of the conical axis arms to get a front, top or side elevation"* | `ViewCube` sudah ada. Tambah tombol **Top** (ortho tampak atas, untuk menggambar), **Iso** (ortho, pitch tetap misalnya 30 sampai 35 derajat, yaw 45, untuk memeriksa), **Bebas** (perspektif, untuk splat) |
| Snapping ke bidang lantai | `TranslateGizmo` + `enableShape` (matikan sumbu Z) + `snap`/`snapIncrement`; `Ray` ∩ `Plane` | Semua klik dan seret diproyeksikan ke bidang z = elevasi lantai aktif; snap 5 cm (sama dengan `MIN_STEP_M` di `AreaMap.tsx`) |
| Picking ke permukaan nyata | `Picker.getWorldPointAsync` untuk splat | Hanya untuk "lihat apa ini", bukan untuk menaruh POI (lihat ringkasan butir 4) |
| Multi-lantai | Mappedin: lantai ditumpuk dengan `floorGap`, footprint lantai bawah, kamera mengikuti elevasi lantai saat berganti | Satu lantai aktif bisa disunting, lantai lain redup atau tersembunyi; `floorGap` dari hierarki gedung |
| Kontrol kamera yang dikenal | `CameraControls` PlayCanvas sudah dipakai, termasuk WASD | Kunci pitch di mode Iso supaya pengguna tidak "tersesat"; tombol reset kamera sudah ada |
| Lapisan yang bisa di-toggle | Mappedin memisahkan footprint, spaces, paths | Toggle: splat, cangkang, walkable biru, graf rute, label ruangan |

---

## 6. Kesimpulan kelayakan

### 6.1 Verdict

**Do-able.** Fakta: semua primitif yang dibutuhkan (ortho, gizmo dengan snap, ViewCube, ray/plane,
picker, splat di ortho, pemotongan splat per posisi) ada di PlayCanvas 2.23.3 yang sudah terpasang.
Inferensi: tidak ada perubahan model data atau kontrak mobile yang dibutuhkan untuk versi pertama.

### 6.2 Opsi arsitektur

| Opsi | Isi | Dependensi baru | Kontrak mobile | Kelebihan | Kekurangan / risiko | Besar pekerjaan (relatif) |
|---|---|---|---|---|---|---|
| **A. Tampilan 3D, data 2D per lantai** | Komponen editor PlayCanvas baru (berbagi kode engine dengan `SplatViewer`): kamera Top/Iso/Bebas, klik ke bidang z=0, kuas walkable sebagai tekstur di quad lantai, ruangan sebagai entitas dengan `TranslateGizmo` terkunci XY, rute uji sebagai garis, latar splat terpotong plafon + cangkang extrude dari walkable | Tidak ada | Tidak berubah | Murah, satu pemilik data, editor 2D tetap jadi cadangan | Kuas di tampilan miring sulit (mitigasi: gambar di Top); zoom ortho perlu disambung ke `orthoHeight`; kualitas visual splat di ortho belum dilihat | **Sedang** |
| **B. A + Recast** | Seperti A, plus `@recast-navigation/playcanvas` membangun navmesh di Web Worker dari lantai walkable yang di-extrude (atau dari collision mesh `splat-transform`), hasil dirasterisasi kembali ke grid `walkable` atau graf | 3 paket `@recast-navigation/*` (MIT, WASM ~2 MB) | Tidak berubah bila dirasterisasi; berubah bila biner Detour dikirim (perlu DotRecast di Unity) | Tampilan dan perilaku paling mirip Unity; siap untuk tangga/ramp/multi-lantai | Untuk lantai datar menduplikasi `walkable.py`; dua algoritma rute yang bisa tidak sepakat; butuh izin dependensi | **Sedang sampai besar** |
| **C. Pindah ke three.js + R3F + Spark** | Tulis ulang penampil dan editor | 4 paket | Tidak berubah | Ekosistem React lebih besar, raycast splat CPU | Menulis ulang yang sudah jalan; raycast splat lambat untuk jutaan splat; melanggar aturan dependensi | **Besar** |
| **D. 2D tetap, 3D hanya pratinjau** | Editor tetap `AreaMap.tsx`; tambah tombol "lihat 3D" read-only dengan data yang sama | Tidak ada | Tidak berubah | Paling murah, nol risiko UX | Tidak menjawab keinginan menyunting di 3D | **Kecil** |

### 6.3 Risiko teknis

1. **Plafon dan dinding splat menutupi lantai di sudut isometric.** Mitigasi ada (shader `gsplatModifyVS`
   atau `--filter-box`), ⚠️ belum diuji pada `scene.sog` eutopos.
2. **Splat di area polos berisi lembaran palsu dekat kamera** (spike §3.3); bila POI ditaruh lewat picking
   splat, posisinya bisa salah tanpa terlihat. Mitigasi: proyeksi ke bidang lantai.
3. **Kualitas splat di kamera orthographic**: kode mendukung, tampilan belum dilihat. Inferensi: splat dilatih
   dari kamera perspektif, sudut iso dari atas berada di luar distribusi pandangan latih, jadi artefak di
   bagian atas objek kemungkinan terlihat.
4. **Cangkang extrude dari walkable lebih sempit dari ruang nyata** karena walkable adalah area yang boleh
   dilalui. Perlu label jujur di UI bahwa itu bukan dinding terukur.
5. **Dua sumber kebenaran rute** bila Opsi B dipilih tanpa disiplin "Recast hanya turunan".
6. **Skala**: semua jarak bermakna meter hanya setelah penyelarasan `arcore_pose`/`known_distance`. Editor 3D
   tidak boleh menampilkan ukuran meter pada area yang belum selaras (konsisten dengan `_aligned` di
   `area_api.py`).
7. **Kinerja**: Picker memakai render pass tambahan; dokumen PlayCanvas menyarankan resolusi seperempat.
   Untuk editor yang mengklik sesekali, tidak kritis (inferensi).

### 6.4 Rekomendasi

1. **Pilih Opsi A**, dibangun sebagai mode tambahan di halaman area, tanpa menghapus `AreaMap.tsx`.
2. Urutan kecil yang bisa diverifikasi: (a) mode kamera Top/Iso dengan splat terpotong plafon, dinilai
   visual oleh Bagus; (b) klik ke bidang lantai dan seret ruangan dengan gizmo; (c) lapisan walkable biru dan
   rute uji; (d) kuas walkable; (e) cangkang extrude.
3. **Opsi B ditunda** sampai lingkup multi-lantai dengan tangga/lift diputuskan; saat itu ajukan izin
   dependensi `@recast-navigation/*`.
4. **Eksperimen terpisah (opsional, PA):** jalankan `splat-transform` voxel + `--voxel-carve` + `--collision-mesh`
   pada splat lantai 10, bandingkan area carve dengan grid walkable. Hasil negatif pun berguna untuk Bab 3.

---

## 7. Klaim yang tidak berhasil diverifikasi

1. ⚠️ Perilaku zoom `CameraControls` di kamera orthographic (dibaca dari kode pan saja, tidak dijalankan).
2. ⚠️ Kualitas visual splat eutopos di kamera orthographic dan pemotongan plafon lewat `gsplatModifyVS`.
3. ⚠️ Akurasi `Picker.getWorldPointAsync` pada splat (ambang opasitas tidak didokumentasikan).
4. ⚠️ Hasil `splat-transform` voxel/collision pada data eutopos; transparansi dan dinding polos tidak dibahas di
   dokumentasinya.
5. ⚠️ Mappedin AutoPath: hanya dari blog di domain staging (pemasaran).
6. ⚠️ ArcGIS Indoor Viewer mode 2D/3D: halaman dokumentasi 404.
7. ⚠️ Situm: hanya cuplikan pencarian; halaman bantuan 404 saat dibuka.
8. ⚠️ MazeMap: tidak jelas apakah v2 memakai renderer 3D/extrude; hanya ada bagian "3D Maps" di referensi.
9. ⚠️ Pointr: semua klaim 3D dan editor rute berasal dari halaman pemasaran.
10. ⚠️ Niantic: tidak ditemukan editor indoor; tidak diteliti mendalam.
11. ⚠️ Babylon.js kamera orthographic tidak dicek di sumber primer sesi ini.
12. ⚠️ Lisensi perangkat lunak OpenIndoor tidak dicek (halaman wiki hanya menyebut lisensi isi wiki).

---

## 8. Daftar sumber

### Kode eutopos (dibaca langsung, `origin/main` 9dbafa0)

- `web/components/SplatViewer.tsx`, `web/components/AreaMap.tsx`, `web/lib/splatAxes.ts`, `web/package.json`
- `server/floorplan.py`, `server/walkable.py`, `server/routegraph.py`, `server/navgraph.py`,
  `server/area_api.py`, `server/calibration.py`, `server/quick_align.py`
- `docs/mesh-spike-2026-11.md`

### Kode pihak ketiga (dibaca langsung)

- PlayCanvas 2.23.3 terpasang: `build/playcanvas.d.ts`, `build/playcanvas.mjs`, `scripts/esm/camera-controls.mjs`
- recast-navigation-js README (commit `8a2ece9`): https://github.com/isaac-mason/recast-navigation-js
- Recast `Recast.h`: https://github.com/recastnavigation/recastnavigation/blob/main/Recast/Include/Recast.h
- DotRecast: https://github.com/ikpil/DotRecast
- Immersal `imdk-unity` (commit `fba192e`): https://github.com/immersal/imdk-unity
- splat-transform README: https://github.com/playcanvas/splat-transform
- npm registry: `playcanvas`, `recast-navigation`, `@recast-navigation/playcanvas`, `@recast-navigation/wasm`,
  `three`, `@react-three/fiber`, `@react-three/drei`, `@babylonjs/core`, `@sparkjsdev/spark`,
  `@mkkellogg/gaussian-splats-3d`, `three-pathfinding`, `@playcanvas/splat-transform`

### Dokumentasi resmi

- PlayCanvas: https://developer.playcanvas.com/user-manual/graphics/cameras/projection/ ·
  https://developer.playcanvas.com/user-manual/gaussian-splatting/building/picking/ ·
  https://developer.playcanvas.com/user-manual/gaussian-splatting/building/custom-shaders/ ·
  https://developer.playcanvas.com/user-manual/splat-transform/collision/ ·
  https://api.playcanvas.com/engine/classes/TranslateGizmo.html
- three.js: https://threejs.org/docs/pages/TransformControls.html
- Spark: https://sparkjs.dev/docs/splat-mesh/
- Babylon.js: https://doc.babylonjs.com/features/featuresDeepDive/mesh/gizmo ·
  https://doc.babylonjs.com/features/featuresDeepDive/mesh/gaussianSplatting ·
  https://doc.babylonjs.com/features/featuresDeepDive/crowdNavigation/createNavMesh
- Unity: https://docs.unity3d.com/Packages/com.unity.ai.navigation@2.0/manual/CreateNavMesh.html ·
  https://docs.unity.com/en-us/engine/6000.6/manual/working-with-scenes/scenes-manage-gameobjects/overlays/overlay-orientation
- Mappedin: https://docs.mappedin.com/web/v6/latest/llms.txt ·
  https://docs.mappedin.com/web/v6/latest/types/TMultiFloorViewOptions.html ·
  https://intercom.help/mappedin/en/articles/9499995
- Esri: https://doc.esri.com/en/arcgis-pro/latest/tool-reference/indoors/generate-indoor-network-features.html ·
  https://doc.esri.com/en/arcgis-pro/latest/tool-reference/indoors/generate-indoor-pathways.html
- MultiSet: https://docs.multiset.ai/llms.txt ·
  https://docs.multiset.ai/web-sdk/webxr-sdk/features/navigation.md ·
  https://docs.multiset.ai/unity-sdk/ar-foundation/features/navmesh-navigation.md
- OpenStreetMap: https://wiki.openstreetmap.org/wiki/Simple_Indoor_Tagging ·
  https://wiki.openstreetmap.org/wiki/OpenIndoor · https://github.com/PanierAvide/OsmInEdit
- MazeMap: https://api.mazemap.com/js/v2.2.4/docs/

### Pemasaran atau sumber sekunder (ditandai)

- Mappedin blog (staging): https://mappedin-olympus-staging.netlify.app/blog/product/map-editor/product-101-mappedin-maker
- Pointr: https://www.pointr.tech/technology/developers
- Situm (cuplikan pencarian): https://situm.freshdesk.com/support/solutions/articles/35000168065-wayfinding-concepts-wayfinding-paths-routes-instructions
