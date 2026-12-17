# Deploy layanan eutopos

Docker Compose menjalankan **PostgreSQL** dan **API** (FastAPI + hloc). Rancangan: spesifikasi
`docs/specs/2026-09-29-capture-and-map-pipeline-design.md` bagian 2, 11, dan 12.

## 1. Menyiapkan host Windows dengan WSL2 (sudah terbukti di PC lab, 2026-09-29)

PC lab: Windows 10 22H2 (19045), i7-10700K, RTX 3070, driver NVIDIA 616.92, hanya partisi C:.
Semua langkah di bawah sudah dijalankan dan lolos di sana.

**PowerShell sebagai Administrator:**

```powershell
wsl --install --no-distribution
# restart Windows
wsl --update
wsl --version                  # harus menampilkan "WSL version: 2.x"
wsl --install -d Ubuntu-24.04 --location C:\wsl\ubuntu
# buat username dan password Linux saat diminta, lalu "exit" kembali ke PowerShell
wsl -l -v                      # Ubuntu-24.04, VERSION 2
```

**Di dalam Ubuntu** (`wsl -d Ubuntu-24.04`):

```bash
nvidia-smi                     # RTX 3070 terlihat; JANGAN pasang driver NVIDIA Linux di WSL
systemctl is-system-running    # running

# Docker Engine (https://docs.docker.com/engine/install/ubuntu/)
sudo apt update
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER
# exit, lalu masuk lagi supaya grup docker berlaku
docker run --rm hello-world

# NVIDIA Container Toolkit, untuk varian GPU
# (https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt update
sudo apt install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
docker run --rm --gpus all ubuntu nvidia-smi   # RTX 3070 terlihat dari dalam container
```

Versi terpasang di PC lab: WSL 2.7.14, Docker 29.8.1, Compose 5.5.1, NVIDIA Container Toolkit 1.20.1.

**Jebakan yang ditemui:**
- `wsl.exe` bawaan Windows 10 tidak mengenal `--location`. Pasang WSL versi baru dulu
  (`--install --no-distribution`), restart, baru pasang Ubuntu.
- Perintah `wsl` hanya jalan di PowerShell, bukan di dalam Ubuntu.
- `wsl --manage ... --set-sparse true` ditolak WSL karena risiko kerusakan data. **Jangan** dipaksa
  dengan `--allow-unsafe`.
- **Jangan memakai git Linux pada salinan repo di `C:`** (akhir baris CRLF terbaca sebagai perubahan).
  Salinan untuk Docker di-clone terpisah di folder rumah Linux.
- Kalau Docker Desktop terpasang di host yang sama, matikan **Settings > Resources > WSL integration**
  untuk `Ubuntu-24.04` supaya perintah `docker`-nya tidak bentrok dengan Docker Engine.
- Unduhan dari Docker Hub kadang terputus (`connection reset by peer`). Ulangi. Kalau sering, tambahkan
  `"registry-mirrors": ["https://mirror.gcr.io"]` ke `/etc/docker/daemon.json` tanpa menghapus bagian
  `runtimes.nvidia`, lalu `sudo systemctl restart docker`.

## 2. Menjalankan layanan (di dalam Ubuntu)

```bash
git clone https://github.com/RockHead07/eutopos-vps.git ~/eutopos-vps
mkdir -p ~/eutopos-data/maps
# peta hasil spike/run.py, misalnya peta data contoh dari salinan Windows:
cp -r /mnt/c/Users/<user>/eutopos-vps/outputs/demo ~/eutopos-data/maps/demo

cd ~/eutopos-vps/deploy
cp .env.example .env
nano .env        # isi POSTGRES_PASSWORD dan EUTOPOS_MAPS_DIR=/home/<user>/eutopos-data/maps
docker compose up -d --build
docker compose logs -f api    # tunggu "Application startup complete"
```

Pertama kali menyala, `/health` menjawab `"status": "no_map"` karena belum ada versi peta aktif.
Daftarkan dan terbitkan peta, lalu muat ulang layanan:

```bash
docker compose exec api python -m server.manage register demo "Data contoh" /maps/demo --publish
docker compose restart api
curl localhost:8000/health
```

Varian GPU (pengembangan saja, bukan untuk angka klaim):

```bash
docker compose -f compose.yaml -f compose.gpu.yaml up -d --build
```

Bobot model (MegaLoc 915 MB, ALIKED, LightGlue) diunduh saat pertama menyala dan disimpan di volume
`cache`, jadi tidak diunduh ulang saat container dibuat ulang.

### Lokalisasi MapSet (opsional)

Buka MapSet dan pilih **Siapkan gedung**. Periksa usulan lantai dan tempatkan peta baru
pada lantai yang sesuai. Admin menyunting POI, tambalan, dan penghalang di lantai aktif.
Satu tambalan atau penghalang berlaku untuk semua peta yang bertumpang tindih di lantai itu.
Tautan lama ke editor area anggota yang sudah ditempatkan membuka lantai yang sesuai.

Periksa **Masalah** dan **Uji rute** pada draf tiap lantai. Tunggu penyimpanan dan penghitungan
selesai, lalu pilih **Terbitkan** dan periksa ringkasan seluruh gedung. **Riwayat terbitan**
bisa memulihkan versi yang dilayani tanpa mengganti draf. **Keluar dari mode gedung**
menghapus draf dan riwayat terbitan gedung setelah konfirmasi.

1. Siapkan MapSet dengan slug unik di antara semua gedung dan anggota dengan peta terbit,
   penyelarasan serta pose yang berlaku. Di `deploy/.env`, isi `EUTOPOS_MAPSET` dengan slug.
   Tetapkan `EUTOPOS_AREA` ke ID area induk untuk klien v1. V1 tetap mengikuti variabel ini.
2. Dari direktori `deploy/`, buat ulang layanan API agar membaca lingkungan terbaru dengan
   `docker compose up -d --no-deps --force-recreate api`. Gunakan berkas Compose yang sama
   seperti saat menyalakan layanan, termasuk varian GPU bila dipakai.
3. Periksa `GET /health`. Tunggu `map_set.revision` terisi. Pastikan `slug` sesuai,
   `error` bernilai `null`, semua anggota muncul di `members` dengan versi yang diharapkan,
   dan `skipped` kosong. Status utama tetap untuk v1. Bila belum siap, v2 menjawab 503.
4. Periksa `GET /v2/nav` untuk memastikan penggabungan area jalan per lantai sehat:
   - `issues` tingkat atas harus kosong; bila ada `no_walkable`, `invalid_walkable`, atau
     `no_floor_z`, terbitkan ulang area jalan atau lakukan bake pada area yang disebut.
   - Periksa `floors[].issues` pada tiap lantai: `island` menandakan potongan area jalan terpisah
     (minimal 1,0 m2, misalnya sambungan dua anggota belum bertumpang tindih), `target_far` atau
     `target_disconnected` menandakan tujuan jauh atau terputus dari komponen utama, dan
     `grid_too_large` menandakan pose anggota terlalu jauh sehingga `walkable` bernilai `null`.
   - Karena aturan gabungan memakai "walkable di salah satu anggota cukup", menutup area tumpang
     tindih membutuhkan kotak penghalang pada semua anggota yang meliputinya.

API menyegarkan daftar setiap 10 detik. Maksimal delapan anggota dalam urutan induk lalu
ID entri dilayani. Hanya `ok` dan `reference_changed` yang diterima. Periksa alasan pada
`skipped` untuk pose atau kalibrasi kedaluwarsa, folder hilang (`map_unavailable`),
kegagalan memuat (`load_failed`, dicoba lagi saat rencana berubah atau setelah 300 detik),
atau batas anggota (`member_limit`). Bila slug hilang atau ganda, lihat `map_set.error`.

Untuk mematikan, kosongkan `EUTOPOS_MAPSET` dan ulangi langkah 2. Pastikan `map_set`
bernilai `null` dan semua endpoint MapSet v2 (`/v2/localize`, `/v2/localize-multi`,
`/v2/nav`, `/v2/occluder.bin`) menjawab 404.

Halaman `/nav/` meminta `/v2/nav` lebih dulu. Jawaban 200 memilih MapSet. Hanya 404 yang
mengalihkan halaman ke `/navgraph` (v1). Saat server masih memuat peta (503) atau permintaan
gagal, tekan **Coba lagi**. Buka `/nav/?mapset=off` untuk membandingkan dengan v1 secara langsung.

Jika tersedia beberapa lantai, pilih lantai saat ini. Rute hanya mengikuti grid gabungan
selantai. Untuk tujuan di lantai lain, pindah tanpa melihat HP, lalu konfirmasi lantai di
layar. Selama menunggu, halaman menyembunyikan pin dan rute serta menghentikan pengiriman foto.

Di log, `gate` menandai fix yang ditolak sebelum JumpGuard. `lantai_lain` berarti lantai
jawaban berbeda dari pilihan pengguna, `tanpa_area_jalan` berarti anggota belum bisa
dirutekan. Untuk `peta_berubah` (revisi berbeda) atau `peta_tidak_dikenal` (anggota atau
versi tidak cocok), akhiri AR dan muat ulang halaman. Entri `mode: "lantai"` menandai
pergantian lantai oleh pengguna. Penjaga direset dan jawaban lama diabaikan tanpa menutup AR.

#### Isi navigasi terkelola

Admin dapat menyiapkan lantai melalui `POST /api/map-sets/{id}/content/setup`. Penyiapan
menyalin isi lama ke draf MapSet. Anggota yang sudah ditempatkan di lantai menolak
suntingan per area dengan 409. Pengunjung tetap menerima navigasi lama sampai terbit
pertama melalui `POST /api/map-sets/{id}/content/publish`. Endpoint v1 tetap memakai data area.

Untuk memulihkan terbitan lama tanpa mengubah draf, kirim `revision` dan `publication_id`
ke `POST /api/map-sets/{id}/content/revert`. Untuk kembali sepenuhnya ke cara per peta,
ambil `revision` terbaru lewat `GET /api/map-sets/{id}/content`, lalu sebagai admin kirim
`DELETE /api/map-sets/{id}/content` dengan `Content-Type: application/json` dan badan
`{"revision": N}` (ganti N dengan angka tersebut). Tindakan ini menghapus seluruh draf dan
riwayat publikasi MapSet. Isi asli per peta tetap tersedia dan bisa disunting lagi.
Bila respons 409 menyatakan revisi basi, periksa ulang draf sebelum mengulang.

## 3. Jebakan saat pertama menjalankan layanan (PC lab, 2026-09-30)

Semua sudah diperbaiki di kode atau konfigurasi. Dicatat supaya tidak diulang saat memindah server.

| Gejala | Penyebab | Perbaikan |
|---|---|---|
| Container API terus restart, log kosong di awal | `alembic` tidak menemukan paket `server` (folder kerja tidak masuk `sys.path`). Uji pytest tidak menangkap karena pytest menambah path sendiri | `prepend_sys_path = %(here)s/..` dan `path_separator = os` di `server/alembic.ini`. Uji `test_migration_cli_runs_like_the_container` menjalankan perintah `alembic` persis seperti container |
| `RuntimeError: Missing dependencies: huggingface_hub, safetensors` | Kode MegaLoc di torch hub mensyaratkan keduanya. Di lingkungan spike keduanya dipasang manual, tidak pernah tercatat di `pyproject.toml` | Dideklarasikan di `pyproject.toml` dan `uv.lock` |
| (Tidak sempat terjadi) layanan macet menunggu jawaban y/N | `torch.hub.load` bawaan bertanya "percaya repo ini?" untuk MegaLoc | `server/localizer.py` menandai `gmberton_MegaLoc` tepercaya secara eksplisit |
| `files do not exist at "/maps/demo/kp1024-r1024/sfm"` | `EUTOPOS_MAPS_DIR` di `.env` masih contoh `/home/USER/...`. Bind bentuk pendek diam-diam membuat folder kosong milik root sebagai `/maps` | `compose.yaml` memakai bind panjang dengan `create_host_path: false` (compose menolak menyala). `server.manage register` dan `Localizer` memeriksa berkas peta lebih dulu dan menyebut berkas yang tidak ada |
| Build GPU gagal: `Failed to download nvidia-nvtx ... operation timed out` (2026-10-01) | Roda CUDA ±3 GB lewat jaringan lab. Batas baca uv 30 s dan puluhan unduhan paralel | `Dockerfile`: `UV_HTTP_TIMEOUT=300`, `UV_CONCURRENT_DOWNLOADS=4`, dan cache mount uv di setiap `uv pip install`, jadi build ulang melanjutkan unduhan yang sudah selesai |
| Rahasia hook terlihat di log (2026-10-03) | tusd mencetak alamat hook lengkap, termasuk `?key=<TUS_HOOK_SECRET>`, setiap kali menyala | Jangan menempel bagian awal `docker compose logs tusd` ke mana pun. Kalau terlanjur: `sed -i "s/^TUS_HOOK_SECRET=.*/TUS_HOOK_SECRET=$(openssl rand -hex 32)/" .env` lalu `docker compose up -d` (membuat ulang `api` dan `tusd`) |
| Build atau `compose up` mati dengan `fatal error: fault` dan `SIGBUS: bus error` (2026-10-02) | Disk C: penuh (sisa 0,18 GB). Disk virtual WSL tidak bisa tumbuh. Cache build Docker bisa mencapai 40 GB lebih | Kosongkan C: (sisakan minimal 30 GB sebelum build besar). `docker system df` untuk melihat ukuran. `docker builder prune` membebaskan cache build, tetapi build berikutnya yang mengubah dependensi mengunduh ulang PyTorch CUDA (±46 menit) |
| Pekerjaan gagal di tahap `build`: `unable to allocate shared memory(shm) ... No space left on device` (2026-10-01) | `DataLoader` PyTorch di hloc memakai `/dev/shm`, bawaannya hanya 64 MB di container | `shm_size: "2gb"` di layanan `worker` (`compose.yaml`) |

**Cara memeriksa isi yang terlihat dari dalam container** tanpa menjalankan layanan:

```bash
docker compose run --rm --no-deps --entrypoint ls api -la /maps
```

## 4. Antrean bangun peta (pekerja)

Pekerja (`worker`) mengambil pekerjaan dari tabel `map_job`, mengekstrak frame, membangun peta
dengan GPU (`run.py --seq 10`), membuat laporan dan tampilan 3D (`inspect_map.py`), lalu mendaftarkan
versi kandidat. Masukan berupa video atau folder frame di dalam `EUTOPOS_DATA_DIR`, terlihat sebagai
`/data` di container pekerja (perintah `job` dijalankan di `worker`, bukan `api`, karena hanya
pekerja yang memasang `/data`). Isi `EUTOPOS_DATA_DIR` di `deploy/.env` dulu (lihat `.env.example`).

```bash
mkdir -p ~/eutopos-data/work/inbox
cp -r /mnt/c/Users/<user>/eutopos-vps/data/floor10-v1 ~/eutopos-data/work/inbox/
docker compose -f compose.yaml -f compose.gpu.yaml up -d --build
docker compose exec worker python -m server.manage job floor10 "Lantai 10" \
  --map /data/inbox/floor10-v1/mapping --query /data/inbox/floor10-v1/query
docker compose exec worker python -m server.manage jobs        # pantau status dan tahap
docker compose logs -f worker                                # log pekerja
docker compose exec api python -m server.manage publish <versi id>
docker compose restart api                                   # muat peta baru
```

Hasil per pekerjaan: peta di `/maps/<area>/job-<id>/` (berisi `report.html` tampilan 3D dan
`inspect.json`), log di `/data/jobs/<id>/log.txt`. Video di folder `uploads/` (unggahan website)
dihapus setelah diekstrak. Berkas yang diberikan lewat perintah di atas tidak pernah dihapus.

Kalau pekerja mati di tengah pekerjaan (misalnya `docker compose restart worker`), pekerjaan itu
ditandai `failed` saat pekerja menyala lagi. Antrekan ulang dengan perintah yang sama.

### Menyelaraskan peta ke meter dan memasang graf navigasi

Foto titik acuan (`P07_xp.jpg`, ...) dilokalisasi terhadap peta yang sedang dilayani, tanpa
membangun ulang peta; hasilnya dibaca `spike/eval_meter.py`, yang mencetak galat posisi dan arah
hadap serta menulis `align.json` di samping `results.csv`:

```bash
python spike/localize_photos.py data/lab10/query-pagi --out outputs/lab10/pagi/results.csv
python spike/eval_meter.py outputs/lab10/pagi/results.csv data/lab10/reference_points.csv
```

`localize_photos.py` membaca token dari `CF_ACCESS_CLIENT_ID` dan `CF_ACCESS_CLIENT_SECRET`. Di
dalam compose, `EUTOPOS_URL=http://api:8000` melewati Access. Setelah itu buat `navgraph.json` dari
lembar lapangan. Koordinat simpul diambil dari `reference_points.csv`, jadi
tidak ada salinan tangan; `edges.csv` (`a,b`, satu sisi lorong per baris) dan `targets.csv`
(`node,name`) ditulis sendiri:

```bash
python -m server.navgraph build reference_points.csv edges.csv targets.csv navgraph.json
```

Lalu pasang keduanya dari container `worker` (di container `api`, `/maps` hanya-baca):

```bash
docker compose exec worker python -m server.manage align --version <id> \
  --align /data/eval/align.json --navgraph /data/eval/navgraph.json
```

Berkas rusak ditolak dan tidak ada yang disalin. `align.json` terikat pada versi peta itu: peta
yang dibangun ulang kembali "belum diselaraskan". Layanan memeriksa `align.json` di setiap permintaan
dan memakai berkas baru tanpa restart (`/health` menunjukkan `aligned: true`); berkas rusak tidak
menggantikan penyelarasan terakhir yang sah.
`navgraph.json` dibaca langsung tiap
permintaan `GET /navgraph`. Koordinat titik acuan dan graf tidak di-commit.

## 5. Unggahan video (tusd)

Unggahan memakai protokol tus lewat container `tusd`, dengan hook ke `api` yang memeriksa identitas
Cloudflare Access dan mencatat video ke pekerjaan. Tanpa `CF_ACCESS_TEAM_DOMAIN` dan `CF_ACCESS_AUD`,
`/api/*` dan unggahan menjawab 503, sedangkan `/localize` dan `/health` tetap jalan. Sebelum Tunnel
(PR 4) ada, uji dari dalam PC lab dengan `EUTOPOS_DEV_NO_AUTH=1` di `deploy/.env`, lalu kembalikan ke
`0`.

Kanal hook dari tusd ke `api` dijaga rahasia bersama `TUS_HOOK_SECRET` (port `api` terbuka di
jaringan lab, hook palsu bisa merusak pekerjaan). tusd dan `api` hanya memasang folder `uploads/`.

```bash
mkdir -p ~/eutopos-data/work/uploads
echo "TUS_HOOK_SECRET=$(openssl rand -hex 32)" >> deploy/.env
docker compose -f compose.yaml -f compose.gpu.yaml up -d --build
docker compose exec worker python -m server.upload_client floor10 "Lantai 10" \
  peta:/data/inbox/floor10-20261001-loop/loop-inward.mp4
docker compose exec worker python -m server.manage jobs
```

Klien mengunggah dalam potongan 50 MiB, sama dengan dashboard nanti (batas Cloudflare Free 100 MB
per permintaan). Video unggahan dihapus pekerja setelah frame diekstrak. Pekerjaan `uploading` lebih
dari 24 jam ditandai gagal dan sisa unggahannya dihapus. Pekerjaan yang gagal juga menghapus video
unggahannya (v1 tidak punya tombol ulangi, jadi video tidak ditinggal di disk).

## 6. Akses dari internet (Cloudflare Tunnel + Access)

Sudah dibuat di akun Cloudflare pemilik (2026-10-02, lewat `cf` CLI). Perubahan rute atau daftar
pengguna dilakukan di Cloudflare, bukan di repo ini:

| Bagian | Isi |
|---|---|
| Tunnel `eutopos-pclab` | Dikelola remote dari Cloudflare. Terpisah dari tunnel proyek lain |
| Rute | `eutopos.rockhead07.tech`: `/internal/*` 404, `/files/*` ke `tusd:8080`, sisanya ke `api:8000`. `ssh-eutopos.rockhead07.tech` ke `ssh://host.docker.internal:22` (bagian 8). Hostname lain 404 |
| Pagar kedua | `originRequest.access` (`required`, tim, AUD): tunnel menolak permintaan tanpa JWT Access yang sah. Rute SSH memakai AUD aplikasinya sendiri |
| Aplikasi Access `eutopos` | Self-hosted, login kode email (One-time PIN) saja, sesi 720 jam, kebijakan Allow berisi daftar email |
| Aplikasi Access `eutopos-ssh` | Sama, untuk hostname SSH, sesi 24 jam, Allow hanya pemilik |
| DNS | CNAME `eutopos` dan `ssh-eutopos` ke tunnel, proxied |

**Isi `deploy/.env` di PC lab** (ketiganya tidak pernah masuk repo atau chat):

```text
CF_ACCESS_TEAM_DOMAIN=https://<team>.cloudflareaccess.com
CF_ACCESS_AUD=<AUD tag: Zero Trust, Access controls, Applications, eutopos>
TUNNEL_TOKEN=<rahasia: Networks, Tunnels, eutopos-pclab, Configure, teks setelah --token>
COMPOSE_FILE=compose.yaml:compose.gpu.yaml:compose.tunnel.yaml
```

Dengan `COMPOSE_FILE`, perintah cukup `docker compose up -d` tanpa deretan `-f`.

```bash
docker compose up -d
docker compose logs cloudflared | grep -i "registered tunnel connection"   # minimal satu koneksi
curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8000/api/jobs   # 401: tanpa token Access
```

Lalu buka `https://eutopos.rockhead07.tech/health` di browser: Cloudflare meminta email, mengirim kode,
lalu tampil JSON layanan.

Port `api` hanya terikat ke `127.0.0.1`, jadi tidak lagi terlihat dari jaringan lab. Dari luar mesin,
satu-satunya jalan masuk adalah Tunnel.

**Menambah pengguna:** tambahkan email ke kebijakan Allow aplikasi Access `eutopos` (dashboard Zero
Trust atau `cf zero-trust access applications update`). Kode hanya dikirim ke email yang terdaftar.

**Mengunggah dari laptop tanpa browser** (butuh `cloudflared` terpasang di laptop):

```bash
cloudflared access login https://eutopos.rockhead07.tech
export CF_ACCESS_TOKEN=$(cloudflared access token -app=https://eutopos.rockhead07.tech)
python -m server.upload_client floor10 "Lantai 10" peta:video.mp4 \
  --api https://eutopos.rockhead07.tech --tus https://eutopos.rockhead07.tech/files/
```

## 7. Dashboard

`https://eutopos.rockhead07.tech/` setelah login kode email. Dibangun `next build` di Dockerfile dan
disajikan `api` dari `web/out`.

| Halaman | Isi |
|---|---|
| `/` | Overview: peta yang dilayani, persen foto uji diterima per pekerjaan, jumlah pekerjaan per status, ringkasan peta terbaru |
| `/jobs/` | Daftar pekerjaan, status diperbarui tiap 5 detik |
| `/new/` | Pilih area, tambah video, tentukan peran (peta atau uji), unggah dengan progress |
| `/job/?id=N` | Status, ringkasan peta, galat, tampilan 3D, tombol **Publish** |
| `/maps/` | Versi per area, versi yang dilayani, **Publish** atau **Restore** |

**Publish** (Terbitkan) memuat peta baru di latar. Selama memuat, `/localize` tetap memakai peta lama dan tombol
**Publish** nonaktif. Versi baru ditulis aktif di database hanya setelah berhasil dimuat. Kalau gagal
(misalnya GPU penuh karena pekerja sedang membangun peta), database tidak berubah, peta lama tetap
dipakai, galatnya tampil di `/maps/`, dan versi itu bisa diterbitkan lagi nanti. Layanan hanya memuat
ulang untuk area `EUTOPOS_AREA`; versi area lain hanya ditandai aktif di database.

Kalau peta aktif gagal dimuat saat `api` menyala, `api` tetap menyala tanpa peta (`/localize` 503) dan
galatnya tampil di `/maps/`. Terbitkan versi lain dari sana dengan **Publish**.

Pengembangan di laptop: `cd web && npm install && npm run build` (pemeriksaan tipe). Data hanya muncul
lewat layanan sungguhan (`npm run dev` menampilkan halaman dengan galat 404 dari `/api`).

## 8. Menyala sendiri setelah boot, dan SSH (PC lab, 2026-10-03)

**Autostart.** WSL tidak menyala sendiri saat Windows boot, dan `exit` di terminal Ubuntu terakhir mematikan
seluruh layanan. Task Scheduler Windows `WSL-Ubuntu-Autostart` menahannya tetap hidup:

| Pengaturan | Nilai |
|---|---|
| Trigger | At startup |
| Akun | pengguna Windows pemilik distro (bukan SYSTEM: distro WSL terikat ke akun pengguna) |
| Mode | Run whether user is logged on or not; password disimpan. Akun Microsoft: password akun Microsoft, bukan PIN |
| Aksi | `wsl.exe -d Ubuntu-24.04 --exec sleep infinity` |
| Settings | batas waktu dimatikan (PT0S; bawaan 3 hari akan menghentikannya), boleh jalan dengan baterai, IgnoreNew, restart 3x tiap 1 menit |

Trigger boot dan password hanya bisa disimpan dari Task Scheduler yang dibuka **Run as administrator**.
Untuk maintenance, hentikan task dulu: kalau WSL dimatikan saat task berjalan, restart otomatis menyalakannya
lagi satu menit kemudian.

```powershell
Stop-ScheduledTask -TaskName WSL-Ubuntu-Autostart; wsl --terminate Ubuntu-24.04; wsl -l -v   # Stopped
Start-ScheduledTask -TaskName WSL-Ubuntu-Autostart
(Get-ScheduledTask WSL-Ubuntu-Autostart).State; (Get-ScheduledTaskInfo WSL-Ubuntu-Autostart).LastTaskResult  # Running, 267009
```

Bukti 2026-10-03: setelah restart, tunnel tersambung kembali sebelum ada yang login.

**SSH.** `openssh-server` di Ubuntu, hanya kunci. Drop-in `/etc/ssh/sshd_config.d/01-eutopos.conf`
(nama `01-` supaya dibaca sebelum `50-cloud-init.conf`):

```text
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
AllowUsers <pengguna-linux>
```

Kunci publik laptop di `~/.ssh/authorized_keys` (mode 600, folder 700). Tidak ada port yang dibuka ke
jaringan: laptop masuk lewat Tunnel dan Access, sama seperti dashboard. Di laptop (butuh `cloudflared`),
`~/.ssh/config`:

```text
Host eutopos-pclab
  HostName ssh-eutopos.rockhead07.tech
  User <pengguna-linux>
  IdentityFile ~/.ssh/id_ed25519_eutopos
  IdentitiesOnly yes
  ProxyCommand cloudflared access ssh --hostname %h
```

Lalu `ssh eutopos-pclab`. Percobaan pertama membuka browser untuk kode email Access (sesi 24 jam). SSH
hanya untuk manusia; deploy otomatis tidak memakai kunci ini.

**Tahu saat PC lab mati (2026-10-17).** PC lab sempat mati semalaman tanpa ada yang tahu (16 Okt; yang
terlihat hanya Error 1033 di dashboard). Sekarang ada Notification policy Cloudflare jenis Tunnel Health
Alert, hanya untuk terowongan `eutopos-pclab`, dikirim ke email pemilik akun. Email datang saat status
terowongan berubah, baik turun (Down, Degraded) maupun pulih (Healthy). Dibuat dengan:

```bash
cf alerting policies create --body '{"name":"eutopos-pclab tunnel down","alert_type":"tunnel_health_event","enabled":true,"filters":{"tunnel_id":["<id terowongan>"]},"mechanisms":{"email":[{"id":"<email>"}]}}'
```

ID terowongan dari `cf tunnels list`. Cegahnya tetap di BIOS (*Restore on AC Power Loss* = Power On) dan
Windows (Sleep = Never); notifikasi hanya memberi tahu.

## 9. Deploy otomatis dari `main` (CD, 2026-10-04)

PC lab menarik sendiri: timer systemd tiap 5 menit menjalankan `deploy/autodeploy.sh`. Commit baru di
`main` di-deploy hanya kalau ketiga check CI lulus di commit itu, tidak ada pekerjaan bangun peta yang
`running`, dan checkout PC lab berada di `main` tanpa perubahan. Gagal build: kembali ke commit lama.
Gagal `/health` setelah start: rollback, dan commit itu tidak dicoba lagi. Rancangan dan batasannya
(migrasi database tidak ikut di-rollback): `docs/specs/2026-10-04-pull-deploy-design.md`.

**Pasang sekali** (di Ubuntu, `sudo` meminta password Linux):

```bash
cd ~/eutopos-vps && deploy/autodeploy.sh --dry-run    # cek dulu: "up to date at ..." atau alasan menunggu
sudo cp deploy/systemd/eutopos-deploy@.service deploy/systemd/eutopos-deploy@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now "eutopos-deploy@$USER.timer"
```

Berkas di `deploy/systemd/` tidak ikut ter-deploy: ulangi dua perintah `sudo` pertama setelah berkas itu
berubah.

```bash
systemctl list-timers 'eutopos-deploy@*'          # kapan cek berikutnya
journalctl -u "eutopos-deploy@$USER" -n 50         # riwayat: deploying, deployed, wait, rollback
deploy/autodeploy.sh --dry-run                     # alasan commit terbaru belum di-deploy
```

**Bekerja manual di PC lab** (pindah cabang, mengubah berkas): timer otomatis berhenti mengubah apa pun
selama checkout bukan `main` yang bersih. Untuk menghentikannya sama sekali:
`sudo systemctl disable --now "eutopos-deploy@$USER.timer"`.

## 10. Layanan Pekerja Splat (splat-worker)

Layanan `splat-worker` membangun Gaussian Splat (3DGS) secara otomatis saat peta selesai dibangun.
Layanan ini memuat gsplat 1.5.3, `@playcanvas/splat-transform` 3.10.3, dan modul orkestrasi `server.splat_worker`.

* **Status di produksi**: opt-in. Layanan memakai profil `splat`, jadi `docker compose build` dan `up` (termasuk
  `autodeploy.sh`) TIDAK membangun atau menyalakannya.
* **Mengaktifkan (dua saklar, selalu bersamaan)** di `deploy/.env`:
  ```
  COMPOSE_PROFILES=splat
  EUTOPOS_SPLAT_AUTO=1
  ```
  `COMPOSE_PROFILES=splat` menyalakan pekerja splat. `EUTOPOS_SPLAT_AUTO=1` membuat `worker` mengantre pekerjaan
  3D otomatis setiap peta baru selesai (bawaan 0). Jangan menyalakan saklar kedua tanpa yang pertama: antrean 3D
  menumpuk tanpa pekerja dan menahan penghapusan versi. Menyalakan hanya yang pertama aman (hanya tombol
  "Bangun ulang 3D" admin yang mengantre). Sesudah mengubah `.env`: `docker compose up -d --build`.
* **Awas**: jangan menekan "Bangun ulang 3D" sebelum `COMPOSE_PROFILES=splat` aktif. Tanpa pekerja, pekerjaan
  berstatus queued dan menahan penghapusan versi itu sampai pekerja menyala. Pekerjaan peta yang antre saat
  pelatihan berjalan menunggu kunci GPU sampai pelatihan selesai (sekitar 16 menit pada 401 frame).
* **Pratinjau untuk peta yang sudah ada**: pemicu otomatis hanya untuk peta BARU. Untuk versi yang sudah terbit,
  admin menekan "Bangun ulang 3D" di halaman Versi peta (butuh frame; versi dari CLI tanpa frame ditolak).
* **Perilaku**: satu pekerjaan sekaligus; peta didahulukan (pekerjaan 3D menunggu selama ada pekerjaan peta
  queued atau running); pelatihan berbagi GPU dengan lokalisasi lewat kunci GPU bersama (`pg_advisory_lock`).
  Sebelum melatih, VRAM bebas diperiksa: kurang dari 4.096 MiB gagal dengan pesan jelas (coba lagi lewat tombol
  bangun ulang). RAM kontainer dibatasi 8 GB.
* **Terukur (PC lab RTX 3070 8 GB, 401 frame, 30.000 langkah, 10 Nov 2026)**: total 942 detik (pelatihan 875 detik),
  VRAM tambahan sekitar 2 GB di atas lokalisasi produksi (1,4 GB), RAM sekitar 2 GB, hasil 7,7 MB (657.978
  Gaussian setelah pangkas L1 23,8%). Lantai dengan ribuan frame belum diukur.
* **Kebutuhan disk**: Image berukuran sekitar 24-30 GB (lapisan PyTorch 2.4.0 devel CUDA 12.1 dan cache JIT). Pastikan host memiliki ruang disk bebas minimal 35 GB.
* **Cara membangun image**:
  ```bash
  docker build -f deploy/Dockerfile.splat -t eutopos-splat-worker:dev .
  ```
* **Migrasi database**: Memerlukan migrasi `0007_splat_job.py`. Migrasi diterapkan otomatis oleh layanan `api` saat container `api` dinyalakan ulang sesudah deploy.

### Pekerja Mesh (mesh-worker)

Layanan `mesh-worker` membangun `mesh.glb` bertekstur (resep 12b: pycolmap-cuda12 4.2.1 dan OpenMVS v2.4.0) untuk setiap versi peta yang sudah selaras agar editor 3D langsung bisa dipakai.

* **Status di produksi**: opt-in dan tidak aktif sampai Bagus menyalakannya. Layanan memakai profil `mesh`, jadi `autodeploy.sh` tidak membangun atau menyalakannya secara bawaan.
* **Mengaktifkan**: sertakan `mesh` di `COMPOSE_PROFILES` dan setel `EUTOPOS_MESH_AUTO=1` di `deploy/.env` (selalu bersamaan; menyalakan `EUTOPOS_MESH_AUTO=1` tanpa pekerja membuat antrean menumpuk).
* **Kebutuhan sumber daya**: ukuran image sekitar 2 GB; batas memori kontainer 11 GB (`mem_limit` dan `memswap_limit`).
* **Impor manual (`manage mesh import`)**: mesh yang diimpor lewat CLI dicatat sebagai pekerjaan `done` (`stage = "import"`) dengan hash penyelarasan saat itu, sehingga tidak ditimpa otomatis dan hanya dibangun ulang bila penyelarasan berubah atau admin meminta bangun ulang.

### Peta dari Pose ARCore (`EUTOPOS_POSED_SFM`)

Layanan `worker` mendukung variabel lingkungan `EUTOPOS_POSED_SFM` di `deploy/.env` (bawaan `0`, mati).

* **Fungsi**: bila disetel ke `1` (atau `true`/`yes`/`on`), `worker` meneruskan `capture/frames.jsonl` ke `spike/run.py --arcore-poses` untuk unggahan aplikasi Capture, sehingga peta dibangun lewat triangulasi pose tetap dan BA berprior (bukan SfM inkremental). Unggahan video biasa tanpa `frames.jsonl` tetap berjalan lewat jalur lama tanpa opsi ini.
* **Fallback otomatis**: bila berkas pose tidak terbaca, ada foto peta tanpa pose, intrinsik `K` hilang, atau ukuran `K` tidak cocok dengan ukuran foto, `spike/run.py` otomatis kembali ke SfM inkremental dan mencatat `mapper: "incremental"` beserta alasan di `posed_fallback` pada `summary.json` (sekaligus mencetaknya ke log pekerjaan).
* **Bangun ulang pekerjaan Capture lama:** jalankan dari container `worker` (butuh `/data` dan `/maps`):
  ```bash
  docker compose exec worker python -m server.manage rebuild <job_id> [--name "Nama Area"]
  ```
  Perintah ini membungkus foto di `/data/jobs/<job_id>/dataset` bersama `capture/frames.jsonl` lama ke format paket foto ZIP yang sama dengan unggahan aplikasi lalu mengantrekan pekerjaan baru di area yang sama tanpa mengubah pekerjaan atau peta lama. Pekerjaan yang masih `queued`/`running` atau kehilangan foto/`frames.jsonl` ditolak dengan pesan jelas.

## 11. Pintu khusus pengunjung (`/nav/`)

Layanan `visitor` (`deploy/compose.visitor.yaml`) membuka halaman navigasi AR `/nav/` lewat hostname terpisah tanpa login Cloudflare Access, sambil menutup dashboard, unggahan, dan rute internal dengan daftar putih ketat. Kontainer ini tidak membuka port ke host dan gagal tertutup (`403`) bila `EUTOPOS_VISITOR_PROXY` kosong atau salah tulis, sementara status kesehatannya tetap `healthy` agar deploy otomatis tidak batal.

### 1. Atur `deploy/.env`

Tambahkan `compose.visitor.yaml` ke `COMPOSE_FILE` dan isi `EUTOPOS_VISITOR_PROXY` dengan alamat IP atau CIDR proxy di depan Cloudflare (contoh memakai rentang dokumentasi `203.0.113.0/24`; bisa IPv4 atau IPv6):

```text
COMPOSE_FILE=compose.yaml:compose.gpu.yaml:compose.tunnel.yaml:compose.visitor.yaml
EUTOPOS_VISITOR_PROXY=203.0.113.0/24
```

Lalu nyalakan layanan:

```bash
cd ~/eutopos-vps/deploy
docker compose up -d
```

### 2. Tambahkan rute tunnel di Cloudflare

Di konfigurasi tunnel yang sama, tambahkan hostname pengunjung (contoh `nav.example.org`) menuju `http://visitor:8080`:

* **Tanpa aplikasi Access** pada hostname pengunjung agar pengunjung langsung membuka `/nav/`.
* **Jangan ubah rute lama** (dashboard dan SSH tetap memakai hostname masing-masing di belakang Access).

### 3. Konfigurasi proxy di depan Cloudflare

Ponsel mengakses domain proxy lewat **HTTPS** (wajib: akses kamera dan WebXR ditolak browser pada HTTP biasa). Proxy meneruskan ke hostname tunnel pengunjung dengan `Host` dan SNI yang cocok, serta **menimpa** `X-Forwarded-For` memakai `$remote_addr` (bukan `$proxy_add_x_forwarded_for`) agar pembatas laju per pengunjung tidak bisa diakali lewat header palsu dari ponsel. Kedua nama harus berbeda: `nav.example.org` adalah hostname tunnel di atas, sedangkan `kunjungan.example.org` adalah domain proxy yang dibuka ponsel. Bila sama, proxy memanggil dirinya sendiri:

```nginx
server {
    listen 443 ssl http2;
    server_name kunjungan.example.org;

    # Sertifikat TLS domain pengunjung dipasang di sini.
    client_max_body_size 8m;

    location / {
        proxy_pass https://nav.example.org;
        proxy_http_version 1.1;
        proxy_set_header Host nav.example.org;
        proxy_ssl_server_name on;
        proxy_ssl_name nav.example.org;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 60s;
        proxy_send_timeout 60s;
    }
}
```

### 4. Pemeriksaan setelah dipasang

```bash
# Pastikan kontainer visitor sehat dan tidak membuka port host
docker compose ps visitor

# Lewat domain pengunjung (melalui proxy HTTPS):
curl -sI https://kunjungan.example.org/           # 302 dengan Location: /nav/
curl -sI https://kunjungan.example.org/nav/       # 200
curl -sI https://kunjungan.example.org/api/jobs   # 404
curl -sI https://kunjungan.example.org/docs       # 404
```

Permintaan langsung ke hostname tunnel pengunjung tanpa melalui IP di `EUTOPOS_VISITOR_PROXY` harus menjawab `403`. Untuk menguji seluruh perilaku secara lokal memakai Docker tanpa menyentuh server produksi:

```bash
uv run python deploy/visitor/uji.py
```

### 5. Cara mematikan

* **Menutup akses sementara tanpa mencabut layanan:** kosongkan atau hapus `EUTOPOS_VISITOR_PROXY` di `deploy/.env`, lalu jalankan `docker compose up -d visitor`. Semua permintaan langsung dijawab `403` sementara kontainer tetap sehat.
* **Mematikan layanan penuh:** hapus `:compose.visitor.yaml` dari `COMPOSE_FILE` di `deploy/.env`, jalankan `docker compose up -d --remove-orphans`, dan hapus rute hostname pengunjung di Cloudflare Tunnel.
