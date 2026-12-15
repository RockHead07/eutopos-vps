# MapSet rencana 4: klien `/nav/` lintas peta dan tombol lantai (rencana implementasi)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/nav/` memandu pengguna melintasi sambungan dua peta selantai dalam satu rute, dan menangani tujuan di lantai lain lewat tombol "Saya sudah di <lantai>".

**Architecture:** Jawaban `/navgraph` (v1) dan `/v2/nav` diubah ke satu bentuk, `NavModel`, oleh fungsi murni di `web/lib/navcore/navModel.ts`. Aturan menerima fix dan lantai adalah fungsi murni di `web/lib/navcore/floorGate.ts`. `session.ts` dan `page.tsx` hanya membaca `NavModel`, jadi tidak ada dua jalur tampilan.

**Tech Stack:** TypeScript 5.9, Next.js 16 (static export), React 19, PlayCanvas 2.23.3, `node --test` (Node 24 ke atas).

**Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` bagian 5, 10, 11, 12, dan 19. Kontrak: `docs/contract.md`, bagian MapSet v2.

## Global Constraints

- Saat `/v2/nav` dijawab 404, perilaku v1 tidak berubah: endpoint, bidang formulir, urutan dan isi entri log, angka penjaga, dan teks HUD sama seperti sekarang.
- Angka di `guard.ts` (`GUARD_DEFAULTS`, `QUALITY`, `DEADBAND`, jeda) dan seluruh `route.ts` tidak diubah.
- Kerangka: grid, tujuan, dan `floor_z` di `/v2/nav` berada di M. Mesh `/v2/occluder.bin` di G anggota. `pose_building` dan `alignment` dari `/v2/localize*` di M.
- Tes yang sudah ada tidak diubah, kecuali menambah tes baru di berkas yang sama.
- Tanpa dependensi npm baru. `package.json` dan `package-lock.json` tidak berubah. Tanpa perubahan di `server/`.
- Impor di `web/lib/navcore/` memakai jalur relatif berakhiran `.ts`, supaya bisa dijalankan `node --test`.
- Teks UI lewat i18n (`id.ts` dan `en.ts`). Catatan HUD di `session.ts` tetap bahasa Indonesia langsung, mengikuti yang ada.
- Komentar berbahasa Indonesia tanpa em dash. Berkas CRLF tetap CRLF.
- Repo publik: data uji hanya sintetis.
- Commit lokal per task. Tidak push, tidak PR. Tanpa atribusi AI.

## Review Focus

1. Dua lantai yang mirip: server menjawab dengan anggota lantai lain. Pin dan rute tidak boleh bergeser. Tes di Task 2.
2. Server memuat ulang MapSet saat sesi berjalan (`map_set_revision` berubah): fix ditolak dengan pesan jelas, bukan digambar di tempat salah. Tes di Task 2.
3. Tombol lantai ditekan saat foto lama masih diproses server: jawaban lama tidak boleh diterapkan ke lantai baru. Pemeriksaan `epoch` di Task 4.
4. Dua tujuan bernama sama atau ber-`id` sama dari anggota berbeda (`R1`, `R2` unik hanya per area): keduanya bisa dipilih sendiri-sendiri. Tes di Task 1.
5. MapSet tanpa lantai yang bisa dirutekan, atau satu lantai dengan `walkable: null`: halaman tetap terbuka dengan pesan, tidak galat. Tes di Task 1.

---

### Task 1: `NavModel`, satu bentuk untuk v1 dan v2

**Files:**
- Create: `web/lib/navcore/navModel.ts`
- Test: `web/lib/navcore/navModel.test.ts`

**Interfaces:**
- Consumes: `decodeWalkable`, `WalkGrid` (`route.ts`), `gToXr`, `Alignment` (`frame.ts`).
- Produces:

```ts
export type MemberPose = { tx: number; ty: number; tz: number; yawDeg: number };
export type NavTarget = { key: string; id?: string; name: string; label: string; x: number; y: number; floorId: string };
export type NavMember = {
  areaId: string | null; label: string; mapVersion: number | null; floorId: string | null; floorZ: number | null;
  pose: MemberPose; occluderUrl: string | null;
};
export type NavFloor = { floorId: string; label: string; floorZ: number | null; areaIds: string[]; grid: WalkGrid | null; targets: NavTarget[] };
export type NavModel = {
  version: 1 | 2; mapSetRevision: string | null; floors: NavFloor[]; members: NavMember[]; issues: Record<string, unknown>[];
};
export function modelFromNavgraph(raw: unknown): NavModel;
export function modelFromNavV2(raw: unknown): NavModel;
export function loadNavModel(get: (url: string) => Promise<Response>, forceV1?: boolean): Promise<NavModel>;
export function memberPoseToXr(pose: MemberPose): Alignment;
```

**Keputusan:**
- v1 menjadi satu lantai (`floorId: "v1"`, label kosong) dan satu anggota berpose nol dengan `occluderUrl: "/occluder.bin"`. `grid` bernilai `null` bila `walkable` tidak ada atau `decodeWalkable` melempar, tetapi tujuan tetap dibaca (perilaku sekarang: "grid rusak, hanya pin").
- v2: `contract_version` bukan 2, atau `floors`/`members` bukan array, melempar `Error`. `walkable: null` atau rusak di satu lantai membuat `grid: null` untuk lantai itu saja. `occluderUrl` = `/v2/occluder.bin?area_id=<encodeURIComponent>` bila `occluder` bernilai `true`, selain itu `null`.
- `issues` = `issues` tingkat atas ditambah `issues` tiap lantai yang diberi `floor_id`.
- Saringan tujuan sama dengan `targetsOf` di `page.tsx` sekarang (nama string tidak kosong, `x` dan `y` berhingga), diurutkan `localeCompare(..., "id")` menurut `label` lalu `key`.
- `key` unik di seluruh model: `<floorId>/<area_id>/<id ?? name>`. `label` = `name`. Bila nama yang sama muncul lebih dari sekali di satu lantai, `label` = `"<name> (<label anggota>)"`. Bila `label` itu pun masih sama, biarkan: `key` tetap membedakan.
- `loadNavModel`: minta `/v2/nav`. `ok` dibaca sebagai v2. 404 lanjut ke `/navgraph`. Status lain melempar `Error("http_<status>")` tanpa menyentuh `/navgraph`. `forceV1` langsung ke `/navgraph`. Galat jaringan diteruskan.
- `memberPoseToXr` = `{ yawDeg, translation: gToXr([tx, ty, tz]) }`. Putaran terhadap Z di G sama dengan putaran terhadap Y di XR dengan sudut yang sama.

- [ ] **Step 1: Tulis tes yang gagal.** Fixture dibaca dari `../../../tests/fixtures/nav_v2_response.json` dan `navgraph_response.json` relatif terhadap berkas tes (pola `import.meta.url` seperti tes lain di folder ini).
  - `v1 graph becomes one floor with identity pose`: satu lantai, satu tujuan `Lab`, `occluderUrl === "/occluder.bin"`, `mapVersion === 4`, `floorZ === null`.
  - `v1 broken grid keeps targets`: `bits` dirusak: `grid === null`, tujuan tetap ada.
  - `v2 fixture routes across the seam`: satu lantai, dua anggota, dan `planRoute(grid, RuangInduk, RuangAnggota)` sepanjang 4,9 sampai 5,4 m.
  - `v2 keeps other floors when one grid is missing`: fixture disalin di tes, lantai kedua berisi `walkable: null`: lantai pertama tetap bergrid, lantai kedua `grid === null` dan tanpa tujuan.
  - `v2 without floors is valid`: `floors: []` menghasilkan `floors.length === 0` tanpa melempar.
  - `v2 rejects another contract version`: `contract_version: 3` melempar.
  - `targets with equal id and name stay distinct`: dua tujuan `{id: "R2", name: "Tangga"}` dari `origin` dan `member`: dua `key` berbeda, label `Tangga (Origin)` dan `Tangga (Member)`. Tujuan bernama unik tidak diberi tambahan.
  - `loader falls back to v1 only on 404`: `get` palsu pencatat URL. 404 memanggil `/navgraph`. 503 melempar `http_503` dan `/navgraph` tidak dipanggil. `forceV1` tidak memanggil `/v2/nav`.
  - `member pose maps G to M in XR axes`: `applyAlignment(memberPoseToXr({ tx: 4, ty: 0, tz: 0.07, yawDeg: 90 }), gToXr([3.55, 0.45, 1.2]))` sama dengan `[3.55, 1.27, -3.55]` (toleransi 1e-9).
- [ ] **Step 2:** dari `web/`: `node --test lib/navcore/navModel.test.ts`. Expected: FAIL (modul belum ada).
- [ ] **Step 3:** Implementasikan `navModel.ts`.
- [ ] **Step 4:** Jalankan ulang Step 2. Expected: PASS.
- [ ] **Step 5: Commit** `feat(nav): satu model navigasi untuk /navgraph dan /v2/nav`.

---

### Task 2: Saringan lantai dan petunjuk anggota

**Files:**
- Create: `web/lib/navcore/floorGate.ts`
- Modify: `web/lib/navcore/replay.ts`, `web/lib/navcore/logview.ts`
- Test: `web/lib/navcore/floorGate.test.ts`, tambahan di `replay.test.ts` dan `logview.test.ts`

**Interfaces:**
- Consumes: `NavModel`, `NavMember` (Task 1).
- Produces:

```ts
export type FixOrigin = { areaId: string | null; mapVersion: number | null; mapSetRevision: string | null };
export type GateReason = "peta_berubah" | "peta_tidak_dikenal" | "tanpa_area_jalan" | "lantai_lain";
export type FixGate = { ok: true; member: NavMember } | { ok: false; reason: GateReason; member: NavMember | null };
export type OtherFloor = { floorId: string; count: number };
export const OTHER_FLOOR_STREAK = 2;
export function memberOf(model: NavModel, origin: FixOrigin): NavMember | null;
export function gateFix(model: NavModel, floorId: string, origin: FixOrigin): FixGate;
export function nextOtherFloor(previous: OtherFloor | null, gate: FixGate): OtherFloor | null;
export function suggestedFloorId(other: OtherFloor | null): string | null;
export function hintAreaId(model: NavModel, floorId: string, lastAreaId: string | null): string | null;
export function gateNote(gate: FixGate, model: NavModel): string;
```

**Keputusan:**
- v1: `gateFix` selalu `ok` dengan satu-satunya anggota. Pemeriksaan area dan versi v1 tetap di `placeMarkers`, supaya perilaku dan pesannya tidak berubah. `hintAreaId` bernilai `null`.
- v2, diperiksa berurutan: revisi berbeda menjadi `peta_berubah`. `area_id` atau `map_version` tidak cocok dengan anggota mana pun menjadi `peta_tidak_dikenal`. `floorId` anggota `null` menjadi `tanpa_area_jalan`. `floorId` anggota bukan lantai aktif menjadi `lantai_lain`.
- `nextOtherFloor`: `ok` menghasilkan `null`. `lantai_lain` dengan lantai yang sama menambah hitungan, lantai berbeda mulai lagi dari 1. Alasan lain mengembalikan `previous` apa adanya. `suggestedFloorId` baru berisi setelah `OTHER_FLOOR_STREAK`.
- `hintAreaId`: `lastAreaId` bila anggota itu ada di lantai aktif, selain itu `areaIds[0]` lantai aktif.
- `gateNote`: `peta_berubah` = "Peta di server berubah. Akhiri AR lalu muat ulang halaman." `lantai_lain` = "Jawaban datang dari <label lantai>, bukan lantai yang dipilih. Pin tetap." `tanpa_area_jalan` = "Peta <label anggota> belum punya area jalan." `peta_tidak_dikenal` = "Jawaban dari peta yang tidak dikenal. Muat ulang halaman."
- Log: sesi menulis `entry.gate = <reason>` hanya bila ditolak. `ReplayFix` mendapat bidang opsional `gated?: boolean` (opsional karena tes lama membuat objeknya tanpa bidang ini), diisi `normalizeLog` dari `typeof e.gate === "string"`, dan `replaySession` memperlakukannya seperti mutu yang gagal (`null`, `rejected`). Entri `mode: "lantai"` menjadi peristiwa `reset`, karena sesi mengosongkan penjaga di situ.
- `logview`: `verdictOf` memberi `rejected` dengan teks `ditolak: <reason>` bila `entry.gate` ada, dan `mode: "lantai"` tampil bertanda `lantai` dengan nada `warn`.

- [ ] **Step 1: Tulis tes yang gagal.** Model uji dua lantai dibuat di tes dari fixture v2 (anggota ketiga `upper`, `floor_z` 4, lantai `upper`).
  - `accepts a fix from any member on the active floor`
  - `rejects a fix from another floor`: alasan `lantai_lain`, `member.areaId === "upper"`.
  - `rejects a fix after the map set changed`: revisi berbeda menang atas alasan lain.
  - `rejects unknown members and stale versions`: `area_id` asing, dan versi berbeda pada revisi sama.
  - `rejects a member without walkable area`: anggota ber-`floor_id: null`.
  - `v1 always passes`: area dan versi apa pun.
  - `suggests another floor after two fixes in a row`: satu kali belum, dua kali ya, satu fix `ok` di antaranya mengulang hitungan, dua lantai bergantian tidak pernah menyarankan.
  - `hint prefers the last member on the active floor`: termasuk `lastAreaId` dari lantai lain yang jatuh ke `areaIds[0]`, dan v1 `null`.
  - `replay.test.ts`: fix `ok` dengan `gate: "lantai_lain"` menjadi `null` dan dihitung `rejected`. Entri `mode: "lantai"` mengosongkan penjaga.
  - `logview.test.ts`: teks untuk `gate` dan `mode: "lantai"`.
- [ ] **Step 2:** `node --test lib/navcore/floorGate.test.ts lib/navcore/replay.test.ts lib/navcore/logview.test.ts`. Expected: FAIL hanya pada tes baru.
- [ ] **Step 3:** Implementasikan.
- [ ] **Step 4:** Jalankan ulang Step 2. Expected: PASS, termasuk replay dua log lapangan lama tanpa perubahan angka.
- [ ] **Step 5: Commit** `feat(nav): saring fix dari lantai lain sebelum penjaga`.

---

### Task 3: Mesh penghalang beberapa anggota

**Files:**
- Modify: `web/lib/navar/occlusion.ts`

**Interfaces:**
- Produces, menggantikan `show(mesh)` di `OcclusionView`:
  - `add(key: string, mesh: OccluderMesh, pose: Alignment): void`
  - `setVisible(keys: ReadonlySet<string>): void`
  - `layer`, `setEnabled`, dan `setDebug` tetap.

**Keputusan:** satu entitas induk, satu entitas anak per `key` dengan `setLocalPosition(...pose.translation)` dan `setLocalEulerAngles(0, pose.yawDeg, 0)`. Anak tampil bila `key` ada di himpunan terakhir `setVisible`, dan induk mengikuti `setEnabled`. `setDebug` mengganti material semua mesh, termasuk yang ditambahkan kemudian. `add` dengan `key` yang sudah ada diabaikan.

- [ ] **Step 1:** Implementasikan. Sesuaikan pemanggil di `session.ts` seperlunya supaya tipe lulus (v1: satu `key`, pose nol, selalu tampil).
- [ ] **Step 2:** `npx tsc --noEmit`. Expected: tanpa keluaran.
- [ ] **Step 3: Commit** `feat(nav): mesh penghalang per anggota dengan posenya`.

Modul ini butuh WebGL, jadi pembuktiannya di Task 5 lewat `?occluder=debug`.

---

### Task 4: Sesi AR memakai `NavModel`

**Files:**
- Modify: `web/lib/navar/session.ts`

**Interfaces:**
- Consumes: Task 1 sampai 3.
- Produces:
  - `createNavSession` menerima `model: NavModel` dan `floorId: string`, menggantikan `navgraph`. Tipe `NavGraph` dan `NavTarget` lama dihapus dari berkas ini. `NavTarget` diimpor dari `navModel.ts`.
  - `NavState` bertambah `floorId: string`, `waitingForFloor: boolean`, `suggestedFloorId: string | null`.
  - `NavSession` bertambah `setFloor(floorId: string): void`. `markGroundTruth(point: NavTarget): string` menerima tujuan, bukan nama, karena nama bisa kembar.

**Keputusan:**
- **Lantai aktif** adalah satu variabel sesi. Darinya diturunkan `grid`, `floorZ`, minimap, dan mesh yang tampil. `waitingForFloor` = `target.floorId !== floorId`.
- **Endpoint** menurut `model.version`: v1 `/localize` dan `/localize-multi`. v2 `/v2/localize` dan `/v2/localize-multi` ditambah bidang `hint_area_id` bila `hintAreaId` tidak `null`.
- **Urutan pemeriksaan jawaban** (tunggal dan multi sama): `epoch` basi, mutu, saringan lantai, penjaga. Mutu memakai `floorZ` anggota dari `memberOf` untuk v2, dan `floorZ` lantai untuk v1. `nextOtherFloor` hanya dihitung untuk jawaban yang lolos mutu.
- Fix yang ditolak saringan: tulis `entry.gate`, tampilkan `gateNote`, jangan memanggil penjaga, `rememberHeight`, atau `applyGuard`. Jedanya kembali `FAST_INTERVAL_MS`.
- `lastAreaId` diisi dari fix yang keputusannya `accepted` atau `confirmed`, dan dikosongkan oleh `setFloor`.
- **`placeMarkers`:** pemeriksaan `area_id`, `map_version`, dan `floor_z` beserta pesannya tetap untuk v1. v2 sudah disaring, jadi hanya memeriksa `floorZ` lantai.
- **`setFloor`:** abaikan bila sama dengan lantai aktif. Bila sesi berjalan, kosongkan keadaan persis seperti `trackingBreak` (pindahkan badannya ke satu fungsi bersama, termasuk `epoch++`), tanpa menambah `breaks`. Catat `{ mode: "lantai", status: <label>, floorId }`. Tanpa sesi berjalan hanya mengganti lantai, minimap, dan mesh.
- **Menunggu pindah lantai:** `onFrame` berhenti sebelum pengambilan foto, pin, chevron, dan penghalang tersembunyi. Catatan HUD dikosongkan karena halaman yang menampilkan petunjuknya. `trackingBreak` saat menunggu tidak menimpa keadaan itu.
- **Mesh:** minta mesh anggota lantai aktif yang `occluderUrl`-nya ada, sekali per anggota selama sesi halaman. `occluderTriangles` = jumlah segitiga mesh yang tampil. Kegagalan satu mesh tidak memengaruhi yang lain. `?occluder=off` tetap berlaku. Jawaban yang tiba setelah lantai berganti disimpan tetapi tidak ditampilkan.
- **Minimap** dibuat ulang untuk grid lantai aktif. Bila lantai tanpa grid, kanvasnya dibersihkan.
- **Log v2:** entri `sesi` mendapat `mapSetRevision` dan `floorId`. Entri lokalisasi mendapat `areaId`, `mapVersion`, `mapSetRevision`, `hint`, dan `candidates`, untuk tunggal maupun multi. Satu entri `{ mode: "mapset", status: "<n> masalah", issues }` di awal bila `issues` tidak kosong. Di v1 tidak satu pun bidang ini ditulis.
- `reason: "ambiguous_member"` memberi catatan "Dua peta memberi posisi berbeda. Arahkan HP pelan ke sekeliling."
- `preview(from)` memakai lantai `target`. Saat `waitingForFloor`, `preview` tidak berbuat apa-apa.

- [ ] **Step 1:** Implementasikan. Logika yang bisa diuji tanpa WebXR ditaruh di Task 1 atau 2 beserta tesnya, bukan di sini.
- [ ] **Step 2:** `npx tsc --noEmit` dan `node --test "lib/**/*.test.ts"`. Expected: tipe hanya boleh gagal di `app/nav/page.tsx` (diperbaiki Task 5), semua tes lulus.
- [ ] **Step 3:** Baca ulang diff `session.ts` khusus jalur v1 dan tulis di laporan, per perubahan, kenapa v1 tidak terpengaruh.

Task 4 dan Task 5 di-commit bersama di akhir Task 5, karena halaman tidak lulus tipe di antaranya.

---

### Task 5: Halaman, tombol lantai, dan teks

**Files:**
- Modify: `web/app/nav/page.tsx`, `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`
- Test: tambahan di `web/lib/i18n/i18n.test.ts`

**Keputusan:**
- Muat lewat `loadNavModel(fetch, query.get("mapset") === "off")`. Galat menampilkan pesan dan tombol `arNav.retry` yang memuat ulang data. `http_503` memakai `arNav.mapLoading`, selain itu `arNav.loadError`.
- `floors.length === 1`: lantai terpilih otomatis dan tidak ada unsur lantai yang tampil. Lebih dari satu: kelompok pilihan `arNav.whereAreYou` di atas daftar tujuan (tombol dengan `aria-pressed`, tinggi sentuh minimal 44 px), tanpa pilihan bawaan, dan daftar tujuan diberi judul per lantai.
- Sesi dibuat setelah tujuan DAN lantai ada. **Jebakan:** mengganti lantai tidak boleh membuat ulang sesi, karena itu menutup AR. Efeknya bergantung pada `target`, `loaded`, dan "lantai sudah dipilih" (boolean), sedangkan nilai lantainya dibaca lewat ref. Pergantian lantai memanggil `sessionRef.current?.setFloor(id)`.
- Identitas tujuan di seluruh halaman memakai `key`, bukan `name`: `key` kanvas, `aria-pressed`, dan pilihan titik ground truth. `previewFrom` di URL tetap mencocokkan nama, dan titik bawaannya dicari di lantai tujuan. Daftar memakai `label`.
- HUD saat lantai lebih dari satu: baris `arNav.youAreOn`. Untuk tiap lantai lain satu tombol `arNav.imOnFloor`. Bila `waitingForFloor`, tampilkan `arNav.goToFloor` dan tombol lantai tujuan memakai varian utama. Bila `suggestedFloorId` terisi, tampilkan `arNav.otherFloor`.
- Pilihan titik ground truth hanya berisi tujuan di lantai aktif. Bila tujuan sesi ada di lantai lain, titik bawaannya tujuan pertama di lantai aktif.
- `floors` kosong: tampilkan `arNav.noTargets`.

| Kunci | id | en |
|---|---|---|
| `arNav.retry` | Coba lagi | Try again |
| `arNav.mapLoading` | Peta sedang disiapkan server. Coba lagi sebentar lagi. | The server is preparing the map. Try again in a moment. |
| `arNav.whereAreYou` | Anda sekarang di lantai mana? | Which floor are you on? |
| `arNav.youAreOn` | Posisi: {floor} | Location: {floor} |
| `arNav.imOnFloor` | Saya sudah di {floor} | I am on {floor} |
| `arNav.goToFloor` | Tujuan ada di {floor}. Pindah lantai dulu tanpa melihat HP, lalu tekan tombol di bawah. | Your destination is on {floor}. Change floors without looking at your phone, then press the button below. |
| `arNav.otherFloor` | Kamera tampaknya berada di {floor}. Kalau benar, tekan tombolnya. | The camera seems to be on {floor}. If so, press its button. |

- [ ] **Step 1: Tulis tes yang gagal:** ketujuh kunci ada di kedua locale dengan parameter yang sama. Jalankan `node --test lib/i18n/i18n.test.ts`. Expected: FAIL.
- [ ] **Step 2:** Implementasikan halaman dan teks.
- [ ] **Step 3:** `node --test "lib/**/*.test.ts"`, `npx tsc --noEmit`, `npm run build`. Expected: semua lulus.
- [ ] **Step 4: Periksa di browser desktop** dengan server tiruan (perintah ada di tiket) pada ukuran 390 x 844:

| Mode | URL | Yang harus terlihat |
|---|---|---|
| `v2` | `/nav/?preview=1&previewFrom=Ruang Satu&occluder=debug` | Tanpa pertanyaan lantai. Daftar berisi `Tangga (Peta A induk)` dan `Tangga (Peta A sayap)`. Tujuan Ruang Dua: rute 18,2 m berbelok di sambungan, dua dinding oranye bersebelahan di tengah layar (milik anggota pertama di kanan, anggota kedua di kiri), 4 segitiga |
| `v2-dua` | `/nav/?preview=1` | Pertanyaan lantai tampil, Mulai AR mati sampai dijawab. Pilih Lantai B dan Ruang Tiga, buka pratinjau, lalu tekan "Saya sudah di Lantai A": pin dan rute hilang, petunjuk pindah lantai tampil |
| `v1` | `/nav/?preview=1` | Sama dengan sebelum perubahan. `/__log` berisi `/v2/nav`, `/navgraph`, `/occluder.bin` |
| `v2` | `/nav/?preview=1&mapset=off` | Daftar v1, `/__log` tanpa `/v2/` |
| `memuat` | `/nav/?preview=1` | Pesan peta disiapkan dan tombol Coba lagi. Ganti mode ke `v2`, tekan tombolnya: daftar tampil tanpa memuat ulang halaman |

  Konsol browser tidak boleh berisi galat baru.
- [ ] **Step 5: Commit** (Task 4 dan 5) `feat(nav): rute lintas peta dan tombol pindah lantai`.

---

### Task 6: Dokumen dan verifikasi akhir

**Files:**
- Modify: `deploy/README.md` (bagian Lokalisasi MapSet)

- [ ] **Step 1:** Tambahkan ke `deploy/README.md`: `/nav/` memilih mode sendiri dari `/v2/nav`, `?mapset=off` untuk perbandingan, dan arti penolakan fix dan pergantian lantai di log (`gate`, `mode: "lantai"`).
- [ ] **Step 2:** `node --test "lib/**/*.test.ts"`, `npx tsc --noEmit`, `npm run build`. Expected: semua lulus, 0 gagal.
- [ ] **Step 3:** `git diff --check feat/mapset-nav..HEAD`, `git status --short`, dan `git diff --stat feat/mapset-nav..HEAD -- server tests web/package.json web/package-lock.json web/lib/navcore/guard.ts web/lib/navcore/route.ts`. Expected: ketiganya kosong.
- [ ] **Step 4: Commit** `docs(nav): mode MapSet di halaman /nav/`.

## Penerimaan setelah selesai (bukan bagian agen pelaksana)

- Claude: menjalankan klien ini dengan jawaban `/v2/nav` dan mesh asli, dan memeriksa ulang jalur v1.
- Bagus, di lapangan: satu rute dari peta induk ke tujuan di peta kedua tanpa mengganti area, dengan jalur v1 sebagai pembanding.
- Tombol lantai baru bisa diuji di lapangan setelah MapSet berisi dua lantai.

## Batas yang diketahui

- Bila dua lantai sangat mirip dan server terus memilih anggota lantai lain, pengguna tidak mendapat posisi salah, tetapi juga tidak mendapat posisi. Menyaring kandidat menurut lantai di server menyusul bila uji lapangan menunjukkan ini terjadi.
- Di daerah tumpang tindih, dua mesh penghalang tampil bersamaan dan bisa berselisih sekitar 0,2 m.
