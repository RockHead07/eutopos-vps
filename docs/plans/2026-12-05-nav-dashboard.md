# Halaman navigasi AR di dashboard (kerangka uji fungsional) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Langkah memakai checkbox.

**Goal:** Tim membuka `https://eutopos.rockhead07.tech/nav/` di Chrome Android, memilih POI dari daftar polos, lalu
mendapat navigasi AR (lokalisasi, chevron, pin, HUD minimal) tanpa laptop, proxy, atau adb.

**Architecture:** Logika spike v7 (`web/spike-webxr/lib.mjs`, sudah teruji lapangan 5 Des) dipindah ke TypeScript di
`web/lib/navcore/` beserta tesnya. Lem PlayCanvas dan WebXR dari `spike.js` menjadi `web/lib/navar/session.ts`.
Halaman statis `web/app/nav/` memanggil API di origin yang sama, jadi sesi Cloudflare Access browser ikut terbawa dan
tidak ada token di browser. Deploy lewat jalur yang sudah ada (merge ke `main`, autodeploy PC lab).

**Tech Stack:** Next.js 16 static export, PlayCanvas 2.23.3, TypeScript, `node --test`.

**Spec:** `docs/specs/2026-12-03-klien-web-ar-design.md` bagian 5.2 sampai 5.2b; keputusan 5 Des: kerangka UI saja,
fokus fungsi, halaman di dashboard (diakses anggota Access), akses publik tetap Task 7 rencana klien web AR.

## Global Constraints

- Tanpa dependensi npm baru. Tanpa perubahan server atau Cloudflare.
- Perilaku sama dengan spike v7: angka dan aturan disalin, bukan diubah (ambang 100 inlier, zona diam 10 cm dan 1 derajat,
  jeda 3 s lalu 15 s, batch multi 3 frame 300 ms, gerbang gerak 30 derajat/s dan 0,8 m/s, chevron native).
- Berkas CRLF, komentar bahasa Indonesia, identifier Inggris, tanpa em dash.
- Spike (`web/spike-webxr/`) tetap ada untuk eksperimen; tidak diimpor oleh dashboard.

## Review Focus

1. Navgraph tidak punya target atau grid rusak: halaman tetap tampil dengan pesan, bukan layar putih.
2. Area navgraph berbeda dengan area hasil lokalisasi: pin dan rute tidak dipasang (aturan spike).
3. Sesi AR berakhir (pindah tab): kembali ke daftar POI tanpa exception, sesi berikutnya mulai bersih.
4. Browser tanpa WebXR AR (desktop, iPhone): tombol mulai nonaktif dengan alasan yang jelas.
5. Build statis gagal karena PlayCanvas menyentuh `window` saat prerender: modul AR hanya dimuat di klien.

---

### Task 1: navcore TypeScript (port logika spike)

**Files:** `web/lib/navcore/{frame,capture,guard,route}.ts` dan tes `*.test.ts` di folder yang sama.

- [ ] Port tes spike (`lib.test.mjs`, `route.test.mjs`) ke TypeScript, nama tes sama; fixture
  `tests/fixtures/walkable_cases.json` dibaca dari root repo. Jalankan `node --test lib/navcore/` dari `web/`:
  gagal (modul belum ada).
- [ ] Port `lib.mjs` ke empat modul bertipe. `decodeWalkable` memakai `decodeBits` dari `web/lib/walkable.ts`.
- [ ] `node --test lib/navcore/` lulus semua; `npx tsc --noEmit -p .` bersih.

### Task 2: sesi AR (`web/lib/navar/session.ts`)

Port `spike.js` menjadi `startNavSession` dengan target tujuan sebagai parameter dan HUD lewat callback, bukan
elemen tetap. Isi perilaku tidak berubah. Uji: `npm run build` lulus.

### Task 3: halaman `web/app/nav/`

Daftar target dari `/navgraph` (nama, urut abjad), pilih satu, tombol Mulai AR, HUD overlay (status, inlier, jarak ke
tujuan, keterangan tiba, catatan), tombol Akhiri dan Unduh log. Tidak masuk menu dashboard.

### Task 4: uji sebelum PR

- [ ] Proxy spike bisa menyajikan `web/out` (`SPIKE_STATIC_DIR`), sehingga `/nav/` diuji di HP lewat
  `localhost:8443` sebelum merge. Tes proxy ditambah.
- [ ] Uji lapangan singkat di HP: pilih Lift dan satu POI lain, pin dan chevron menuju POI terpilih.
- [ ] PR ke `main` atas perintah Bagus; setelah merge dan autodeploy, uji `https://eutopos.rockhead07.tech/nav/`.

### Task 5: pin dan HUD setara native (ditambah 5 Des atas arahan Bagus)

- [x] Pin tujuan memakai model 3D Map Pointer native (CC BY 4.0, `web/public/models/map-pointer.glb` dari OBJ native,
  atribusi di `map-pointer.LICENSE.md`): tinggi 0,35 m, ujung 1,15 m di atas lantai, goyang 4 cm 0,8 Hz, menghadap
  pengguna, bola oranye bila model gagal dimuat (`web/lib/navar/poiPin.ts`).
- [x] Label "nama, jarak" seperti `PoiLabel` native, selalu terlihat, skala per jarak seperti kanvas dunia native.
- [x] Minimap HUD seperti `MiniMap.cs` native (`web/lib/navar/minimap.ts`), digambar 5 kali per detik.
- [x] Banner tiba seperti native: "Sampai di X (d m menurut aplikasi)".
- [x] Logika murni di `web/lib/navcore/poi.ts` dengan tes (skala model, offset ujung, label, goyang, minimap).
- [x] Pratinjau 3D tanpa AR (`/nav/?preview=1`) untuk memeriksa pin, label, chevron, dan minimap dengan peta asli.

### Task 6: chevron kontinu dan gambar panah kustom (5 Des, arahan Bagus)

- [x] Bug sentakan: slot chevron diturunkan dari indeks yang bergeser satu tiap putaran fase (0,9 m), sehingga semua
  chevron bertukar slot dan tampak tersentak mundur (bawaan `ChevronPlacer`/`RouteView` native). `flowChevrons` memberi
  identitas tetap (k + putaran) dan memudar masuk 0,8 m di dekat kaki serta 0,6 m sebelum tujuan.
- [x] Gaya rute (`web/lib/navcore/routeStyle.ts`, `web/public/route-style/`): gambar panah PNG/WEBP/JPG, warna,
  opasitas, ukuran, jarak, jarak tampil, pudar, kecepatan; `?routeStyle=` untuk membandingkan. Bawaan = bentuk V native;
  contoh `contoh-panah/`. Panduan di `web/public/route-style/README.md`.
- [x] Orientasi gambar diperiksa lewat pratinjau dengan gambar uji asimetris (ujung ke arah jalan, tidak tercermin).

### Task 7: oklusi mesh penghalang dan x-ray pin (5 Des)

- [x] `parseEocc` (`web/lib/navcore/occluder.ts`), port OccluderData.cs dengan tes setara; G ke XR rotasi murni,
  urutan simpul tidak dibalik. Mesh lantai 10 asli: 33.628 simpul, 65.321 segitiga, diurai 5 ms.
- [x] Mesh penghalang depth-only di layer sebelum layer dunia (`web/lib/navar/occlusion.ts`); `?occluder=debug`
  menampilkannya oranye transparan, `?occluder=off` mematikan untuk uji banding.
- [x] Salinan x-ray pin (oranye 0,45, uji kedalaman GREATER) seperti XRayTint native; label tetap selalu terlihat.
- [x] Diperiksa di pratinjau (`previewFrom=POI Testing`, tujuan Lift): pilar di antara kamera dan pin, pin tertutup dan
  x-ray tampil.
- [ ] Belum: bias kedalaman sudut landai untuk chevron (spec 5.2b). Mesh tidak memuat lantai, jadi risikonya hanya di
  kaki dinding; diputuskan setelah uji di HP.
