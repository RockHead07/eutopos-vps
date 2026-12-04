# Penghalang otomatis pada bake area jalan: rencana implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> Di proyek ini eksekusi lewat tiket Codex/agy per task yang diverifikasi Claude, lalu commit atas izin Bagus.

**Goal:** Sel yang di atasnya ada geometri mesh setinggi badan tidak lagi menjadi area jalan, tanpa kerja manual.

**Architecture:** Fungsi murni di `web/lib/navbake/obstacles.ts` menghitung mask penghalang dari segitiga mesh pada
rentang tinggi badan, menutup celah, dan mengisi rongga kecil. `bakeWalkable` menandai sel mask sebagai area null
Recast sebelum erosi radius agen. Editor menampilkan mask sebagai lapisan dan menghitungnya di baris status.

**Tech Stack:** TypeScript, `@recast-navigation/core` 0.44.0, PlayCanvas 2.23.3, Next.js 16, `node --test` (Node 24+).

**Spec:** `docs/specs/2026-12-02-penghalang-otomatis-bake-design.md`

## Status (checkpoint 3 Des 2026)

| Task | Status |
|---|---|
| 1. Mask rentang tinggi | Selesai, diverifikasi Claude, commit checkpoint `b208ba3` (lokal). `web/lib/navbake/obstacles.ts` dan `obstacles.test.ts`; suite web 123 lulus, `tsc` bersih; 40 sampai 70 ms pada mesh lantai 10 (460.016 segitiga, grid 304 x 229). |
| 2. Diagnosis v3 (gerbang) | Tiket Codex siap (`web/scripts/diagnose-obstacles.ts`). Paket data baca-saja dari produksi disiapkan Claude di luar repo (mesh v3 sha `0000b8eb`, grid dan meta bake, objek tanpa data pribadi, parameter area). Belum dijalankan. |
| 3 sampai 6 | Belum dimulai. |

Catatan: commit di cabang ini menunggu izin Bagus per commit (izin seri mesh worker tidak otomatis berlaku di sini).
Pemeriksaan desain oleh subagen segar gagal karena kuota; dilakukan Claude sendiri.

## Global Constraints

- Rentang tinggi badan: `zLo = floorZ + step_height_m + cell_height_m`, `zHi = floorZ + agent_height_m`.
- Penandaan berdasarkan tumpang tindih bentuk segitiga dengan sel, bukan titik tengah sel atau centroid segitiga.
- `CLOSE_M = 0.15` (closing: dilatasi lalu erosi, jari-jari dibulatkan ke sel, minimal 1 sel).
- `ENCLOSED_MAX_M2 = 4` (komponen 4 arah bukan penghalang, tidak menyentuh tepi grid, luas kurang dari ini, diisi).
- Sel di bawah Plane `walkable` tidak pernah menjadi penghalang otomatis.
- Penghalang otomatis menjadi area null **sebelum** `erodeWalkableArea`.
- Tambahan waktu bake pada mesh v3 (458.184 segitiga) paling lama 1 detik di laptop pengembangan.
- Dimensi grid tidak berubah; server tidak berubah; aplikasi HP tidak berubah.
- Tes yang sudah ada di `web/lib/navbake/bake.test.ts` tidak diubah.
- Tanpa dependensi baru. Indonesian comments, English identifiers. CRLF dijaga. Tanpa em dash.

## Review Focus

1. Lantai hasil scan bergelombang beberapa sentimeter di dekat `zLo`: lantai tidak boleh menjadi penghalang luas.
   Tes `noisy floor bumps below zLo stay walkable` di Task 1.
2. Serpihan kecil melayang di rentang tinggi: hanya sel di sekitarnya yang tertutup, tidak menyebar.
   Tes `isolated shard blocks only its neighbourhood` di Task 3.
3. Segitiga di luar batas grid atau sebagian di luar: tidak error, bagian di dalam tetap tertandai.
   Tes `triangles outside the grid are clipped` di Task 1.
4. Grid kasar 0,20 m: closing tetap 1 sel, pintu 0,9 m tetap terbuka.
   Tes `coarse grid keeps a 0.9 m door open` di Task 4.
5. Segitiga degenerate (luas nol, koordinat NaN): diabaikan tanpa error.
   Tes `degenerate triangles are ignored` di Task 1.

## Keputusan yang mengubah spec (catatan untuk pemeriksa)

- Spec 5.6 meminta akhiran versi aturan di `recastVersion`, tetapi tes lama `bake.test.ts:308` mensyaratkan
  `out.recastVersion === RECAST_VERSION`. Rencana: `BakeOutput.recastVersion` tidak berubah; `BakeOutput` menambah
  `rulesVersion: "penghalang1"`; editor mengirim `recast_version` ke server sebagai `` `${recastVersion}+${rulesVersion}` ``.
  Tes lama tetap tidak diubah, dan baris `nav_bake` tetap menunjukkan aturan.
- Spec bagian 6 meminta diagnosis sebelum 5.2 sampai 5.5 dibangun. Diagnosis butuh mask 5.1 dan 5.2, jadi Task 1
  (mask rentang tinggi, murni) dikerjakan lebih dulu, lalu Task 2 (diagnosis, gerbang), baru Task 3 dan seterusnya.

## Struktur berkas

- Create `web/lib/navbake/obstacles.ts`: fungsi murni mask penghalang (Task 1 dan 3).
- Create `web/lib/navbake/obstacles.test.ts`: tes murni (Task 1 dan 3).
- Create `web/scripts/diagnose-obstacles.ts`: alat diagnosis sekali pakai, di luar build Next (Task 2).
- Modify `web/lib/navbake/bake.ts`: pemakaian mask dan keluaran baru (Task 4).
- Modify `web/lib/navbake/bake.test.ts`: tambahan tes integrasi saja (Task 4).
- Modify `web/components/editor3d/Viewport.tsx`, `Hierarchy.tsx`, `StatusBar.tsx`, `Editor3D.tsx`,
  `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts` (Task 5).
- Modify `docs/specs/2026-12-02-penghalang-otomatis-bake-design.md`: hasil diagnosis (Task 2).

---

### Task 1: Mask rentang tinggi (spec 5.1, 5.2)

**Files:** Create `web/lib/navbake/obstacles.ts`, `web/lib/navbake/obstacles.test.ts`

**Interfaces:**
- Consumes: `GridGeom` dari `web/lib/navbake/types.ts` (`origin: [x, y]`, `cell_m`, `width`, `height`).
- Produces: `bandObstacleMask(positionsG: Float32Array, indices: Uint32Array, grid: GridGeom, zLo: number, zHi: number): Uint8Array`
  dengan panjang `width * height`, indeks `row * width + col`, `row = floor((y - oy) / cell_m)`,
  `col = floor((x - ox) / cell_m)` (baris naik searah y, sama dengan bit grid walkable; lihat
  `cellToRowCol` di `geometry.ts`). Nilai 1 = penghalang.

- [ ] **Step 1: Tulis tes gagal** di `obstacles.test.ts` (grid 0,10 m, origin (0,0), 40 x 40, lantai z = 0,
  `zLo = 0.15`, `zHi = 1.8`), memakai helper pembuat segitiga dinding/kotak di berkas tes:
  - `wall in band marks the cells it crosses`: dinding vertikal x = 1,0 dari y 1,0 sampai 2,0, z 0 sampai 2,5:
    sel kolom 9 atau 10 pada baris 10 sampai 19 bernilai 1; sel lantai lain 0.
  - `floor triangles are not obstacles`: dua segitiga lantai z = 0 seluruh grid: semua 0.
  - `noisy floor bumps below zLo stay walkable`: lantai dengan verteks z acak dalam [-0,03, 0,03]: semua 0.
  - `beam above agent height is ignored`: balok z 2,0 sampai 2,3: semua 0.
  - `step below zLo is not an obstacle`: kotak undakan setinggi 0,10 m: semua 0.
  - `grazing triangle marks cells`: segitiga miring dengan satu sudut z = 0,20 dan dua sudut z = 0,0 yang centroid-nya
    di bawah `zLo`: sel di bawah sudut yang masuk rentang bernilai 1.
  - `triangles outside the grid are clipped`: dinding dari x = -1 sampai 0,5: sel kolom 0 sampai 4 bernilai 1, tanpa error.
  - `degenerate triangles are ignored`: segitiga luas nol dan segitiga dengan NaN: semua 0, tanpa error.
- [ ] **Step 2:** Jalankan `cd web && node --test lib/navbake/obstacles.test.ts`. Expected: FAIL (modul belum ada).
- [ ] **Step 3: Implementasi `bandObstacleMask`.** Untuk tiap segitiga: lewati bila ada koordinat tidak hingga atau luas
  nol; lewati bila rentang z tidak beririsan dengan `[zLo, zHi]`; potong segitiga ke lempengan z (Sutherland-Hodgman
  pada dua bidang z); rasterisasi konservatif poligon hasil potongan ke sel (sel bernilai 1 bila poligon beririsan
  dengan kotak sel, termasuk poligon yang hanya berupa garis karena dinding vertikal). Sel di luar grid dibuang.
- [ ] **Step 4:** Jalankan ulang tes. Expected: PASS. Lalu `node --test lib/` (semua lulus) dan `npx tsc --noEmit`.
- [ ] **Step 5:** Commit atas izin Bagus: `feat(web): mask penghalang rentang tinggi untuk bake`.

### Task 2: Diagnosis pada data v3 (gerbang, spec bagian 6)

**Files:** Create `web/scripts/diagnose-obstacles.ts`; Modify spec (bagian hasil diagnosis).

**Interfaces:**
- Consumes: `bandObstacleMask` (Task 1), `bakeWalkable` dan `BakeInput` (`bake.ts`), `glbTriangles` (`glb.ts`),
  `decodeBits` (`web/lib/walkable.ts`).
- Produces: tidak ada untuk task lain selain keputusan gerbang.

Paket data disiapkan Claude lewat SSH baca saja ke folder lokal di luar repo (dicatat di tiket): `mesh.glb` v3
produksi, `grid.json` (geometri grid dari baris `nav_bake`), `objects.json` (baris `nav_object` area), `params.json`
(baris `area_nav`), `floor_z` dari `nav_bake`.

- [ ] **Step 1:** Skrip `node web/scripts/diagnose-obstacles.ts --data <folder> --out <folder>`: muat paket, jalankan
  `bakeWalkable` (aturan sekarang), hitung `bandObstacleMask` dengan `zLo`/`zHi` dari Global Constraints, ambil sel
  `walkable AND mask` sebagai sel bermasalah, kelompokkan menjadi kluster 8 arah, dan tulis:
  `clusters.json` (id, jumlah sel, luas m², pusat G, kotak batas G) dan `topview.png` (mesh abu-abu dari segitiga
  lantai, walkable hijau, mask merah, sel bermasalah kuning, nomor kluster). PNG ditulis dengan `node:zlib`, tanpa
  dependensi baru. Juga cetak waktu `bandObstacleMask` (ms).
- [ ] **Step 2:** Claude menjalankan skrip, memeriksa gambar, dan menggolongkan setiap kluster yang tampak pilar:
  cangkang bercelah, bagian dalam berongga, atau sisi hilang dari mesh (bandingkan dengan mask: sisi hilang berarti
  tidak ada sel merah di keliling kluster).
- [ ] **Step 3:** Bagus mengonfirmasi dari gambar kluster mana yang pilar dan lokasi jalur tembus yang ia lihat.
- [ ] **Step 4: Gerbang.** Bila mayoritas kluster pilar bercelah atau berongga: catat hasil di spec dan lanjut ke Task 3.
  Bila mayoritas sisi hilang: catat dan berhenti; kembali ke Bagus untuk desain ulang (penghalang dari titik dense).
- [ ] **Step 5:** Commit atas izin Bagus: `docs: hasil diagnosis penghalang v3` (skrip ikut di-commit).

### Task 3: Closing, isi rongga, dan pengecualian Plane (spec 5.3, 5.4, 5.5 bagian Plane)

**Files:** Modify `web/lib/navbake/obstacles.ts`, `web/lib/navbake/obstacles.test.ts`

**Interfaces:**
- Consumes: `bandObstacleMask` (Task 1), `NavObjectData`, `planeTriangles` atau sudut Plane dari `geometry.ts`.
- Produces:
  - `CLOSE_M = 0.15`, `ENCLOSED_MAX_M2 = 4`, `RULES_VERSION = "penghalang1"`.
  - `closeMask(mask: Uint8Array, width: number, height: number, radiusCells: number): Uint8Array`
  - `fillEnclosed(mask: Uint8Array, width: number, height: number, maxCells: number): Uint8Array`
  - `clearUnderPlanes(mask: Uint8Array, planes: NavObjectData[], grid: GridGeom): Uint8Array`
  - `autoObstacleMask(positionsG: Float32Array, indices: Uint32Array, planes: NavObjectData[], grid: GridGeom, floorZ: number, params: NavParams): Uint8Array`
    = `clearUnderPlanes(fillEnclosed(closeMask(bandObstacleMask(...))))` dengan `radiusCells = max(1, round(CLOSE_M / cell_m))`
    dan `maxCells = floor(ENCLOSED_MAX_M2 / cell_m²)`.
  - `maskRuns(mask: Uint8Array, width: number, height: number): Array<{ row: number; col0: number; col1: number }>`
    (rentang horizontal sel 1 berurutan per baris, `col1` inklusif).

- [ ] **Step 1: Tes gagal:**
  - `closing seals a 0.1 m gap`: cangkang persegi 6 x 6 sel dengan celah 1 sel: setelah `closeMask` (radius 2) celah 1.
  - `closing keeps a 0.9 m door open`: dinding dengan celah 9 sel: celah tetap 0.
  - `fillEnclosed fills a pillar interior`: cincin 6 x 6 sel tertutup: bagian dalam 4 x 4 menjadi 1.
  - `fillEnclosed keeps a large room`: cincin tertutup 50 x 50 sel (25 m² pada 0,10 m): bagian dalam tetap 0.
  - `fillEnclosed fills a cupboard`: cincin tertutup 5 x 10 sel (0,5 x 1 m): bagian dalam menjadi 1.
  - `fillEnclosed ignores regions touching the grid edge`.
  - `isolated shard blocks only its neighbourhood`: satu sel 1 terisolasi: setelah `autoObstacleMask` tidak ada sel 1
    lebih jauh dari `radiusCells` dari sel itu.
  - `plane cells are never obstacles`: dinding di bawah Plane `walkable`: sel di bawah Plane 0.
  - `maskRuns lists row runs`: mask contoh menghasilkan rentang yang tepat.
- [ ] **Step 2:** `node --test lib/navbake/obstacles.test.ts`. Expected: FAIL pada tes baru.
- [ ] **Step 3:** Implementasi. Dilatasi/erosi dengan disk (jarak Euclid dalam sel). Komponen `fillEnclosed` 4 arah.
- [ ] **Step 4:** Tes lulus, `node --test lib/` lulus, `npx tsc --noEmit` bersih.
- [ ] **Step 5:** Commit atas izin Bagus: `feat(web): closing dan pengisian rongga mask penghalang`.

### Task 4: Pemakaian dalam bake (spec 5.5, 5.6 keluaran)

**Files:** Modify `web/lib/navbake/bake.ts`, `web/lib/navbake/bake.test.ts` (tambahan saja)

**Interfaces:**
- Consumes: `autoObstacleMask`, `maskRuns`, `RULES_VERSION` (Task 3).
- Produces: `BakeOutput` menambah `obstacleCells: number`, `obstacleBits: string` (encoding `encodeBits`, ukuran
  grid sama), `rulesVersion: string`. `recastVersion` tetap `RECAST_VERSION`.

- [ ] **Step 1: Tes integrasi gagal** di `bake.test.ts` (gaya tes yang ada, lantai sintetis):
  - `hollow pillar blocks shell, interior and agent radius`: pilar cangkang 0,6 x 0,6 m tanpa tutup di tengah lantai:
    tidak ada sel walkable dalam jarak radius agen (0,2 m) dari sisi pilar; `obstacleCells > 0`.
  - `pillar with a 0.1 m gap is still blocked`.
  - `doorway 0.9 m stays walkable`: dinding melintang dengan pintu 0,9 m: ada jalur sel walkable 4 arah melewati pintu.
  - `walkable plane overrides auto obstacles`.
  - `coarse grid keeps a 0.9 m door open`: sama dengan pintu, `cell_m = 0.20`.
  - `output carries rules version`: `out.rulesVersion === "penghalang1"` dan `out.recastVersion === RECAST_VERSION`.
- [ ] **Step 2:** `node --test lib/navbake/bake.test.ts`. Expected: tes baru FAIL, tes lama PASS.
- [ ] **Step 3:** Di `bakeWalkable`: setelah `floorZ` diketahui, hitung `autoObstacleMask` dari `keptIndices` dan Plane;
  setelah `buildCompactHeightfield` dan sebelum `erodeWalkableArea`, panggil `markConvexPolyArea` untuk setiap rentang
  `maskRuns` sebagai persegi panjang G (sudut dari `origin` dan `cell_m`, dikonversi dengan `gToRecast`), tinggi
  `floorZ - 1` sampai `floorZ + agent_height_m`, area `RC_NULL_AREA`. Binding 0.44 tidak punya setter area di
  `RecastCompactHeightfield`, jadi rentang baris dipakai untuk membatasi jumlah panggilan.
- [ ] **Step 4:** Semua tes `bake.test.ts` lulus tanpa mengubah tes lama, `node --test lib/` lulus, `tsc` bersih.
  Ukur waktu bake v3 dengan skrip Task 2 (opsi `--time`): tambahan paling lama 1 detik dibanding sebelum Task 4.
- [ ] **Step 5:** Commit atas izin Bagus: `feat(web): bake menandai penghalang otomatis sebelum erosi`.

### Task 5: Keterlihatan di editor (spec 5.6)

**Files:** Modify `web/components/editor3d/Viewport.tsx`, `Hierarchy.tsx`, `StatusBar.tsx`, `Editor3D.tsx`,
`web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`

**Interfaces:**
- Consumes: `BakeOutput.obstacleBits`, `obstacleCells`, `rulesVersion` (Task 4).
- Produces: kunci lapisan `"obstacles"` di set `hidden` editor; kunci i18n `editor3d.layerObstacles`
  ("Penghalang (otomatis)" / "Obstacles (automatic)") dan `editor3d.obstacleCells` ("{count} sel penghalang" /
  "{count} obstacle cells").

- [ ] **Step 1:** Viewport: lapisan kedua seperti `walkableLayer`, tekstur dari `obstacleBits`, warna sama dengan kotak
  `obstacle` di peta warna peran (`Viewport.tsx`), dihormati `hidden.has("obstacles")`.
- [ ] **Step 2:** Hierarchy: baris "Penghalang (otomatis)" dengan tombol mata, di bawah "Walkable (automatic)".
- [ ] **Step 3:** StatusBar: label bake menambah ` · {count} sel penghalang` bila `obstacleCells > 0`.
- [ ] **Step 4:** `Editor3D.publish`: kirim `recast_version: `${result.recastVersion}+${result.rulesVersion}``.
- [ ] **Step 5:** `node --test lib/`, `npx tsc --noEmit`, `npm run build` lulus. Claude memeriksa di browser lewat
  server lokal (`spike/editor_dev_server.py` dengan mesh v3): lapisan tampil dan bisa disembunyikan, angka status
  sesuai `obstacleCells`.
- [ ] **Step 6:** Commit atas izin Bagus: `feat(web): lapisan dan hitungan penghalang otomatis di editor`.

### Task 6: Validasi dan peluncuran (spec bagian 7, 5.7)

- [ ] **Step 1:** Jalankan skrip Task 2 dengan aturan baru: kluster pilar yang dikonfirmasi Bagus tidak lagi walkable;
  catat jumlah sel walkable sebelum/sesudah, `obstacleCells`, dan daftar pulau dari editor.
- [ ] **Step 2:** PR, CI hijau, merge (izin seri dari Bagus berlaku bila ia mengulanginya untuk seri ini).
- [ ] **Step 3:** Setelah deploy, Bagus membuka editor v3, memeriksa lapisan penghalang dan selisih sel di dialog
  Publish, lalu menekan Publish.
- [ ] **Step 4:** Uji rute di editor melintasi pilar dari diagnosis; uji lapangan di lantai 10 dengan aplikasi HP.
