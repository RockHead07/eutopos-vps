# Pose lantai dan bentuk tangga dari pemindaian (rencana implementasi)

**Status:** dieksekusi. Server merged sebagai PR #161 dan #163, editor sebagai PR #164 (2026-12-18). Belum dicoba di tangga sungguhan di PC lab.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin memilih satu sampai lima pemindaian tangga, lalu mendapat usulan pose lantai dan bentuk tangga tanpa mengukur apa pun.

**Architecture:** Fungsi murni menghitung tingkat lantai, bentuk tangga, dan gabungan pose. Pekerja latar di proses api mencocokkan foto tiap lantai ke petanya dengan `register_pairs` yang ada, lalu menyimpan usulan. Editor menampilkan usulan dan menerapkannya lewat jalur yang sudah ada.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, Alembic, numpy, h5py, pytest. TypeScript, PlayCanvas, `node --test`. Tanpa dependensi baru.

**Spec:** `docs/specs/2026-12-17-isi-tangga-dari-pemindaian-design.md`. Bila bertentangan, spec yang menang.

**Pembagian:** Task 0 sampai 3 (server) adalah tiket 37. Task 4 sampai 6 (editor) adalah tiket 38.

## Global Constraints

- Angka tetap: pita tingkat 0,25 m; beda tinggi 2 sampai 6 m; mulut tangga dikenali dalam 0,2 m dari tingkat; bagian datar berentang paling banyak 0,3 m dan sepanjang paling sedikit 1,2 m; dua bordes digabung bila tingginya sama dalam 0,15 m; pelacakan putus paling jauh 2 m; selisih antar pemindaian paling banyak 1,0 m, 0,5 m, dan 15 derajat; tinggi HP bawaan 1,5 m; 60 foto per lantai per peta; 1 sampai 5 pemindaian.
- Ambang `register_pairs` tidak diubah.
- Tidak ada usulan yang berlaku tanpa tindakan admin. Bentuk tangga hanya masuk lewat draf editor.
- Pose dari registrasi tetap ditolak lintas lantai. Hanya `source: "stairs"` yang dikecualikan.
- Pemindaian yang sudah ada hanya dibaca. `/maps` hanya-baca di container api.
- Migrasi `0015` hanya menambah.
- Repo publik: tanpa jejak nyata atau angka bentuk tangga gedung. Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Dua lantai mirip: foto satu lantai tidak pernah dicocokkan ke peta lantai lain. Task 2.
2. Satu pemindaian buruk di antara yang baik: yang baik tetap dipakai, yang buruk dijelaskan. Task 2.
3. Pemindaian naik lalu turun lagi: hanya penyeberangan lengkap pertama yang dipakai. Task 1.
4. Lantai, anggota, atau pekerjaan dihapus saat perhitungan masih antre: selesai sebagai gagal, bukan menggantung. Task 2.
5. Pose diterapkan, lalu pose lantai acuan berubah: anggota menjadi "perlu diperiksa" seperti pose lain. Task 3.

## Peta berkas

| Berkas | Tanggung jawab |
| --- | --- |
| `server/stair_shape.py` (baru) | Fungsi murni: tingkat, bentuk, gabungan, selisih |
| `server/stair_survey.py` (baru) | Membaca pemindaian, mencocokkan, menyusun ringkasan, pekerja latar |
| `server/stair_survey_api.py` (baru) | Tiga rute API |
| `server/db.py`, `server/migrations/versions/0015_stair_survey.py` (baru), `server/mapset_content.py`, `server/mapset_api.py`, `server/app.py` | Tabel, pembersihan, pengecualian, penyalaan |
| `web/lib/mapset/stairSurvey.ts` (baru), `web/components/mapset/StairSurveyPanel.tsx` (baru) | Aturan tampilan dan panel |

---

### Task 0: Pijakan

- [ ] **Step 1:** Commit spec dan rencana ini apa adanya: `docs(mapset): desain dan rencana isi tangga dari pemindaian`.

---

### Task 1: Hitungan murni

**Files:** Create `server/stair_shape.py`, `tests/test_stair_shape.py`.

**Interfaces (Produces):** nama dan tanda tangan ini dipakai `periksa_pindai.py`. Jangan diganti.

```python
LEVEL_BAND_M = 0.25


@dataclass(frozen=True)
class Estimate:
    pose: Pose4  # pose peta lantai lain di kerangka acuan
    weight: int  # foto sepakat terkecil di antara kedua lantai
    foot: np.ndarray  # (n, 3), posisi foto sepakat di kerangka peta lantai lain


def levels(z: np.ndarray) -> tuple[float, float] | None:
    """(atas, bawah) dari tinggi HP, atau None bila bedanya di luar 2 sampai 6 m."""


def stair_shape(path: np.ndarray, upper: float, lower: float) -> np.ndarray | None:
    """Titik tangga (k, 3) dari lantai atas ke bawah, pada tinggi HP. None bila tidak ada penyeberangan lengkap."""


def combine(estimates: Sequence[Estimate]) -> tuple[Pose4, np.ndarray]:
    """Pose gabungan berbobot dan titik kaki tangga (3,) di kerangka peta lantai lain."""


def offset(a: Pose4, b: Pose4, foot: np.ndarray) -> tuple[float, float, float]:
    """Selisih mendatar (m), tinggi (m), dan arah (derajat) di titik kaki. Ketiganya positif."""
```

**Cara menghitung `stair_shape`**, karena tanda tangannya tidak menentukannya:

1. Tandai tiap posisi: di atas bila `z > upper - 0,2`, di bawah bila `z < lower + 0,2`. Penyeberangan adalah pasangan pertama: posisi terakhir di satu sisi, lalu posisi pertama di sisi lain. Bila dari bawah ke atas, balik urutannya.
2. Di antara keduanya, cari bagian berurutan dengan rentang tinggi 0,3 m atau kurang. Ambil dari yang mendatarnya terpanjang, asal 1,2 m atau lebih, tidak bertumpuk, dan berjarak 0,5 m atau lebih dari kedua tingkat. Gabungkan yang bersebelahan bila median tingginya sama dalam 0,15 m.
3. Titik awal: mulut atas, lalu awal dan akhir tiap bordes pada median tingginya, lalu mulut bawah.
4. Untuk tiap ruas miring, cocokkan x dan y terhadap z dengan garis lurus, memakai posisi yang lebih dari 0,25 m dari tinggi kedua ujungnya. Ganti x dan y kedua ujung dengan nilai garis itu. Lewati bila posisinya kurang dari 4 atau rentang tingginya 0,3 m atau kurang.

`combine` merata-ratakan posisi di titik kaki, bukan di titik nol peta. Titik kaki adalah median semua `foot`. Arah dirata-ratakan secara sirkular.

- [ ] **Step 1: Tes yang gagal.** Jejak buatan disusun dari garis patah, satu posisi tiap 0,25 m, dengan derau normal 0,04 m berbenih tetap. Tiap jejak berjalan 5 m di lantai atas dan bawah.

| Tes | Yang diperiksa |
| --- | --- |
| `test_levels` | Lantai di 4 dan 0 m memberi kira-kira itu. Datar, beda 1,5 m, dan beda 8 m memberi `None` |
| `test_shape_matches_the_stairs` | Tangga tanpa bordes `(0,0,4) (0,7,0)`, satu bordes `(0,0,4) (0,4,2) (2,4,2) (2,0,0)`, dan dua bordes `(0,0,4) (0,3,2.6) (2,3,2.6) (2,0.5,1.4) (4,0.5,1.4) (4,3.3,0)`. Jumlah titik tepat, dan tiap koordinat meleset paling banyak 0,3 m |
| `test_shape_ignores_direction` | Ketiga tangga itu dibalik arahnya, dan naik lalu turun lagi dalam satu jejak: hasil sama, selalu dari atas ke bawah |
| `test_landing_stays_flat` | Kedua titik tiap bordes bertinggi sama persis |
| `test_incomplete_crossing` | Jejak yang berhenti di bordes memberi `None` |
| `test_combine_wraps_the_heading` | 170 dan -170 derajat berbobot sama memberi 180 |
| `test_combine_averages_at_the_foot` | Dua pose yang arahnya berbeda 10 derajat tetapi sama di titik kaki `(20, 0, 0)`: hasilnya juga tepat di titik itu |
| `test_offset_is_measured_at_the_foot` | Selisih 1 derajat pada jarak 20 m memberi sekitar 0,35 m mendatar |

- [ ] **Step 2:** `uv run pytest tests/test_stair_shape.py -q`. Expected: gagal impor.
- [ ] **Step 3: Implementasi**, lalu jalankan lagi. Expected: semua lulus.
- [ ] **Step 4: Data nyata.** Dari akar worktree:

```text
uv run python D:/riset-multilantai/alat/periksa_pindai.py
node D:/riset-multilantai/alat/silang_tangga.ts
```

Expected: keduanya berakhir dengan `LULUS`. Yang pertama menuntut satu bordes pada tiap jejak dan satu pemindaian ditolak. Yang kedua menuntut 12 dari 12 tiba, dan paling sedikit 10 dari 12 dalam 0,3 m.

- [ ] **Step 5:** Commit `feat(mapset): hitung bentuk tangga dari jejak pemindaian`.

---

### Task 2: Perhitungan di latar

**Files:**
- Create: `server/stair_survey.py`, `server/migrations/versions/0015_stair_survey.py`, `tests/test_stair_survey.py`
- Modify: `server/db.py`, `server/app.py`, `server/mapset_content.py`

**Interfaces (Produces):**

```python
# server/db.py: class StairSurvey, tabel "stair_survey"
# id, map_set_id (FK CASCADE), upper_floor_id, lower_floor_id, job_ids (JSON), status ("queued"), progress, error,
# summary (JSON), result_pose_id (FK map_set_pose, SET NULL), created_by, created_at, started_at, finished_at.
# Indeks unik parsial "one_active_survey_per_set" pada map_set_id untuk status queued dan running.
# Kedua floor_id tanpa foreign key, supaya lantai tetap bisa dihapus.


# server/stair_survey.py
@dataclass(frozen=True)
class Capture:
    frames: list[MapFrame]  # kerangka jejak, z ke atas, urut waktu
    gaps: list[tuple[int, float]]  # (indeks foto pertama setelah putus, perpindahan dalam meter)


def scan_dir(job: MapJob) -> Path: ...  # maps_root / area_id / f"job-{id}"
def read_capture(map_dir: Path, *, max_kp: int, resize: int, global_resize: int) -> Capture: ...
def run_survey(
    engine, survey_id: int, *, loader=active_map.load_localizer, k: int = 60
) -> None: ...
def recover_interrupted(engine) -> None: ...
def survey_loop(
    engine, stop: threading.Event, interval: float = 5.0, *, run=run_survey
) -> None: ...
```

**Membaca pemindaian.** Pose dari `capture/frames.jsonl`: posisi `(x, y, z)` Unity menjadi `(x, z, y)`. Rotasi dibangun dari sumbu kanan, bawah, dan depan kamera Unity yang ditukar dengan cara sama. Fitur dari `kp{max_kp}-r{resize}/features.h5` dan `global-r{global_resize}.h5`, dengan kunci `mapping/<file>`. Kamera `PINHOLE` dari `K`. Foto tanpa fitur dilewati. Putus terjadi saat nilai `segment` berubah. Berkas yang hilang menimbulkan `FileNotFoundError`.

**Urutan `run_survey`:**

1. Klaim baris seperti `run_registration`. Baca lantai, anggota, dan pekerjaan. Yang hilang: gagal `map_unavailable`.
2. Lantai acuan adalah lantai yang punya anggota siap (`_targets` di `mapset_registration`). Bila keduanya siap, pilih yang memuat anggota induk, atau lantai atas. Tidak ada: `no_reference_floor`.
3. Untuk tiap pemindaian: `levels`, lalu periksa `gaps` yang jatuh di antara kedua tingkat. Foto dalam pita tiap tingkat hanya dicocokkan ke peta di lantainya. Anggota di lantai lain boleh belum punya pose, asalkan punya versi terbit dengan penyelarasan.
4. Di tiap lantai dipakai anggota dengan foto sepakat terbanyak dari seluruh pemindaian. Pemindaian yang tidak lolos di salah satu lantai diberi status dan dilewati.
5. `combine`, lalu bandingkan semua pasangan dengan `offset`. Melebihi batas: gagal `scans_disagree`, ringkasan tetap berisi angka tiap pemindaian.
6. Bentuk dari pemindaian berbobot terbesar. Tinggi HP adalah tingkat lantai acuan di M dikurangi `floor_z` anggota acuan, atau 1,5 m. Mulut tangga di lantai lain lewat peta lantai itu.
7. Bila anggota lantai lain belum punya pose yang berlaku, simpan `MapSetPose` `proposed`, `source="stairs"`, dengan `stats` berisi `reference_entry_id` dan `reference_pose_id`. Bila sudah, isi `current_offset` dan jangan membuat usulan pose.

Seluruh pencocokan memakai satu `gpu_lock`, dan kemajuan dicatat per foto seperti registrasi. Peringatan `tilt` diabaikan, karena foto potret diputar terhadap sumbu kamera.

**Bentuk `summary`:**

```json
{"reference_floor_id": "<A>", "rise_m": 4.06,
 "scans": [{"job_id": 30, "status": "ok", "rise_m": 4.1, "upper": {"entry_id": 2, "matched": 40, "agreed": 36},
            "lower": {"entry_id": 3, "matched": 20, "agreed": 19}, "offset": [0.19, 0.04, 1.5]}],
 "entry_id": 3, "pose": {"tx": 0.0, "ty": 0.0, "tz": -4.06, "yaw_deg": 0.0}, "current_offset": null,
 "connector": [{"floor_id": "<A>", "x": 0.0, "y": 0.0, "z": null}, {"floor_id": null, "x": 0.0, "y": 4.0, "z": -2.0}],
 "trace": [[0.0, 0.0, 0.0]], "warnings": ["single_scan"]}
```

`scans[].status`: `ok`, `no_level_change`, `floor_not_recognized` (dengan `floor_id`), `tracking_lost`, atau `no_crossing`. `offset` adalah selisih terhadap gabungan, atau `null` bila hanya satu yang dipakai. `connector` berurutan dari lantai atas ke bawah, atau `null`. `trace` paling banyak 200 titik di M pada tinggi lantai, bukan tinggi HP. `warnings`: `single_scan`, `no_landing`, `tracking_gap`. Galat baris: `no_reference_floor`, `no_usable_scan`, `scans_disagree`, `map_unavailable`, `interrupted`, `error`.

- [ ] **Step 1: Tes yang gagal** di `tests/test_stair_survey.py`. Pakai fixture `building` (lantai A di 0 m, B di 4 m) dan pola `FakeLocalizer` dari `tests/test_mapset_registration.py`, dengan relasi berbeda per peta. Tulis folder pemindaian buatan ke `tmp_path` dengan `frames.jsonl` dan dua berkas HDF5.

| Tes | Yang diperiksa |
| --- | --- |
| `test_read_capture` | Sumbu, arah hadap, kamera, urutan, dan `gaps`. Folder tanpa fitur: `FileNotFoundError` |
| `test_survey_proposes_the_other_floor` | Lantai B tanpa pose: satu usulan `stairs` yang cocok dengan relasi buatan, dalam 0,1 m dan 1 derajat. Pose yang berlaku tidak berubah |
| `test_photos_only_meet_their_own_floor` | Loader mencatat tiap foto yang diterima: foto atas tidak pernah sampai ke peta lantai bawah, dan sebaliknya |
| `test_connector_is_in_building_frame` | Titik henti `z: null` dengan `floor_id` benar, bordes di tinggi lantai, bukan tinggi HP. Hasilnya diterima `clean_connector` |
| `test_both_floors_posed` | Tidak ada usulan pose, `current_offset` terisi, `connector` tetap ada |
| `test_bad_scan_is_reported_not_fatal` | Satu baik dan satu tanpa kecocokan: `done`, status kedua `floor_not_recognized` |
| `test_survey_failures` | Tiap galat baris: lantai tanpa pose di keduanya, semua pemindaian buruk, dua pemindaian berselisih 1,2 m, folder hilang |
| `test_tracking_gap` | Putus di tangga dengan pindah 0,4 m: `ok` dan peringatan `tracking_gap`. Pindah 2,5 m: `tracking_lost`. Putus di lorong: tidak diperiksa |
| `test_deleted_inputs_end_the_survey` | Lantai, anggota, atau pekerjaan dihapus sebelum dijalankan: `failed`, bukan galat yang lolos dari loop |
| `test_recover_and_loop` | Baris `running` menjadi `interrupted`, dan loop melanjutkan ke baris berikutnya setelah satu gagal |

- [ ] **Step 2:** Jalankan. Expected: gagal impor.
- [ ] **Step 3: Implementasi.** `clear_content` ikut menghapus `StairSurvey`. Di `server/app.py`, `recover_interrupted` dan satu thread `survey_loop` dinyalakan tepat setelah milik registrasi.
- [ ] **Step 4:** Suite penuh. Expected: semua lulus, tanpa mengubah tes lama.
- [ ] **Step 5:** Commit `feat(mapset): perhitungan pose lantai dari pemindaian tangga`.

---

### Task 3: API dan penerapan

**Files:** Create `server/stair_survey_api.py`, `tests/test_stair_survey_api.py`. Modify `server/app.py`, `server/mapset_api.py`, `docs/contract.md`.

| Rute | Jawaban |
| --- | --- |
| `GET /api/map-sets/{id}/stair-scans` | `[{job_id, area_id, status, created_at, frames, rise_m}]`, terbaru dulu. Pekerjaan `done` atau `failed` di area gedung yang sama, ketiga berkasnya ada, dan `levels` tidak `None` |
| `POST /api/map-sets/{id}/stair-surveys` (admin) | Badan `{upper_floor_id, lower_floor_id, job_ids}`. 201 dengan baris perhitungan. 422 bila lantainya sama, `job_ids` kosong, berulang, atau lebih dari 5. 404 lantai atau pekerjaan di luar gedung. 409 `content not set up` atau `survey is already active` |
| `GET /api/map-sets/{id}/stair-surveys/latest` | Baris terbaru dengan `summary`, atau `null` |

- [ ] **Step 1: Tes yang gagal:** tiap baris tabel di atas, bukan admin 403, dan:
  - `test_apply_stairs_pose_across_floors`: usulan `stairs` dengan acuan di lantai lain bisa diterapkan (200). Usulan `registration` yang sama tetap 409 `proposal is from another floor`.
  - `test_stairs_pose_follows_its_reference`: setelah pose acuan berubah, anggota itu `reference_changed`.
  - `test_unreadable_scan_is_skipped`: satu `frames.jsonl` rusak tidak menggagalkan daftar.
- [ ] **Step 2: Implementasi.** Di `apply_pose`, pemeriksaan lantai dilewati hanya bila `target.source == "stairs"`.
- [ ] **Step 3:** Perbarui `docs/contract.md`: ketiga rute dan sumber pose baru.
- [ ] **Step 4:** Suite penuh tanpa dan dengan `web/out`, `ruff check`, `ruff format --check`, kedua alat data nyata di Task 1 Step 4, serta Alembic `upgrade head`, `downgrade 0014`, `upgrade head` pada SQLite sementara. Expected: semua lulus.
- [ ] **Step 5:** Commit `feat(mapset): API isi tangga dari pemindaian`.

**Tidak bisa dibuktikan di laptop:** pencocokan foto sungguhan oleh pekerja (alat data nyata memakai hasil pencocokan tersimpan), lamanya di GPU, dan migrasi di PostgreSQL.

---

### Task 4: Aturan tampilan (tiket 38)

**Files:** Create `web/lib/mapset/stairSurvey.ts` dan tesnya. Modify `web/lib/api.ts`, `web/lib/mapset/status.ts` dan tesnya, i18n.

```ts
export type StairSurvey = {
  id: number; status: "queued" | "running" | "done" | "failed"; progress: number; error: string | null;
  upper_floor_id: string; lower_floor_id: string; job_ids: number[]; result_pose_id: number | null; summary: StairSummary;
};
/** Penghubung yang sama lantainya dan kedua mulutnya dalam 3 m, untuk "Ganti bentuk". */
export function matchingConnector(points: ConnectorPoint[], connectors: Connector[]): Connector | null;
/** Draf penghubung: id dan nama lama bila mengganti, selain itu baru. */
export function surveyConnector(points: ConnectorPoint[], existing: Connector | null, fresh: { id: string; name: string }): Connector;
/** Boleh dihitung: kedua lantai dipilih dan berbeda, 1 sampai 5 pemindaian. */
export function canSurvey(upper: string, lower: string, jobIds: number[]): boolean;
export function surveyActions(survey: StairSurvey, entries: MapSetEntry[]): { pose: boolean; shape: boolean };
```

- [ ] **Step 1: Tes yang gagal.** `matchingConnector` mengenali urutan terbalik, menolak mulut 3,1 m dan lift. `surveyConnector` mempertahankan id dan nama. `canSurvey` menolak lantai kosong, lantai yang sama, dan 0 atau 6 pemindaian. `surveyActions`: `pose` hanya bila usulan itu masih yang terbaru pada anggotanya, dan `shape` hanya bila kedua lantai punya anggota berpose. `proposalFromOtherFloor` memberi `false` untuk `source: "stairs"`.
- [ ] **Step 2: Implementasi.** Sumber pose baru mendapat teks `editor3d.mapset.poseSource.stairs` ("Pose dari pemindaian tangga" / "Pose from a stair scan").
- [ ] **Step 3:** Tes web dan `npx tsc --noEmit`, lalu commit `feat(mapset): aturan usulan tangga di klien`.

---

### Task 5: Panel di editor (tiket 38)

**Files:** Create `web/components/mapset/StairSurveyPanel.tsx`. Modify `MapSetEditor.tsx`, `MapSetViewport.tsx`, i18n.

- [ ] **Step 1: Panel** sesuai gambar di spec bagian 8, dibuka dari tombol "Isi dari pemindaian" di baris status alat Tangga atau lift. Status dipantau tiap 2 detik selama berjalan.
  Kedua pilihan lantai mulai kosong ("Pilih lantai") dan **Hitung** mati sampai `canSurvey` benar. `order_index` tidak dipakai sebagai bawaan: itu
  urutan tampilan, dan ada gedung yang urutannya dari atas ke bawah. Lantai yang terbalik bisa memberi hasil yang tampak sah, karena dua lantai
  bisa mirip. Hasilnya menyebut "{lower} ada {m} m di bawah {upper}" (en "{lower} is {m} m below {upper}") dari `rise_m`.
- [ ] **Step 2: Pakai pose** memanggil `mapsetApi.applyPose(result_pose_id, entry.revision)` lewat `write`. Fungsi `apply` yang ada di `MapSetEditor.tsx` tidak bisa dipakai: ia hanya menerima usulan dari registrasi dan diam saja untuk yang lain. **Pakai bentuk tangga** memakai `draft.edit([put("connector", ...)])`, jadi bisa di-undo.
- [ ] **Step 3: Gambar.** Jejak sebagai garis 0,04 m, anggota yang diusulkan sebagai bayangan di pose barunya, dan tangga usulan berwarna kuning. Tidak satu pun bisa diklik atau digeser. Semuanya hilang saat panel ditutup.
- [ ] **Step 4: Teks.** Tiap status pemindaian, galat, dan peringatan di Task 2 punya teks sendiri dalam dua bahasa, dan menyebut apa yang harus dilakukan. Contoh `floor_not_recognized`: "{floor} tidak dikenali ({n} foto cocok). Pindai ulang, dan arahkan HP ke sekeliling lebih lama di depan tangga."
- [ ] **Step 5:** Tes web, `tsc`, build. Lihat di browser dengan server tiruan di tiket. Tangkapan layar: daftar pemindaian, hasil dua pemindaian, satu pemindaian ditolak, usulan di 3D, setelah pose dan bentuk dipakai, dan `scans_disagree`.
- [ ] **Step 6:** Commit `feat(mapset): isi tangga dari pemindaian di editor`.

---

### Task 6: Pemeriksaan akhir (tiket 38)

- [ ] **Step 1:** Suite server dengan `web/out`, tes web, `tsc`, dan ruff.
- [ ] **Step 2:** `git diff --stat <SHA dasar>..HEAD -- server tests deploy spike pyproject.toml uv.lock web/package.json web/package-lock.json` kosong.

**Uji lapangan** menurut spec bagian 10 butir 5: satu tangga yang belum pernah dihitung, dipindai dua kali, lalu tersambung tanpa mengisi satu angka pun.
