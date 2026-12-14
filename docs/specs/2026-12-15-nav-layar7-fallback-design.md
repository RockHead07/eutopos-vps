# Desain: Layar 7 "Perangkat tidak didukung" di `/nav/`

Tanggal: 2026-12-15. Status: disetujui Bagus 15 Des 2026. Berdasarkan draf agy 13 Des dengan empat koreksi.

## Maksud

`/nav/` baru memeriksa dukungan WebXR setelah pengunjung memilih tujuan. Pengunjung di iPhone, desktop, atau Android tanpa ARCore melihat daftar tujuan dan tombol AR yang mati, di bawah menu admin. Bagian ini menampilkan layar penjelas yang tenang sejak halaman dibuka, dan memisahkan halaman pengunjung dari chrome admin.

## Tujuan

- Pemeriksaan `immersive-ar` saat halaman dibuka lewat fungsi murni yang teruji, tanpa memuat PlayCanvas.
- Bila tidak didukung (dan bukan `?preview=1`), tampil Layar 7 dengan palet gelap eutopos.
- "Coba periksa ulang" memeriksa ulang secara nyata dan jujur melaporkan hasilnya.
- Chrome admin (rail, topbar, navigasi bawah, polling akun) tidak dirender di `/nav/`.
- Teks tersedia dalam id dan en.

## Bukan tujuan

- Layar 1 sampai 6, `setTarget()` di `session.ts` (bagian berikutnya).
- Perubahan server, `/navgraph`, nginx, atau akses publik.
- Pesan khusus izin kamera ditolak (fase `error`); butuh teks berbeda, bagian lain.

## Anti-tujuan

- Mematahkan `?preview=1` di desktop.
- Teks karangan: nama gedung yang tidak ada di data, janji fitur yang belum direncanakan.
- Dependensi baru atau aset dari CDN saat runtime.
- Mengubah tampilan halaman admin lain.

## Pendekatan

Pendekatan A dari agy: bangun ulang UI `/nav/` per bagian di atas kontrak v1, dengan slot untuk MapSet v2. B (menunggu MapSet v2) ditolak karena menunda UI yang sudah bisa diuji. C (hanya ganti kulit) ditolak karena ganti tujuan tetap memutus sesi AR. Bagus memilih A dan memulai dari Layar 7.

## Keputusan

1. Helper murni `checkWebXrArSupport` dan `isVisitorPath` di `web/lib/navcore/support.ts`.
2. `?preview=1` melewati pemeriksaan.
3. Header hanya logo dan wordmark. Tanpa subjudul gedung: `/navgraph` hanya punya `area_id` berupa slug teknis.
4. Kalimat penutup mockup "Dukungan perangkat iOS sedang dalam pengembangan" diganti "iPhone dan iPad belum didukung." karena tidak ada pekerjaan iOS yang direncanakan.
5. Layar 7 hanya untuk fase tidak didukung; izin ditolak tidak ditangani di sini.
6. Ikon memakai `Icon`/SVG lokal atau `lucide-react` yang sudah terpasang.
7. Chrome admin tidak dirender untuk path pengunjung (dipilih lewat `usePathname`; halaman di-prerender statis per rute sehingga tidak ada kedipan chrome).
8. Halaman `/nav/` selalu memakai palet gelap lewat kontainer berkelas `dark`.

## Diserahkan ke pelaksana

Nama komponen chrome, rincian kelas Tailwind, dan susunan responsif, selama mengikuti mockup Stitch Layar 7 dan keputusan di atas.

## Verifikasi

`node --test` untuk helper dan i18n, `npx tsc --noEmit`, `npm run build`, pemeriksaan browser 390x844 dan `?preview=1` di server dev lokal. Jalur "didukung" dibuktikan Bagus di HP Android.
