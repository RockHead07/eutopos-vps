# Acuan tinggi kamera setelah pindah lantai (rencana implementasi)

**Status:** dieksekusi (tiket 39), menunggu merge. Web 431 lulus, server 1562 lulus dan 9 dilewati. Belum dicoba di sesi AR hidup di ponsel.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Setelah pindah lantai di `/nav/`, fix lokalisasi yang benar kembali diterima, dan acuan tinggi kamera yang melenceng pulih sendiri.

**Architecture:** Satu modul murni baru (`heightRef.ts`) memegang acuan tinggi, aturan semai ulang, dan tinggi mata. Sesi AR dan bangku replay memakainya, jadi keduanya tidak bisa berbeda. Acuan dikosongkan saat pindah lantai dan disemai ulang bila tiga fix berturut-turut hanya gagal di selisih tinggi dan saling dekat.

**Tech Stack:** TypeScript, `node --test`. Tanpa dependensi baru. Hanya `web/`.

**Spec:** `docs/specs/2026-12-18-acuan-tinggi-pindah-lantai-design.md`. Bila bertentangan, spec yang menang.

## Global Constraints

- Angka tetap: `window` 15, `minValues` 3, `reseedCount` 3, `reseedSpreadM` 0,15. `QUALITY` (`minInliers` 100, tinggi 1,0 sampai 2,0 m, `maxHeightDeviationM` 0,25) dan `fixQuality` tidak berubah.
- Penjaga lompatan (`createJumpGuard`) tidak berubah.
- Hanya `web/`. Tanpa dependensi baru. Tidak menyentuh `server/`, `tests/`, editor, dan `web/lib/mapset/`.
- Tes lama tidak diubah, dilewati, atau dilonggarkan.
- Repo publik: tanpa log lapangan nyata, posisi, nama area, atau bentuk gedung. Tes memakai angka buatan.
- Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Pengguna memegang HP lebih tinggi atau lebih rendah setelah tangga (selisih tetap sekitar 0,37 m): koreksi pulih. Task 1 dan Task 3.
2. Tinggi fix yang saling bertentangan tidak boleh menyemai ulang. Task 1.
3. Setelah semai ulang, fix yang melompat jauh tetap ditahan penjaga. Task 3.
4. Tinggi di luar 1,0 sampai 2,0 m tidak pernah ikut menyemai ulang. Task 3.
5. Tinggi `null` (peta tanpa `floor_z`) tidak pernah memanggil semai ulang dan tidak pernah ditolak oleh selisih. Task 2 (pembacaan diff) dan tes replay lama `replayOf2237HasNoConfirmedJump`.

## Peta berkas

| Berkas | Tanggung jawab |
| --- | --- |
| `web/lib/navcore/heightRef.ts` (baru) | Acuan tinggi: nilai, median, semai ulang, tinggi mata |
| `web/lib/navcore/heightRef.test.ts` (baru) | Tes modul di atas |
| `web/lib/navar/session.ts` | Memakai `HeightRef`, tidak membawa acuan lewat `setFloor`, mencatat `referenceM` dan `acuan_baru` |
| `web/lib/navcore/replay.ts` | Memakai `HeightRef`, mengosongkannya di peristiwa `pindah` |
| `web/lib/navcore/replay.test.ts` | Tes replay baru (tes lama tidak diubah) |

---

### Task 1: Modul `heightRef`

**Files:**
- Create: `web/lib/navcore/heightRef.ts`
- Test: `web/lib/navcore/heightRef.test.ts`

**Interfaces:**
- Consumes: `median(values: readonly number[]): number | null` dari `web/lib/navcore/guard.ts`.
- Produces:

```ts
export const HEIGHT_REF = { window: 15, minValues: 3, reseedCount: 3, reseedSpreadM: 0.15 } as const;
export type HeightRef = {
  accept(heightM: number): void;
  deviated(heightM: number): boolean;
  reference(): number | null;
  eye(): number | null;
  reset(): void;
  readonly size: number;
};
export function createHeightRef(options?: Partial<typeof HEIGHT_REF>): HeightRef;
```

- [ ] **Step 1: Tulis tes yang gagal** di `heightRef.test.ts`. Pembantu: `const filled = (...v: number[]) => { const r = createHeightRef(); v.forEach(x => r.accept(x)); return r; };`

```ts
test("reference needs three accepted heights but eye needs one", () => {
  const r = createHeightRef();
  assert.equal(r.reference(), null);
  assert.equal(r.eye(), null);
  r.accept(1.4);
  assert.equal(r.eye(), 1.4);
  assert.equal(r.reference(), null);
  r.accept(1.6);
  assert.equal(r.reference(), null);
  r.accept(1.5);
  assert.equal(r.reference(), 1.5);
});

test("accept keeps only the newest window", () => {
  const r = createHeightRef();
  for (let i = 0; i < 15; i++) r.accept(1.0);
  for (let i = 0; i < 15; i++) r.accept(1.5);
  assert.equal(r.size, HEIGHT_REF.window);
  assert.equal(r.reference(), 1.5);
});

test("three consistent deviations reseed the reference", () => {
  const r = filled(1.14, 1.13, 1.48);
  assert.equal(r.reference(), 1.14);
  assert.equal(fixQuality({ inliers: 600, cameraHeightM: 1.5, referenceHeightM: r.reference() }).reason, "tinggi_menyimpang");
  assert.equal(r.deviated(1.5), false);
  assert.equal(r.deviated(1.58), false);
  assert.equal(r.deviated(1.57), true);
  assert.equal(r.reference(), 1.57);
  assert.equal(r.eye(), 1.57);
  assert.equal(fixQuality({ inliers: 600, cameraHeightM: 1.55, referenceHeightM: r.reference() }).ok, true);
});

test("deviations that disagree with each other never reseed", () => {
  const r = filled(1.14, 1.13, 1.15);
  for (const h of [1.5, 1.9, 1.3, 1.7, 1.45, 1.95]) assert.equal(r.deviated(h), false);
  assert.equal(r.reference(), 1.14);
});

test("an accepted fix restarts the count", () => {
  const r = filled(1.14, 1.13, 1.15);
  r.deviated(1.5);
  r.deviated(1.52);
  r.accept(1.14);
  assert.equal(r.deviated(1.51), false);
  assert.equal(r.deviated(1.5), false);
  assert.equal(r.deviated(1.52), true);
});

test("reset clears values and pending deviations", () => {
  const r = filled(1.1, 1.2, 1.3);
  r.deviated(1.6);
  r.reset();
  assert.equal(r.size, 0);
  assert.equal(r.reference(), null);
  assert.equal(r.eye(), null);
  assert.equal(r.deviated(1.6), false);
  assert.equal(r.deviated(1.6), false);
  assert.equal(r.deviated(1.6), true);
});
```

Impor di atas: `assert`, `test`, `createHeightRef`, `HEIGHT_REF` dari `./heightRef.ts`, dan `fixQuality` dari `./guard.ts`.

- [ ] **Step 2: Jalankan, harus gagal.** Dari `web/`: `node --test lib/navcore/heightRef.test.ts`. Expected: gagal karena `heightRef.ts` belum ada.
- [ ] **Step 3: Implementasi `createHeightRef` di `heightRef.ts`** sesuai bagian 4 spec. Nilai disimpan terbaru di belakang. Daftar menyimpang hanya menyimpan `reseedCount` terakhir. Semai ulang mengganti nilai dengan tiga tinggi itu, mengosongkan daftar, dan mengembalikan `true`. `accept` mengosongkan daftar menyimpang. Komentar Indonesia singkat.
- [ ] **Step 4: Jalankan, harus lulus.** `node --test lib/navcore/heightRef.test.ts`. Expected: 6 lulus, 0 gagal.
- [ ] **Step 5: Commit.** `git add web/lib/navcore/heightRef.ts web/lib/navcore/heightRef.test.ts` lalu `git commit -m "feat(nav): acuan tinggi kamera yang bisa disemai ulang"`.

### Task 2: Sesi AR memakai `HeightRef`

**Files:**
- Modify: `web/lib/navar/session.ts` (tempat: tipe `Run` baris 89, `resetPosition` 609, `setFloor` 672 dan 683 sampai 687, `qualityOf` 758 sampai 766, `rememberHeight` 768 sampai 772, `renderTick` 984, `started` 1130, dan konstanta `HEIGHT_WINDOW` 41)

**Interfaces:**
- Consumes: `createHeightRef`, `HeightRef` dari `../navcore/heightRef.ts` (Task 1).
- Produces: `Run.heights: HeightRef`. `qualityOf` mengembalikan `Quality & { heightM: number | null; referenceM: number | null }`. Log berisi entri `{ mode: "tinggi", status: "acuan_baru", heightM, referenceM }` bila semai ulang terjadi.

`session.ts` tidak punya tes otomatis dan rencana ini tidak membuatnya. Kompiler memandu perubahannya.

- [ ] **Step 1: Ubah tipe dulu.** Ganti `heights: number[]` di `Run` menjadi `heights: HeightRef`, impor modul baru, lalu jalankan `npx tsc --noEmit` dari `web/`. Expected: galat di setiap tempat yang masih memakai larik. Jalankan juga `grep -n "heights\|qualityOf\|rememberHeight\|HEIGHT_WINDOW" web/lib/navar/session.ts` dan pastikan tidak ada pemakaian yang luput dari daftar di atas.
- [ ] **Step 2: Ubah tiap tempat.**
  - `started`: `heights: createHeightRef()`.
  - `resetPosition`: `run.heights.reset()`.
  - `setFloor`: tinggi mata `run.heights.eye() ?? DEFAULT_EYE_M`, dihitung **sebelum** `resetPosition`, seperti sekarang. **Hapus** `const heights = run.heights;` dan `run.heights = heights;`. Acuan tidak lagi dibawa.
  - `renderTick`: `run.heights.eye() ?? DEFAULT_EYE_M`.
  - `qualityOf`: `const reference = run.heights.reference();` dan sertakan `referenceM: reference` di hasil. Cabang tanpa `heightM` mengembalikan `referenceM: null`.
  - `rememberHeight`: panggil `run.heights.accept(quality.heightM)` untuk keputusan `accepted` atau `confirmed` dengan `heightM` bukan `null`. Hapus pemakaian `HEIGHT_WINDOW` dan konstantanya.
  - Cabang `session === run && alignment && !quality.ok`: bila `quality.reason === "tinggi_menyimpang"` dan `quality.heightM !== null` dan `run.heights.deviated(quality.heightM)` bernilai `true`, panggil `record({ time: new Date().toISOString(), mode: "tinggi", status: "acuan_baru", heightM: quality.heightM, referenceM: run.heights.reference() })`. Catatan `Fix diabaikan` yang ada tetap.
  - Hapus impor `median` bila tidak terpakai lagi.
- [ ] **Step 3: Periksa.** `npx tsc --noEmit` bersih. `node --test "lib/**/*.test.ts"` dari `web/`: semua lulus, jumlahnya sama dengan sebelum Task 1 ditambah tes Task 1.
- [ ] **Step 4: Baca diff** (`git diff`) dan pastikan: tidak ada pemakaian `deviated` untuk alasan selain `tinggi_menyimpang`, tidak ada pemanggilan saat `heightM` `null`, dan tinggi mata di `setFloor` dihitung sebelum pengosongan.
- [ ] **Step 5: Commit.** `git add web/lib/navar/session.ts` lalu `git commit -m "fix(nav): acuan tinggi tidak dibawa melewati pindah lantai dan bisa pulih"`.

### Task 3: Replay memakai modul yang sama

**Files:**
- Modify: `web/lib/navcore/replay.ts` (`HEIGHT_WINDOW` baris 20, `heights` di `replaySession`, peristiwa `reset` dan `pindah`, hitungan `reference`, dan penambahan tinggi)
- Test: `web/lib/navcore/replay.test.ts` (tambah di akhir, tes lama tidak diubah)

**Interfaces:**
- Consumes: `createHeightRef` dari `./heightRef.ts` (Task 1). Pembantu tes yang sudah ada: `nav`, `rot`, `normalizeLog`, `replaySession`.
- Produces: perilaku replay sama dengan sesi: `pindah` dan `reset` mengosongkan acuan, dan fix yang hanya gagal `tinggi_menyimpang` memanggil `deviated`.

- [ ] **Step 1: Tulis tes yang gagal.** Pembantu: `const heightsAt = (hs: number[], start = 0) => hs.map((h, i) => nav({ time: \`2000-01-01T00:00:${String(start + i).padStart(2, "0")}.000Z\`, pose: { position: [(start + i) * 2, 0, 0], rotation: rot }, quality: { heightM: h } }));`

```ts
test("replay does not carry the height reference across a transfer", () => {
  const transfer = nav({ time: "2000-01-01T00:00:10.000Z", mode: "pindah", proposed: { yawDeg: 0, translation: [0, 0, 0] } });
  const { decisions } = replaySession(normalizeLog([...heightsAt([1.14, 1.13, 1.15]), transfer, ...heightsAt([1.5, 1.52, 1.51], 11)]));
  assert.deepEqual(decisions.slice(0, 3), ["accepted", "accepted", "accepted"]);
  assert.ok(decisions.slice(3).every((d) => d !== null));
});

test("replay reseeds the reference after three consistent deviations", () => {
  const { decisions } = replaySession(normalizeLog(heightsAt([1.14, 1.13, 1.15, 1.5, 1.52, 1.51, 1.5, 1.52])));
  assert.deepEqual(decisions.slice(3, 6), [null, null, null]);
  assert.equal(decisions[6], "accepted");
  assert.equal(decisions[7], "accepted");
});

test("a reseeded reference does not bypass the jump guard", () => {
  const jump = nav({ time: "2000-01-01T00:00:07.000Z", pose: { position: [14, 0, 0], rotation: rot },
    quality: { heightM: 1.5 }, proposed: { yawDeg: 0, translation: [20, 0, 0] } });
  const { decisions } = replaySession(normalizeLog([...heightsAt([1.14, 1.13, 1.15, 1.5, 1.52, 1.51, 1.5]), jump]));
  assert.notEqual(decisions[7], "accepted");
});

test("replay never reseeds from implausible heights", () => {
  const { decisions } = replaySession(normalizeLog(heightsAt([1.5, 1.5, 1.5, 0.8, 0.8, 0.8, 0.8, 1.5])));
  assert.deepEqual(decisions.slice(3, 7), [null, null, null, null]);
  assert.equal(decisions[7], "accepted");
});
```

- [ ] **Step 2: Jalankan, harus gagal.** `node --test lib/navcore/replay.test.ts`. Expected: tes pertama dan kedua gagal (fix setelah tangga masih `null`), tes lama lulus.
- [ ] **Step 3: Ubah `replay.ts`.** Ganti larik `heights` dengan `createHeightRef()` dan hapus `HEIGHT_WINDOW` lokal. Peristiwa `reset` dan `pindah` memanggil `heights.reset()`. Acuan memakai `heights.reference()`. Setelah `fixQuality`, bila `!e.gated && e.status === "ok" && e.proposed && q.reason === "tinggi_menyimpang" && e.heightM !== null`, panggil `heights.deviated(e.heightM)`. Penambahan tinggi untuk fix yang diterima memakai `heights.accept(e.heightM)`. Hapus impor `median` dan konstanta `HEIGHT_WINDOW` lokal bila tidak terpakai lagi.
- [ ] **Step 4: Jalankan, harus lulus.** `node --test "lib/**/*.test.ts"` dari `web/`. Expected: semua lulus, termasuk `replayRejectsAHeightFarFromTheAcceptedMedian` dan `replayReproducesLoggedDecisionsOf2201` tanpa diubah.
- [ ] **Step 5: Commit.** `git add web/lib/navcore/replay.ts web/lib/navcore/replay.test.ts` lalu `git commit -m "fix(nav): replay memakai acuan tinggi yang sama dengan sesi"`.

### Task 4: Pembuktian akhir (tanpa commit)

**Files:** tidak ada yang diubah.

- [ ] **Step 1: Seluruh tes.** Dari `web/`: `node --test "lib/**/*.test.ts"`, `npx tsc --noEmit`, `npm run build`. Dari akar worktree, lingkungan tes server seperti di tiket: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`. Expected: semua lulus dan bersih. Catat baris ringkasan mentahnya.
- [ ] **Step 2: Jalur terlarang.** `git diff --stat <SHA dasar>..HEAD -- server tests deploy spike pyproject.toml uv.lock web/package.json web/package-lock.json web/lib/mapset web/components`. Expected: kosong.
- [ ] **Step 3: Halaman pengunjung di browser** (server coba `nav-stub` mode `v2-tangga`, dibuka di `http://127.0.0.1:4325/nav/?preview=1`). Pilih tujuan di lantai lain, tekan Jalankan, lewati tangga lewat tombol, dan pastikan pindah lantai tetap jalan tanpa galat konsol. Ini hanya uji kemunduran: pratinjau tidak menghasilkan fix lokalisasi, jadi aturan tinggi tidak terlihat di sini.
- [ ] **Step 4: Tulis laporan** sesuai bagian Response di tiket.
