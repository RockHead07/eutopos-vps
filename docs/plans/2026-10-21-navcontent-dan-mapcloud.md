# navcontent dan mapcloud untuk penyuntingan NavMesh: Rencana Implementasi

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Layanan menyajikan konten navigasi per area (`GET /navcontent`) dan awan titik peta dalam kerangka gedung (`GET /mapcloud`), dan admin memasang konten lewat `manage align`.

**Architecture:** Modul baru `server/navcontent.py` (validasi, gabung titik ukur dari CSV, router) menggantikan `server/navgraph.py` dengan pola yang sama. `server/mapcloud.py` berisi fungsi numpy murni yang mengubah titik model ke G dengan `align.json`, plus router yang membaca model dari `app.state.localizer`. `alignment.install` dan `manage align` menerima `--navcontent` dan `--reference-points`. `/navgraph` baru dihapus di Task 4, setelah APK baru terpasang.

**Tech Stack:** Python 3.12, FastAPI, numpy, pytest, pycolmap 4.2.1 (hanya di container dan tes opsional).

**Spec:** `D:\Dev\Projects\eutopos-mobile\docs\specs\2026-10-21-navmesh-authoring-design.md` bagian 5 dan 7. Rencana klien: `eutopos-mobile/docs/plans/2026-10-21-navmesh-authoring.md`.

## Global Constraints

- Kerangka G: tangan kanan, z ke atas, meter, lantai z = 0. Konten per area di `<maps>/<area_id>/navcontent.json`.
- `navcontent.json` skema 1: `schema`, `frame: "building"`, `units: "m"`, `agent` (`radius_m`, `height_m`, `step_height_m`, `max_slope_deg`), `floor` (`vertices` [[x,y,z]], `triangles` [[i,j,k]]), `targets` (`id`, `name`, lalu tepat salah satu: `x`,`y`,`z` atau `at_point`), `reference_points` (`id`, `x`, `y`).
- `/navcontent` dan `/mapcloud` di luar `/api`, tanpa identitas pengguna, sama seperti `/navgraph` dan `/localize` (Cloudflare Access service token di depan).
- Tidak ada endpoint tulis. Pemasangan hanya lewat `python -m server.manage align` di PC Lab.
- Penulisan atomik lewat `alignment._write_atomic`; berkas rusak berarti tidak ada yang disalin.
- Koordinat gedung, awan titik, dan berkas konten area nyata tidak pernah di-commit; tes memakai angka buatan.
- Commit dan push hanya atas perintah Bagus; langkah "Commit" adalah titik commit yang diusulkan. Tanpa atribusi AI. Teks tanpa em dash.
- Jangan merge saat uji lapangan, unggahan, atau pembangunan peta berjalan (autodeploy membuat ulang `api`).

## Review Focus

1. Konvensi kuaternion `/mapcloud` berbeda dari `Localizer.to_building` (xyzw vs wxyz, atau rotasi dibalik): awan titik di editor berputar terhadap pose ponsel, dan semua POI salah tempat tanpa galat apa pun. Dipatok di Task 3 dengan perbandingan langsung terhadap `pycolmap.Sim3d`.
2. Titik ukur dari CSV menimpa `reference_points` tetapi target `at_point` merujuk ID yang tidak ada di CSV: konten terpasang dengan target yatim. Dipatok di Task 2 (validasi diulang setelah penggabungan).
3. Segitiga dengan indeks sama (`[0,0,1]`) lolos validasi dan membuat bake kosong di ponsel. Dipatok di Task 1.
4. `/mapcloud` dipanggil saat versi aktif belum diselaraskan: harus 409 yang jelas, bukan titik dalam kerangka model yang disangka meter. Dipatok di Task 3.
5. CSV dengan koma desimal (`1,5`) dari laptop berlokal Indonesia: ditolak dengan nomor baris, bukan dibaca sebagai teks. Dipatok di Task 2 (memakai pembaca CSV yang sama dengan `navgraph`).

---

### Task 1: Validasi dan endpoint `navcontent`

**Files:**
- Create: `server/navcontent.py`
- Modify: `server/app.py` (sertakan `navcontent.router`; `navgraph.router` tetap sampai Task 4)
- Test: `tests/test_navcontent.py`

**Interfaces:**
- Consumes: `server.navgraph._number`, `server.navgraph.maps_root`.
- Produces: `FILE_NAME = "navcontent.json"`; `content_path(root: Path, area_id: str) -> Path` (menolak `area_id` yang keluar folder, sama dengan `navgraph.graph_path`); `validate(data) -> dict` (ValueError dengan alasan pertama); `router` dengan `GET /navcontent` yang mengembalikan `{"area_id", "map_version", "content"}`.

- [ ] **Step 1: Tulis tes yang gagal**

Pola mengikuti `tests/test_navgraph.py` (`broken(path, value)`, `client_for`, berkas di `tmp_path`).

```python
GOOD = {
    "schema": 1, "frame": "building", "units": "m",
    "agent": {"radius_m": 0.25, "height_m": 1.8, "step_height_m": 0.2, "max_slope_deg": 10},
    "floor": {"vertices": [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]], "triangles": [[0, 1, 2], [0, 2, 3]]},
    "targets": [
        {"id": "T01", "name": "Pintu Lab", "x": 3.2, "y": 1.1, "z": 0.0},
        {"id": "T02", "name": "Uji P02", "at_point": "P02"},
    ],
    "reference_points": [{"id": "P01", "x": 1.0, "y": 0.5}, {"id": "P02", "x": 3.0, "y": 2.5}],
}

def test_valid_content_is_returned_unchanged():
    assert navcontent.validate(copy.deepcopy(GOOD)) == GOOD

@pytest.mark.parametrize(("content", "words"), [
    (broken(["schema"], 2), "schema"),
    (broken(["frame"], "model"), "frame"),
    (broken(["units"], "cm"), "units"),
    (broken(["agent", "radius_m"], 0), "radius_m"),
    (broken(["floor", "triangles"], []), "triangles"),
    (broken(["floor", "vertices", 1], [4, 0]), "vertices"),
    (broken(["floor", "triangles", 0], [0, 1, 9]), "indeks"),
    (broken(["floor", "triangles", 0], [0, 0, 1]), "sama"),
    (broken(["targets", 1, "id"], "T01"), "ganda"),
    (broken(["targets", 0, "name"], ""), "name"),
    (broken(["targets", 1, "x"], 1.0), "salah satu"),
    (broken(["targets", 1, "at_point"], "P09"), "P09"),
    (broken(["reference_points", 1, "id"], "P01"), "ganda"),
])
def test_invalid_content_is_rejected_with_the_reason(content, words):
    with pytest.raises(ValueError, match=words):
        navcontent.validate(content)

def test_target_without_position_or_point_is_rejected():
    c = copy.deepcopy(GOOD); del c["targets"][1]["at_point"]
    with pytest.raises(ValueError, match="salah satu"):
        navcontent.validate(c)

def test_navcontent_serves_the_active_area(tmp_path, monkeypatch):  # 200, isi sama, area dan versi
def test_navcontent_missing_file_is_404(tmp_path, monkeypatch):
def test_navcontent_without_active_map_is_503(tmp_path, monkeypatch):
def test_navcontent_broken_file_is_500_with_reason(tmp_path, monkeypatch):
def test_content_path_refuses_area_ids_that_leave_the_maps_folder():  # "..", "a/b", ""
```

Tiga tes endpoint dan tes path ditulis seperti padanannya di `tests/test_navgraph.py` (baris 69 sampai 125), dengan `navcontent` dan `/navcontent`.

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `uv run pytest tests/test_navcontent.py -q`
Expected: FAIL, `ImportError: cannot import name 'navcontent'`.

- [ ] **Step 3: Tulis `server/navcontent.py`**

`validate` memeriksa urutan di daftar parametrize; pesan galat memuat kata yang diuji (misalnya `"segitiga 0: indeks 9 di luar 4 titik"`, `"segitiga 0: titik sama"`, `"target T02: isi tepat salah satu dari x,y,z atau at_point"`, `"target T02: at_point P09 tidak ada di reference_points"`). Router menyalin bentuk `navgraph.get_navgraph`.

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `uv run pytest tests/test_navcontent.py tests/test_navgraph.py -q`
Expected: semua PASS.

- [ ] **Step 5: Lint dan commit (titik commit yang diusulkan)**

```bash
uv run ruff check . && uv run ruff format --check .
git add server/navcontent.py server/app.py tests/test_navcontent.py
git commit -m "feat(server): serve per-area navcontent for NavMesh navigation"
```

### Task 2: Pemasangan lewat `manage align`

**Files:**
- Modify: `server/navcontent.py` (tambah `with_reference_points`)
- Modify: `server/alignment.py:83-111` (`install`)
- Modify: `server/manage.py:51-56` dan cabang `align`
- Test: `tests/test_alignment.py`, `tests/test_navcontent.py`
- Modify (repo lain, tidak di-commit di sini): `D:\Dev\Projects\pa-academic\tools\lapangan\pasang_area.sh`

**Interfaces:**
- Consumes: `navcontent.validate`, `navgraph._rows` (pembaca CSV yang sudah menolak kolom kosong).
- Produces: `with_reference_points(content: dict, points_csv: Path) -> dict` (salinan baru, `reference_points` diganti isi CSV, lalu `validate` ulang); `alignment.install(map_dir, run_name, area_dir, align_src, navgraph_src, navcontent_src=None, reference_points_csv=None)`; `manage align --navcontent PATH [--reference-points CSV]`.

**Ruling:** spesifikasi bagian 7c menulis perintah `manage navcontent --area`. Rencana ini memakai `manage align` yang sudah ada, karena area sudah diturunkan dari `--version` dan `pasang_area.sh` sudah memanggilnya. Isi pemeriksaannya sama.

- [ ] **Step 1: Tulis tes yang gagal**

```python
def test_reference_points_come_from_the_csv(tmp_path):
    csv = tmp_path / "rp.csv"; csv.write_text("point,x_m,y_m\nP01,1.0,0.5\nP02,3.5,2.5\n", encoding="utf-8")
    out = navcontent.with_reference_points(copy.deepcopy(GOOD), csv)
    assert out["reference_points"] == [{"id": "P01", "x": 1.0, "y": 0.5}, {"id": "P02", "x": 3.5, "y": 2.5}]

def test_csv_without_a_bound_point_is_rejected(tmp_path):  # CSV hanya P01, target T02 at_point P02 -> ValueError "P02"
def test_csv_comma_decimal_names_the_line(tmp_path):     # "P01,1,5,0.5" -> ValueError memuat "baris 2"
```

Di `tests/test_alignment.py`:

```python
def test_install_writes_navcontent_per_area(tmp_path):       # berkas di area_dir/navcontent.json, isi tervalidasi
def test_install_broken_navcontent_writes_nothing(tmp_path):   # align sah + navcontent rusak -> ValueError, align.json tidak ditulis
def test_reference_points_without_navcontent_is_rejected(tmp_path):  # ValueError "--navcontent"
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `uv run pytest tests/test_alignment.py tests/test_navcontent.py -q`
Expected: FAIL pada tes baru (`AttributeError: with_reference_points`, `TypeError` argumen `navcontent_src`).

- [ ] **Step 3: Implementasi**

`install` memvalidasi semua masukan dulu (termasuk `with_reference_points` bila CSV diberi), baru menulis, sesuai pola yang ada. Galat "tidak ada yang dipasang" kini menyebut `--navcontent` juga. `manage align` meneruskan dua argumen baru dan mencetak `dipasang: <path>`.

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `uv run pytest tests/test_alignment.py tests/test_navcontent.py tests/test_navgraph.py -q`
Expected: semua PASS.

- [ ] **Step 5: Perbarui `pasang_area.sh` (pa-academic, tidak di-commit di sini)**

Langkah 3 (navgraph dari `edges.csv`/`targets.csv`) diganti: bila `data/<area>/navcontent.json` ada, salin ke PC Lab dan pasang dengan `--navcontent ... --reference-points reference_points.csv`; bila tidak ada, lewati dengan pesan "navcontent belum diekspor dari Unity". Cek `/navcontent` HTTP 200 di langkah 5 menggantikan `/navgraph`. Jalankan `bash -n pasang_area.sh` (Expected: tanpa keluaran).

- [ ] **Step 6: Lint dan commit (titik commit yang diusulkan)**

```bash
uv run ruff check . && uv run ruff format --check .
git add server/navcontent.py server/alignment.py server/manage.py tests/test_alignment.py tests/test_navcontent.py
git commit -m "feat(server): install navcontent and reference points with manage align"
```

### Task 3: `GET /mapcloud`

**Files:**
- Create: `server/mapcloud.py`
- Modify: `server/app.py` (sertakan `mapcloud.router`)
- Test: `tests/test_mapcloud.py`

**Interfaces:**
- Consumes: `app.state.localizer` (`Localizer.model`: `pycolmap.Reconstruction`; `Localizer.align`: dict atau None), `app.state.area_id`, `app.state.map_version`.
- Produces: `to_building(xyz: np.ndarray, meter_from_model: dict) -> np.ndarray` (N x 3, `p_G = s * R(q_xyzw) * p + t`); `router` dengan `GET /mapcloud` yang mengembalikan `{"area_id", "map_version", "frame": "building", "units": "m", "points": [[x, y, z, r, g, b], ...], "cameras": [[x, y, z], ...]}`, koordinat dibulatkan 3 desimal, warna bilangan bulat 0 sampai 255.

- [ ] **Step 1: Tulis tes yang gagal**

```python
SIM = {"scale": 2.0, "rotation_xyzw": [0, 0, math.sqrt(0.5), math.sqrt(0.5)], "translation": [1, 0, 0]}

def test_to_building_scales_rotates_then_translates():
    out = mapcloud.to_building(np.array([[1.0, 0, 0]]), SIM)   # 90 derajat di sumbu z
    np.testing.assert_allclose(out, [[1.0, 2.0, 0.0]], atol=1e-9)

def test_to_building_matches_pycolmap_sim3d():
    pycolmap = pytest.importorskip("pycolmap")
    q = np.array([0.1, -0.7, 0.2, 0.68]); q /= np.linalg.norm(q)
    m = {"scale": 0.43, "rotation_xyzw": q.tolist(), "translation": [3.1, -0.9, 1.34]}
    p = np.array([[0.5, -1.2, 2.0], [3.0, 0.1, -0.4]])
    sim = pycolmap.Sim3d(m["scale"], pycolmap.Rotation3d(q), np.array(m["translation"]))
    np.testing.assert_allclose(mapcloud.to_building(p, m), sim * p, atol=1e-6)

def test_mapcloud_without_active_map_is_503():
def test_mapcloud_before_alignment_is_409():   # localizer palsu dengan align = None
def test_mapcloud_returns_points_colors_and_cameras():
    # localizer palsu: model.points3D = {1: SimpleNamespace(xyz=np.array([1.0, 0, 0]), color=np.array([255, 0, 10]))},
    # model.images = {1: <objek dengan projection_center() -> np.array([0, 0, 0])>}, align = {"meter_from_model": SIM}
    # Expected: points == [[1.0, 2.0, 0.0, 255, 0, 10]], cameras == [[1.0, 0.0, 0.0]]
```

`test_to_building_matches_pycolmap_sim3d` mematok konvensi yang sama dengan `Localizer.to_building` (Review Focus 1); di laptop tanpa pycolmap tes ini dilewati, di container dijalankan.

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `uv run pytest tests/test_mapcloud.py -q`
Expected: FAIL, `ImportError: cannot import name 'mapcloud'`.

- [ ] **Step 3: Implementasi**

Rotasi dari kuaternion xyzw ke matriks dengan numpy (tanpa scipy dan tanpa pycolmap di jalur utama). Router membaca `st.localizer`: None berarti 503, `align` None berarti 409 `"map version not aligned"`. Pusat kamera dari `image.projection_center()`; cek nama method itu di pycolmap 4.2.1 di worker (`docker exec eutopos-worker-1 python -c "import pycolmap; print(hasattr(pycolmap.Image, 'projection_center'))"`, Expected: `True`) sebelum memakainya.

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `uv run pytest tests/test_mapcloud.py -q`
Expected: PASS (tes pycolmap SKIPPED di laptop). Di CI (Docker test target) tes pycolmap ikut PASS.

- [ ] **Step 5: Lint dan commit (titik commit yang diusulkan)**

```bash
uv run ruff check . && uv run ruff format --check .
git add server/mapcloud.py server/app.py tests/test_mapcloud.py
git commit -m "feat(server): serve the map point cloud in the building frame for the Unity editor"
```

### Task 4: Pensiunkan `/navgraph` (setelah APK baru terpasang)

Prasyarat: Task 5 rencana klien selesai dan APK yang memakai `/navcontent` sudah terpasang di ponsel uji. Sebelum itu, APK yang terpasang masih membutuhkan `/navgraph`.

**Ruling:** spesifikasi bagian 7b menghapus `/navgraph` pada rilis yang sama. Rencana ini menundanya ke task terakhir supaya APK yang sedang dipakai uji lapangan tidak rusak setelah autodeploy.

**Files:**
- Delete: `tests/test_navgraph.py` (tes `_rows` yang masih dipakai dipindah ke `tests/test_navcontent.py`)
- Modify: `server/navgraph.py` (sisakan `_number`, `_rows`, `maps_root` atau pindahkan ke `navcontent.py` dan perbarui impor), `server/app.py`, `server/alignment.py`, `server/manage.py` (hapus `--navgraph`)

- [ ] **Step 1:** `grep -rn "navgraph" server tests deploy docs/ci-cd.md` dan catat setiap pemakaian.
- [ ] **Step 2:** Hapus router, `build`, CLI, dan argumen `--navgraph`; pindahkan helper yang masih dipakai.
- [ ] **Step 3:** Run: `uv run pytest -q`. Expected: semua PASS, dan `grep -rn "navgraph" server` hanya menyisakan komentar sejarah (atau kosong).
- [ ] **Step 4: Commit (titik commit yang diusulkan)**

```bash
git add -A server tests
git commit -m "refactor(server): retire /navgraph now that the app uses /navcontent"
```
