# Gaya rute navigasi AR

Tampilan panah rute di `/nav/` diatur dari satu folder gaya, tanpa mengubah kode. Folder `default/` dipakai bila tidak
ada pilihan lain.

- Pilih gaya saat build: `NEXT_PUBLIC_ROUTE_STYLE=<nama>`.
- Bandingkan gaya saat pengembangan: buka `/nav/?routeStyle=<nama>` (tambahkan `&preview=1` untuk pratinjau 3D di
  desktop). Nama hanya huruf kecil, angka, dan tanda hubung.

Isi `route-style.json` (nilai di luar batas dijepit, nilai rusak diganti bawaan; alasannya tercatat di log sesi):

| Kunci `chevron` | Arti | Bawaan | Batas |
|---|---|---|---|
| `image` | Nama berkas PNG/WEBP/JPG di folder yang sama. Ujung panah di sisi **atas** gambar, latar transparan. `null` = bentuk V aplikasi native | `null` | |
| `color` | Warna `#rrggbb` yang mengalikan gambar. Bila `image` diisi dan `color` tidak, gambar tampil dengan warna aslinya | `#2E70DE` | |
| `opacity` | Opasitas penuh | 0,9 | 0,2 sampai 1 |
| `spacingM` | Jarak antar panah (m) | 0,9 | 0,5 sampai 3 |
| `lengthM`, `widthM` | Ukuran panah di lantai (m) | 0,5 dan 0,55 | 0,2 sampai 1,5 |
| `maxAheadM` | Panah tampil sampai sejauh ini di depan (m) | 8 | 4 sampai 30 |
| `fadeM` | Panah memudar sepanjang jarak ini sebelum `maxAheadM` | 2 | 0 sampai `maxAheadM` |
| `flowSpeedMps` | Kecepatan alir ke tujuan (m/s) | 0,6 | 0 sampai 2 |

Panah selalu memudar masuk di dekat kaki dan memudar keluar sebelum tujuan, jadi alirannya tampak kontinu. Contoh gaya
dengan gambar sendiri: `contoh-panah/`.
