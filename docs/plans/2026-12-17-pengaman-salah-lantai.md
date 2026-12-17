# Pengaman salah lantai (rencana implementasi)

**Status:** dieksekusi, merged sebagai PR #159 (2026-12-17) dan ter-deploy. Belum diuji di ponsel: pertanyaan lantai di dalam AR dan lama jawaban GPU dengan pembanding.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jawaban lokalisasi hanya datang dari lantai yang dipilih pengunjung, dan peta lantai baru tidak bisa tertumpuk di lantai lain.

**Architecture:** Klien mengirim daftar peta di lantai aktif. Server hanya membolehkan peta itu menjawab, dan peta lain paling jauh menjadi pembanding. Registrasi otomatis dan penerapan usulannya dibatasi ke lantai yang sama.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, pytest. Next.js static export, TypeScript, `node --test`. Tanpa dependensi baru, tanpa migrasi.

**Spec:** `docs/specs/2026-12-17-pengaman-salah-lantai-design.md` (disetujui). Rencana ini memerinci spec itu. Bila bertentangan, spec yang menang.

## Global Constraints

- Nama dan nilai tetap: bidang form `area_ids` (paling banyak 8) dan `compare_floors`, `reason: "other_floor"`, bidang `other_area_id`, 409 `floor is not served`, 409 `proposal is from another floor`, `no_same_floor_target`, `floor_height_conflict`.
- Angka tetap: rasio pembanding 2,0, jendela 3 hasil dengan 2 kemunculan, jarak tinggi lantai 2,0 m, paling banyak 4 kandidat (`MAX_CANDIDATES`).
- Permintaan tanpa `area_ids` memberi respons yang sama persis dengan sekarang, termasuk tidak adanya kunci baru.
- MapSet satu lantai, MapSet tak terkelola, endpoint v1, dan `/v2/nav` tidak berubah perilaku. `contract_version` tetap 2.
- `MIN_INLIERS`, `DISAGREE_M`, `MARGIN`, dan nilai `GUARD_DEFAULTS` tidak disentuh.
- Repo publik: tanpa data pemindaian, nama area nyata, foto, alamat internal, atau token.
- Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Peta di luar `area_ids` punya inlier tertinggi: tidak pernah menjadi jawaban, dengan atau tanpa pembanding. Task 1.
2. Pengunjung memilih lantai yang benar tetapi lantai lain unggul 2 kali: foto itu ditolak, bukan ditempatkan di lantai lain, dan "Tidak" menghentikan pertanyaannya. Task 1 dan 2.
3. MapSet dengan lantai yang sudah dibuat tetapi masih kosong: pengunjung tidak disuruh memilih lantai. Task 2.
4. Usulan lintas lantai yang sudah tersimpan sebelum deploy: tetap tidak bisa diterapkan. Task 3.
5. Peta yang sendirian di lantainya setelah kalibrasi atau acuan berubah: posenya masih bisa disimpan ulang. Task 4.

## Peta berkas

| Berkas | Tanggung jawab |
| --- | --- |
| `server/mapset_select.py` | Aturan murni: urutan kandidat dan pemilihan jawaban per lantai |
| `server/mapset_localize.py` | Bidang form baru, bentuk respons, log |
| `web/lib/navcore/floorCheck.ts` (baru) | Keadaan murni: kapan membandingkan, kapan bertanya |
| `web/lib/navcore/navModel.ts`, `web/lib/navar/session.ts`, `web/app/nav/page.tsx` | Memakai keadaan itu, menyembunyikan lantai kosong, menampilkan pertanyaan |
| `server/mapset_registration.py`, `server/mapset_api.py`, `server/mapset_content.py` | Registrasi selantai, penolakan usulan, peringatan tinggi |
| `web/lib/mapset/status.ts`, `web/lib/api.ts`, `web/components/mapset/` | Form lantai, keadaan peta sendirian, teks |

---

### Task 0: Pijakan

Di checkout Windows yang baru, dua tes di `tests/test_visitor_gate.py` gagal karena Git mengubah akhir baris templat nginx menjadi CRLF. Di Linux dan CI tidak.

- [ ] **Step 1:** Commit spec dan rencana apa adanya: `docs(mapset): desain dan rencana pengaman salah lantai` (dua berkas di `docs/specs/2026-12-17-*` dan berkas ini).
- [ ] **Step 2:** Buat `.gitattributes` berisi satu baris `deploy/visitor/* text eol=lf`, hapus ketiga berkas `deploy/visitor/` dari folder kerja, lalu `git checkout -- deploy/visitor`.
- [ ] **Step 3:** Jalankan `uv run pytest tests/test_visitor_gate.py -q`. Expected: semua lulus. `git status --short` hanya menampilkan `.gitattributes`.
- [ ] **Step 4:** Commit `chore: akhir baris templat pintu pengunjung tetap LF`.

---

### Task 1: Server membatasi jawaban ke lantai yang dipilih

**Files:**
- Modify: `server/mapset_select.py`, `server/mapset_localize.py`
- Test: `tests/test_mapset_select.py`, `tests/test_mapset_localize.py` (tambah)

**Interfaces (Produces):**

```python
# server/mapset_select.py
OTHER_FLOOR_RATIO = 2.0


@dataclass(frozen=True)
class FloorChoice:
    index: int  # selalu menunjuk peta yang diizinkan
    reason: Literal["low_inliers", "ambiguous_member", "other_floor"] | None
    other_index: int | None  # terisi hanya bila reason == "other_floor"


def floor_shortlist(
    scores: Sequence[tuple[str, float]],
    allowed: Collection[str],
    hint: str | None,
    *,
    compare: bool,
    limit: int = MAX_CANDIDATES,
) -> list[str]: ...


def choose_on_floor(answers: Sequence[Answer], allowed: Collection[str]) -> FloorChoice: ...
```

Nama, letak, dan tanda tangan ini dipakai alat pemeriksa data nyata di Task 5. Jangan diganti.

- [ ] **Step 1: Tes aturan murni yang gagal** di `tests/test_mapset_select.py`

```python
def ans(area, n, pos=(0, 0, 0)):
    return Answer(area, n >= 50, n, pos if n >= 50 else None)


def test_floor_shortlist_puts_allowed_first():
    scores = [("x", 0.9), ("a", 0.2), ("y", 0.8), ("b", 0.5), ("z", 0.1)]
    assert floor_shortlist(scores, {"a", "b"}, None, compare=False) == ["b", "a"]
    assert floor_shortlist(scores, {"a", "b"}, None, compare=True) == ["b", "a", "x", "y"]


def test_floor_shortlist_keeps_hint_and_limit():
    scores = [(str(i), 1 - i / 10) for i in range(6)]
    assert floor_shortlist(scores, set("01234"), "4", compare=True) == ["0", "1", "2", "4"]


def test_other_floor_never_answers():
    choice = choose_on_floor([ans("up", 180, (0, 0, 4)), ans("a", 100)], {"a"})
    assert choice == FloorChoice(1, None, None)


def test_other_floor_blocks_exactly_at_double():
    assert choose_on_floor([ans("a", 100), ans("up", 199, (0, 0, 4))], {"a"}).reason is None
    assert choose_on_floor([ans("a", 100), ans("up", 200, (0, 0, 4))], {"a"}) == FloorChoice(
        0, "other_floor", 1
    )
    assert choose_on_floor([ans("a", 10), ans("up", 60, (0, 0, 4))], {"a"}) == FloorChoice(
        0, "other_floor", 1
    )


def test_same_floor_rules_stay():
    two = [ans("a", 99), ans("b", 50, (9, 0, 0)), ans("up", 60, (0, 0, 4))]
    assert choose_on_floor(two, {"a", "b"}) == FloorChoice(0, "ambiguous_member", None)
    assert choose_on_floor([ans("a", 42), ans("up", 49)], {"a"}) == FloorChoice(
        0, "low_inliers", None
    )
```

- [ ] **Step 2:** `uv run pytest tests/test_mapset_select.py -q`. Expected: gagal impor `FloorChoice`.
- [ ] **Step 3: Implementasi.** `floor_shortlist` memakai `shortlist` untuk peta yang diizinkan, lalu mengisi sisa tempat dengan peta lain menurut skor. `choose_on_floor` memakai `choose` pada jawaban yang diizinkan. Pembandingnya adalah jawaban lain yang `ok` dengan posisi, berinlier terbanyak. `other_floor` didahulukan dari alasan lain. `choose` dan `shortlist` tidak diubah.
- [ ] **Step 4:** Jalankan lagi. Expected: semua lulus.

- [ ] **Step 5: Tes endpoint yang gagal** di `tests/test_mapset_localize.py`. `client` sudah berisi `origin` (92 inlier) dan `member` (400 inlier).

```python
def test_v2_allowed_floor_answers_alone(client):
    r = post(client, area_ids=["origin"]).json()
    assert r["status"] == "ok" and r["area_id"] == "origin"
    assert [c["area_id"] for c in r["candidates"]] == ["origin"]
    assert r["other_area_id"] is None


def test_v2_compare_reports_stronger_floor(client):
    r = post(client, area_ids=["origin"], compare_floors=True).json()
    assert r["status"] == "failed" and r["reason"] == "other_floor"
    assert r["other_area_id"] == "member" and r["inliers"] == 92
    assert r["pose_building"] is r["pose_model"] is r["area_id"] is r["map_version"] is None


def test_v2_without_area_ids_has_no_new_keys(client):
    counts(99, 50)
    assert "other_area_id" not in post(client).json()
    assert post(client, compare_floors=True).json()["reason"] == "ambiguous_member"


def test_v2_unserved_area_ids(client):
    assert post(client, area_ids=["gone", "origin"]).json()["area_id"] == "origin"
    r = post(client, area_ids=["gone"])
    assert r.status_code == 409 and r.json()["detail"] == "floor is not served"
    assert post(client, area_ids=[str(i) for i in range(9)]).status_code == 422


def test_v2_skips_extraction_for_other_floors(client):
    a, b = [m.localizer for m in app.state.map_set.members]
    b.feature_key = (1024, 1024, 512, 0.2)
    post(client, area_ids=["origin"])
    assert (a.extractions, b.extractions) == (1, 0)
```

Tambahkan pasangan untuk jalur multi dengan nama `test_v2_multi_allowed_floor_answers_alone` dan `test_v2_multi_compare_reports_stronger_floor`. `post_multi` mendapat parameter `**data` yang diteruskan ke form. Inliernya `[100, 80, 70]` dan `[300] * 3`: yang pertama menjawab `origin` dengan `status == "ok"`, yang kedua `status == "not_found"`, `reason == "other_floor"`, `other_area_id == "member"`, `alignment is None`, dan semua `frames[*]["pose_building"] is None`. Tambahkan juga `test_v2_logs_floor_filter`: `t_s` pada log memuat `area_ids` dan `compare_floors` hanya bila `area_ids` dikirim.

- [ ] **Step 6:** `uv run pytest tests/test_mapset_localize.py -q`. Expected: tes baru gagal, tes lama lulus.
- [ ] **Step 7: Implementasi** di `server/mapset_localize.py`.
  - Kedua endpoint menerima `area_ids: Annotated[list[str] | None, Form(max_length=8)] = None` dan `compare_floors: Annotated[bool, Form()] = False`.
  - Respons berfilter adalah kelas turunan dengan `other_area_id: str | None` dan `reason` yang mengenal `other_floor`. Respons tanpa filter tetap kelas lama, supaya kuncinya tidak bertambah.
  - Pemeriksaan 409 terjadi sebelum `state.lock`.
  - Bila `area_ids` dikirim tanpa pembanding, peta lain tidak diekstrak dan tidak dicocokkan.
- [ ] **Step 8:** Jalankan Step 6 lagi, lalu seluruh suite. Expected: semua lulus, dan tidak ada tes lama yang diubah.
- [ ] **Step 9:** Commit `feat(mapset): batasi lokalisasi ke lantai yang dipilih`.

---

### Task 2: `/nav/` memakai batas lantai dan bertanya bila ragu

**Files:**
- Create: `web/lib/navcore/floorCheck.ts`, `web/lib/navcore/floorCheck.test.ts`
- Modify: `web/lib/navcore/navModel.ts`, `web/lib/navcore/floorGate.ts`, `web/lib/navar/session.ts`, `web/app/nav/page.tsx`, `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`
- Test: `navModel.test.ts`, `floorGate.test.ts`, `web/lib/i18n/i18n.test.ts`

**Interfaces:**
- Consumes: bidang form dan respons dari Task 1.
- Produces:

```ts
// web/lib/navcore/floorCheck.ts
export const FLOOR_WINDOW = 3, FLOOR_HITS = 2, FIXES_TO_STOP = 2;
export type FloorCheck = { comparing: boolean; denied: boolean; fixes: number; history: (string | null)[] };
export type FloorEvent =
  | { kind: "fix" }                             // fix diterima penjaga
  | { kind: "answer" }                          // server menjawab ok, belum tentu diterima
  | { kind: "other"; floorId: string | null }   // reason other_floor
  | { kind: "low_streak" }                      // inlier rendah LOW_LIGHT_STREAK kali
  | { kind: "deny" };                           // pengunjung menekan "Tidak"
export function startFloorCheck(): FloorCheck;                                  // comparing true, denied false, fixes 0, history []
export function nextFloorCheck(check: FloorCheck, event: FloorEvent): FloorCheck;
export function suggestedFloor(check: FloorCheck): string | null;
export function floorFields(model: NavModel, floorId: string, check: FloorCheck): [string, string][];

// web/lib/navar/session.ts, tambahan pada NavSession
keepFloor(): void;   // tombol "Tidak"
```

- [ ] **Step 1: Tes yang gagal** di `floorCheck.test.ts`. Model dua lantai disusun seperti di `floorGate.test.ts`.

```ts
const run = (...events: FloorEvent[]) => events.reduce(nextFloorCheck, startFloorCheck());
const other = (floorId: string | null): FloorEvent => ({ kind: "other", floorId });

test("asks after two of the last three answers point to the same floor", () => {
  assert.equal(suggestedFloor(run(other("upper"))), null);
  assert.equal(suggestedFloor(run(other("upper"), other("upper"))), "upper");
  assert.equal(suggestedFloor(run(other("upper"), { kind: "answer" }, other("upper"))), "upper");
  assert.equal(suggestedFloor(run(other("upper"), { kind: "answer" }, { kind: "answer" }, other("upper"))), null);
  assert.equal(suggestedFloor(run(other("upper"), other("third"))), null);
  assert.equal(suggestedFloor(run(other(null), other(null))), null);
});

test("comparison stops after two fixes and returns after a low inlier streak", () => {
  const fix: FloorEvent = { kind: "fix" };
  const once = run(other("upper"), fix);
  assert.equal(once.comparing, true);
  assert.equal(suggestedFloor(nextFloorCheck(once, other("upper"))), "upper");
  const fixed = nextFloorCheck(once, fix);
  assert.deepEqual(fixed, { comparing: false, denied: false, fixes: 2, history: [] });
  const again = nextFloorCheck(fixed, { kind: "low_streak" });
  assert.equal(again.comparing, true);
  assert.equal(nextFloorCheck(again, fix).comparing, true);
});

test("denying keeps the comparison off until a new check starts", () => {
  const denied = run(other("upper"), other("upper"), { kind: "deny" });
  assert.equal(suggestedFloor(denied), null);
  assert.equal(nextFloorCheck(denied, { kind: "low_streak" }).comparing, false);
});

test("form fields list the active floor only when there is a choice", () => {
  assert.deepEqual(floorFields(model, "origin", startFloorCheck()),
    [["area_ids", "origin"], ["area_ids", "member"], ["compare_floors", "true"]]);
  assert.deepEqual(floorFields(model, "origin", run({ kind: "fix" }, { kind: "fix" })), [["area_ids", "origin"], ["area_ids", "member"]]);
  assert.deepEqual(floorFields(oneFloor, "origin", startFloorCheck()), []);
  assert.deepEqual(floorFields(v1, "v1", startFloorCheck()), []);
});
```

- [ ] **Step 2:** `node --test "lib/**/*.test.ts"` dari `web/`. Expected: gagal, modul belum ada.
- [ ] **Step 3: Implementasi** `floorCheck.ts`. Hanya `answer` dan `other` yang masuk `history`.
- [ ] **Step 4: Lantai kosong.** Tes baru di `navModel.test.ts`, `floors without served maps are hidden`: lantai dengan `area_ids: []` tidak muncul di `floors`, sedangkan lantai berisi peta dengan `bits` rusak tetap muncul. Saring di `modelFromNavV2`.
- [ ] **Step 5: Pasang di `session.ts`.**
  - Keadaan dimulai ulang saat sesi AR dimulai, di `setFloor`, dan di `trackingBreak`. Penolakan ("Tidak") bertahan saat pelacakan putus, dan hilang saat lantai diganti atau sesi berakhir.
  - `postForm` menambahkan `floorFields`. `hint_area_id` tetap dikirim.
  - Lantai dari `other_area_id` dicari lewat `model.members`. Id yang tidak dikenal menjadi `null`.
  - `state.suggestedFloorId` berasal dari `suggestedFloor`.
  - Pada `other_floor`, di jalur tunggal dan multi: catatan "Foto ini lebih cocok ke lantai lain. Arahkan HP pelan ke sekeliling.", dan tidak dihitung sebagai inlier rendah, seperti `ambiguous_member` sekarang.
  - Log permintaan mencatat `otherAreaId` dan `compareFloors`.
  - `gateFix` tetap dipanggil. Penolakan `lantai_lain` (server lama) diteruskan sebagai peristiwa `other`.
- [ ] **Step 6: Bersihkan yang tergantikan.** Hapus `nextOtherFloor`, `suggestedFloorId`, `OtherFloor`, dan `OTHER_FLOOR_STREAK` dari `floorGate.ts`, beserta satu tes `suggests another floor after two fixes in a row`. Ini satu-satunya tes lama yang boleh dihapus.
- [ ] **Step 7: Halaman.** Saat `suggested` terisi, tampilkan pertanyaan dan dua tombol, dan sembunyikan tombol umum untuk lantai yang sama.

| Kunci | id | en |
| --- | --- | --- |
| `arNav.otherFloor` (ubah) | Kamera tampaknya di {floor}. Benar? | The camera seems to be on {floor}. Is that right? |
| `arNav.yesOnFloor` | Ya, saya di {floor} | Yes, I am on {floor} |
| `arNav.noOnFloor` | Tidak, saya di {floor} | No, I am on {floor} |

"Ya" memanggil `chooseFloor(suggested)`. "Tidak" memanggil `keepFloor()`. Tambahkan dua kunci baru ke daftar di tes `arNav MapSet keys have matching parameters in both locales`.

- [ ] **Step 8:** Tes web, `npx tsc --noEmit`, dan `npm run build`. Expected: semua lulus.
- [ ] **Step 9: Lihat di browser** dengan server tiruan di tiket, mode `v2`, `v2-dua`, dan `v2-kosong`. `v2-kosong` harus tampil seperti `v2`: tanpa pilihan lantai dan tanpa nama lantai kosong.
- [ ] **Step 10:** Commit `feat(nav): kirim lantai aktif dan tanya bila kamera tampak di lantai lain`.

---

### Task 3: Registrasi dan usulan pose hanya selantai

**Files:**
- Modify: `server/mapset_registration.py`, `server/mapset_api.py`, `server/mapset_content.py`
- Test: `tests/test_mapset_content_api.py`, `tests/test_mapset_content.py` (tambah)

**Interfaces (Produces):**

```python
# server/mapset_registration.py
def same_floor_entries(s: Session, entry: MapSetEntry) -> list[MapSetEntry]:
    """Anggota lain yang boleh menjadi acuan. Tanpa lantai: semua anggota lain, urut id."""


# server/mapset_content.py
MIN_FLOOR_GAP_M = 2.0
```

`EntryIn` mendapat `floor_id: str | None = None`. `POST /register` dan pekerja memakai galat `no_same_floor_target`.

- [ ] **Step 1: Tes yang gagal** di `tests/test_mapset_content_api.py`, memakai fixture `building`. Anggota 1 `origin`, 2 `member`, 3 `third`. Untuk menambah ulang, hapus anggota 3 lalu `POST /api/map-sets/1/entries` dengan `area_id: "third"`.

| Tes | Susunan | Yang diperiksa |
| --- | --- | --- |
| `test_add_entry_on_empty_floor` | A: 1, 2. B kosong. Tambah `third` dengan `floor_id: B` | 201, `registration` `None`, anggota berada di B, `revision` isi naik 1 |
| `test_add_entry_registers_on_its_floor` | A: 1. B: 2. Tambah `third` dengan `floor_id: A`, lalu `run_registration` dengan `FakeLocalizer` | `per_target` hanya memuat `origin` |
| `test_add_entry_without_floor_tries_all` | Sama, tanpa `floor_id` | `per_target` memuat `origin` dan `member`, `revision` isi tetap |
| `test_add_entry_rejects_unknown_floor` | `floor_id` acak, dan `floor_id` milik MapSet lain | 404, dan anggota tidak terbentuk |
| `test_register_alone_on_floor` | B: hanya 3. `POST /register` | 409 `no_same_floor_target`, tidak ada baris registrasi baru |
| `test_queued_registration_without_floor_mate` | Registrasi sudah antre, lalu anggota dipindah ke lantai kosong sebelum dijalankan | `failed`, `error == "no_same_floor_target"`, pose `None` |
| `test_apply_rejects_other_floor_proposal` | Anggota 3 di B dengan pose `proposed` tersimpan yang `stats.reference_entry_id`-nya 1 | 409 `proposal is from another floor`, dan pose yang berlaku tidak berubah. Setelah 3 dipindah ke A: 200 |
| `test_apply_without_floor_is_unchanged` | Anggota 3 tanpa lantai, usulan yang sama | 200 |

- [ ] **Step 2: Tes peringatan tinggi** `test_floor_height_conflict_is_a_warning`: lantai A di 0 m dan B di 1,99 m memberi tepat satu `{"kind": "floor_height_conflict", "floor_id": <lantai lebih tinggi>, "other_floor_id": <lantai lebih rendah>}` di `warnings`, bukan di `blocking`. Di 2,0 m tidak ada. Lantai tanpa peta yang dapat dipakai diabaikan. Tiga lantai bertinggi sama memberi dua peringatan, karena yang dibandingkan adalah lantai berurutan menurut tinggi.
- [ ] **Step 3:** Jalankan kedua berkas. Expected: tes baru gagal.
- [ ] **Step 4: Implementasi.**
  - `run_registration` mengambil acuan dari `same_floor_entries`. Anggota berlantai tanpa teman selantai selesai dengan `no_same_floor_target` sebelum membaca fitur.
  - `add_entry` dengan `floor_id` memasang lantai dalam transaksi yang sama dan menaikkan `content_revision`. Isi lama area tidak dipindahkan. Registrasi diantrekan hanya bila ada teman selantai.
  - `apply_pose` memeriksa lantai setelah kunci area didapat. Acuan yang sudah dihapus atau belum berlantai tidak dianggap berbeda lantai.
  - MapSet tak terkelola tidak punya lantai, jadi seluruh jalurnya tidak berubah.
- [ ] **Step 5:** Jalankan seluruh suite. Expected: semua lulus, tanpa mengubah tes lama.
- [ ] **Step 6:** Commit `feat(mapset): registrasi dan usulan pose hanya selantai`.

---

### Task 4: Editor menampilkan aturan lantai

**Files:**
- Modify: `web/lib/mapset/status.ts`, `web/lib/api.ts`, `web/components/mapset/MapSetInspector.tsx`, `MapSetEditor.tsx`, `RegistrationPanel.tsx`, `PublishContentDialog.tsx`, `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`
- Test: `web/lib/mapset/status.test.ts`

**Interfaces:**
- Consumes: bidang dan galat dari Task 3. `MapSetEntry.floor_id` sudah dikirim server untuk MapSet terkelola.
- Produces:

```ts
export function aloneOnFloor(entry: MapSetEntry, entries: MapSetEntry[]): boolean;
export function proposalFromOtherFloor(entry: MapSetEntry, entries: MapSetEntry[]): boolean;
export function canSavePose(entry: MapSetEntry, dirty: boolean, alone: boolean): boolean;
```

- [ ] **Step 1: Tes yang gagal.**

```ts
const at = (id: number, floor_id: string | null, extra = {}) =>
  ({ id, floor_id, is_origin: false, freshness: "ok", applied: { id: id * 10 }, proposed: null, ...extra }) as unknown as MapSetEntry;

test("floor rules for members", () => {
  const a = at(1, "A"), b = at(2, "A"), c = at(3, "B"), d = at(4, null);
  const all = [a, b, c, d];
  assert.deepEqual(all.map(e => aloneOnFloor(e, all)), [false, false, true, false]);
  const proposal = (floor: string | null, reference: number) =>
    proposalFromOtherFloor(at(9, floor, { proposed: { stats: { reference_entry_id: reference } } }), all);
  assert.deepEqual([proposal("B", 1), proposal("A", 1), proposal(null, 1), proposal("A", 4), proposal("A", 99)],
    [true, false, false, false, false]);
  assert.equal(proposalFromOtherFloor(c, all), false);
});

test("a lone member can save its pose again when it is stale", () => {
  const stale = at(3, "B", { freshness: "alignment_changed" });
  assert.equal(canSavePose(stale, false, true), true);
  assert.equal(canSavePose(stale, false, false), false);
  assert.equal(canSavePose(at(3, "B"), false, true), false);
  assert.equal(canSavePose(at(3, "B"), true, false), true);
  assert.equal(canSavePose({ ...stale, applied: null }, false, true), false);
});
```

Tambahkan juga: `affectedEntries` tidak memuat anggota yang sendirian di lantainya, dan `registrationMessage("no_same_floor_target")` memberi kunci `editor3d.mapset.registration.no_same_floor_target`. Harapan pada tes lama tetap berlaku.

- [ ] **Step 2:** Jalankan tes web. Expected: gagal.
- [ ] **Step 3: Implementasi.**
  - Form tambah anggota pada MapSet terkelola punya pilihan lantai, dengan lantai aktif sebagai bawaan dan opsi "Tentukan nanti". `mapsetApi.addEntry` menerima `floor_id` opsional.
  - Anggota yang sendirian: tombol "Daftarkan ulang" dan pilihan versi dimatikan, dan teks `aloneOnFloor` tampil menggantikannya.
  - Tombol Simpan pose memakai `canSavePose`. Tanpa draf, yang disimpan adalah pose yang berlaku.
  - Usulan lintas lantai: tombol "Terapkan usulan" diganti teks `proposalOtherFloor`.
  - Dialog terbit dan daftar Masalah mengenal `floor_height_conflict`. `ContentIssue` mendapat `other_floor_id?: string`.

| Kunci `editor3d.mapset.` | id | en |
| --- | --- | --- |
| `floorLater` | Tentukan nanti | Decide later |
| `aloneOnFloor` | Peta pertama di lantai ini. Isi posisi dan tingginya di bagian Pose. Untuk mengganti versi, keluarkan peta ini, terbitkan versi barunya, lalu tambahkan lagi. | First map on this floor. Set its position and height under Pose. To change its version, remove this map, publish the new version, then add it again. |
| `proposalOtherFloor` | Usulan ini dihitung terhadap lantai lain, jadi tidak bisa diterapkan. | This proposal was computed against another floor, so it cannot be applied. |
| `registration.no_same_floor_target` | Tidak ada peta lain di lantai ini untuk dijadikan acuan | No other map on this floor to register against |
| `issueFloorHeight` | Tingginya kurang dari 2 m dari {floor}. Periksa pose petanya. | Less than 2 m above {floor}. Check the pose of its map. |

- [ ] **Step 4:** Tes web, `npx tsc --noEmit`, `npm run build`. Expected: semua lulus.
- [ ] **Step 5: Lihat di browser** dengan server coba editor di tiket, lebar desktop: form tambah anggota dengan pilihan lantai, anggota yang sendirian di lantainya, dan peringatan tinggi setelah Z peta Lantai Atas diubah menjadi 1 m. Simpan satu tangkapan layar untuk tiap keadaan.
- [ ] **Step 6:** Commit `feat(mapset): pilihan lantai dan peta sendirian di editor`.

---

### Task 5: Pemeriksaan akhir

- [ ] **Step 1:** `uv run python D:/riset-multilantai/alat/periksa_lantai.py` dari akar worktree. Expected: baris terakhir `LULUS`, dan:

```text
sekarang                 benar 24, salah 5, ambigu 23, tanpa_jawaban 8
pilih tepat              benar 47, salah 0, ambigu 0, tanpa_jawaban 13
pilih tepat + banding    benar 47, salah 0, lantai_lain 5, tanpa_jawaban 8
pilih keliru + banding   benar 0, salah 28, lantai_lain 24, tanpa_jawaban 8
```

Baris terakhir adalah batas yang diketahui: pengunjung yang salah memilih lantai tidak selalu terdeteksi.

- [ ] **Step 2:** Suite server penuh dua kali: tanpa `web/out`, lalu dengan `web/out` hasil build. Image Docker di CI memuatnya.
- [ ] **Step 3:** `uv run ruff check .`, `uv run ruff format --check .`, tes web, `npx tsc --noEmit`.
- [ ] **Step 4:** `git diff --stat 3d3192a..HEAD` hanya memuat berkas yang disebut di rencana ini.

**Tidak bisa dibuktikan di laptop:** pertanyaan lantai di dalam sesi AR dan lama jawaban di GPU. Keduanya diuji di ponsel setelah deploy, menurut bagian 7 butir 6 di spec.
