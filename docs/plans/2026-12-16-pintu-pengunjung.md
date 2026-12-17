# Pintu khusus pengunjung (rencana implementasi)

**Status:** dieksekusi, merged sebagai PR #158 (2026-12-17). Belum diaktifkan di PC lab.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Halaman navigasi `/nav/` bisa dibuka pengunjung tanpa login lewat domain lain, tanpa ikut membuka dashboard, unggahan, atau rute internal.

**Architecture:** Satu kontainer nginx `visitor` di depan `api`, berisi daftar putih jalur dan pembatas laju. Kontainer ini tidak membuka port. `cloudflared` yang sudah ada meneruskan hostname kedua kepadanya. Hanya permintaan dari proxy yang ditunjuk yang dilayani.

**Tech Stack:** Image resmi `nginx` berbasis Alpine, Docker Compose, pytest. Tanpa dependensi baru.

```text
ponsel -> proxy lab (TLS, domain pengunjung) -> Cloudflare -> cloudflared -> visitor:8080 -> api:8000
admin  -> domain dashboard -> Cloudflare Access ------------> cloudflared ---------------> api:8000
```

## Kenapa perlu pintu terpisah

`/api/*` sudah dijaga token Access. Tetapi `/v2/localize`, `/localize`, `/versions/{id}/localize`, `/health`, `/docs`, `/openapi.json`, dan `/internal/*` tidak memeriksa pengguna, karena selama ini Access menjaga seluruh hostname. Membuka `api` langsung berarti membuka semuanya, termasuk GPU tanpa batas.

## Keputusan

1. **Daftar putih**, bukan daftar hitam. Jalur yang tidak disebut dijawab 404.
2. **Gagal tertutup.** Tanpa IP proxy yang diisi, semua permintaan dijawab 403, tetapi kontainer tetap sehat.
3. Identitas tidak pernah diteruskan: `Cf-Access-Jwt-Assertion`, `Cookie`, dan `Authorization` dikosongkan sebelum sampai ke `api`.
4. Dashboard tetap hanya di hostname lama dengan Access.

## Daftar putih

| Metode | Jalur | Dipakai untuk |
| --- | --- | --- |
| GET, HEAD | `/` | dialihkan (302) ke `/nav/` |
| GET, HEAD | `/nav`, `/nav/*` | halaman pengunjung |
| GET, HEAD | `/_next/static/*`, `/icons/*`, `/models/*`, `/route-style/*`, `/icon.png` | aset halaman |
| GET, HEAD | `/v2/nav`, `/v2/occluder.bin`, `/navgraph`, `/occluder.bin` | isi navigasi |
| POST | `/v2/localize`, `/v2/localize-multi`, `/localize`, `/localize-multi` | mencari posisi |

Metode lain pada jalur di atas dijawab 405. Semua jalur lain 404.

## Global Constraints

- Batas laju jalur POST: 4 permintaan per detik per pengunjung dengan `burst` 12, dan 6 per detik untuk semua pengunjung dengan `burst` 12, keduanya `nodelay`. Kelebihan dijawab 429. Dasarnya: aplikasi mengirim satu permintaan tiap 1 sampai 3 detik, server melayani satu permintaan dalam 0,3 sampai 0,7 detik, dan banyak ponsel di satu gedung bisa memakai alamat IP yang sama.
- Batas badan permintaan 8 MB, batas waktu baca 60 detik.
- Foto tidak ditulis ke disk oleh nginx: penyangga badan sama besar dengan batas badan.
- Log akses tidak memuat alamat IP, kuki, atau query.
- Kontainer `visitor` tidak punya `ports:`.
- `deploy/compose.yaml`, `server/`, `spike/`, dan `web/` tidak berubah.
- Repo publik: tanpa domain lab, alamat IP, token, atau nama gedung. Contoh memakai `nav.example.org` dan rentang dokumentasi `203.0.113.0/24`.
- Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Jalur yang disamarkan (`/nav/../api/jobs`, `/nav/%2e%2e/api/jobs`, `//api/jobs`, `/v2/localize/../../internal/tus`): tidak pernah sampai ke `api` di luar daftar putih. Task 2.
2. Pengunjung mengirim `X-Forwarded-For` palsu untuk lolos dari pembatas laju: tidak berpengaruh. Task 2.
3. `api` dibuat ulang oleh deploy dan alamat internalnya berganti: `visitor` pulih sendiri tanpa dinyalakan ulang. Task 2.
4. `EUTOPOS_VISITOR_PROXY` kosong atau salah tulis: deploy tidak gagal dan tidak ada yang terbuka. Task 1 dan 2.
5. Pengunjung membawa kuki atau token dashboard: `api` tidak menerimanya. Task 2.

---

### Task 1: Kontainer dan konfigurasi

**Files:**
- Create: `deploy/compose.visitor.yaml`, `deploy/visitor/default.conf.template`, `tests/test_visitor_gate.py`
- Modify: `.dockerignore`, `deploy/Dockerfile` (tahap `test` saja)

**Interfaces:**
- Produces: layanan `visitor`, port dalam 8080, variabel `EUTOPOS_VISITOR_PROXY` (satu alamat atau CIDR, IPv4 atau IPv6, bawaan `192.0.2.1/32` yang tidak pernah cocok).
- Image dipatok ke versi stabil dengan tag lengkap, bukan `latest` atau `stable`.

**Ketentuan konfigurasi:**
- Alamat proxy diperiksa dari `CF-Connecting-IP`, yang ditulis Cloudflare, dengan blok `geo`. Header kosong atau tidak sah berarti ditolak.
- Alamat pengunjung untuk pembatas laju adalah alamat kedua dari kanan di `X-Forwarded-For`. Proxy lab menulis ulang header itu dengan alamat ponsel, lalu Cloudflare menambahkan alamat proxy di kanannya. Bila bentuknya lain, pakai `CF-Connecting-IP`.
- `api` dihubungi lewat variabel dan `resolver 127.0.0.11 valid=10s`. Nama yang ditulis langsung di `proxy_pass` hanya dicari sekali saat nginx menyala, sehingga `visitor` akan menjawab 502 setelah `api` dibuat ulang.
- Pemeriksaan kesehatan memakai `server` terpisah di `127.0.0.1:8081` yang tidak bergantung pada `api`. Deploy otomatis menunggu semua kontainer sehat dan membatalkan seluruh deploy kalau ada yang gagal.
- Pengalihan bersifat relatif, supaya domain dan skema pengunjung tidak berubah.

- [ ] **Step 1: Tulis tes yang gagal** di `tests/test_visitor_gate.py`, membaca berkas sebagai teks dan YAML: tidak ada `ports`, ada `healthcheck` dan `restart`, image dipatok, variabel punya nilai bawaan (bukan `:?`), `server_tokens off`, `access_log` tidak memuat `$remote_addr`, `$http_cookie`, `$request_uri`, atau `$args`, setiap jalur di tabel ada, dan `deploy/compose.yaml` tidak menyebut `visitor`.
- [ ] **Step 2:** `uv run pytest tests/test_visitor_gate.py -q` gagal.
- [ ] **Step 3:** Implementasi. Tambahkan kedua berkas ke daftar putih `.dockerignore` dan salin ke tahap `test`, kalau tidak tes lulus di laptop dan gagal di CI.
- [ ] **Step 4:** Tes lulus. `docker compose -f deploy/compose.visitor.yaml config` hanya dijalankan dengan nilai buatan.
- [ ] **Step 5: Commit** `feat(deploy): pintu khusus pengunjung`

### Task 2: Uji perilaku dengan nginx sungguhan

**Files:**
- Create: `deploy/visitor/uji.py` (Python pustaka standar, memanggil `docker`)

**Interfaces:**
- `uv run python deploy/visitor/uji.py` menyalakan jaringan sementara, satu server tiruan bernama `api` yang mengembalikan metode, jalur, dan header yang diterimanya, serta `visitor` dengan templat asli. Semuanya dihapus di akhir, juga bila gagal. Nama kontainer diberi awalan acak. Kode keluar 1 bila ada baris yang gagal.

- [ ] **Step 1:** Tulis pemeriksaan, jalankan terhadap konfigurasi kosong, dan catat bahwa semuanya gagal.
- [ ] **Step 2:** Pemeriksaan wajib:
  - Semua baris daftar putih sampai ke `api` dengan jalur dan query utuh. Metode salah 405.
  - 404: `/api/me`, `/api/jobs`, `/internal/tus`, `/files/`, `/health`, `/docs`, `/openapi.json`, `/jobs/`, `/maps/`, `/mapset/`, `/versions/1/localize`, `/_next/`, dan semua bentuk samaran di Review Focus 1.
  - 403 untuk semua jalur bila `CF-Connecting-IP` kosong, salah, atau bukan proxy. Juga dengan `EUTOPOS_VISITOR_PROXY` bawaan, dan kontainernya tetap sehat.
  - Dua pengunjung berbeda di belakang proxy yang sama dihitung terpisah. Seorang pengunjung yang mengganti-ganti `X-Forwarded-For` di depan tetap terkena 429.
  - Batas semua pengunjung bekerja.
  - Badan 7 MB diterima utuh, 9 MB dijawab 413.
  - `Cf-Access-Jwt-Assertion`, `Cookie`, dan `Authorization` tidak sampai ke `api`.
  - Server tiruan dihapus lalu dibuat ulang dengan alamat lain: permintaan berhasil lagi dalam 15 detik tanpa menyalakan ulang `visitor`.
  - `GET /` menjawab 302 dengan `Location: /nav/`.
- [ ] **Step 3:** Perbaiki konfigurasi sampai semuanya lulus.
- [ ] **Step 4: Commit** `test(deploy): uji perilaku pintu pengunjung`

### Task 3: Panduan pemasangan

**Files:**
- Modify: `deploy/README.md`

- [ ] **Step 1:** Tambahkan bagian berisi:
  - `COMPOSE_FILE` dan `EUTOPOS_VISITOR_PROXY` di `deploy/.env`.
  - Rute tunnel: hostname pengunjung ke `http://visitor:8080`, tanpa aplikasi Access, dan tanpa mengubah rute lama.
  - Konfigurasi proxy di depan: `proxy_pass` ke hostname pengunjung, `Host` dan nama SNI disetel ke hostname itu, `X-Forwarded-For` **ditimpa** dengan `$remote_addr`, batas badan 8 MB, batas waktu 60 detik. HTTPS wajib karena kamera dan WebXR menolak HTTP.
  - Cara memeriksa setelah dipasang, dan cara mematikannya.
- [ ] **Step 2:** Seluruh suite, `uv run ruff check .`, dan `uv run ruff format --check .` lulus.
- [ ] **Step 3: Commit** `docs(deploy): memasang pintu pengunjung`

## Yang tidak diselesaikan rencana ini

- Membuat hostname dan rute di Cloudflare, mengisi `deploy/.env`, dan memasang proxy. Itu langkah manual setelah merge, dengan izin pemilik.
- Catatan pemakaian per pengunjung.
- Jalur tanpa Cloudflare. Kontainer yang sama bisa dipakai nanti dengan membuka port di jaringan lab, tetapi pemeriksaan alamat proxy harus disesuaikan.
