# Penghubung lantai 2 dari 3: rute antar lantai, mode teks (rencana implementasi)

**Status:** dieksekusi, Task 1 sampai 5 selesai (2026-12-17). Uji di ponsel dan uji lapangan 5 naik dan 5 turun belum dilakukan.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pengunjung diantar ke tujuan di lantai lain lewat tangga atau lift, dan rute langsung tampil begitu ia menekan "Saya sudah di Lantai X".

**Architecture:** Perencana murni menyusun daftar bagian (jalan, naik, jalan) dari grid per lantai dan penghubung. Sesi AR menjalankan satu bagian jalan pada satu waktu. Saat pindah lantai, posisi dari pelacakan HP dibawa ke lantai baru dan menjadi acuan awal penjaga.

**Tech Stack:** TypeScript, PlayCanvas, WebXR, Next.js static export, `node --test`. Tanpa dependensi baru, tanpa perubahan server.

**Spec:** `docs/specs/2026-12-17-penghubung-lantai-design.md` bagian 7, mode teks di bagian 8, dan tabel penempatan di bagian 9. Bila bertentangan, spec yang menang.

**Prasyarat:** rencana 1 sudah masuk `main`.

## Global Constraints

- Angka tetap: sampai di titik henti 1,5 m; batal naik bila lebih dari 3 m mendatar dan tinggi masih dalam 0,7 m dari lantai asal; posisi dipertahankan bila 2 m atau kurang dari titik henti; biaya lift 15 m; tinggi HP bawaan 1,5 m.
- MapSet tanpa penghubung, MapSet satu lantai, dan endpoint v1 berperilaku sama seperti sekarang, termasuk teksnya.
- `planRoute`, `GUARD_DEFAULTS`, `QUALITY`, dan nilai di `floorCheck.ts` tidak diubah.
- Mode teks tidak pernah menggambar panah di tangga, walau `stair_guidance` berisi `arrows`.
- Foto tidak dikirim sejak sampai di titik henti sampai lantai berganti atau pengguna batal naik.
- Repo publik: tanpa data gedung. Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Pelacakan putus di tangga: posisi lama tidak boleh dipakai di lantai baru. Sekarang putusnya pelacakan tidak dicatat selama menunggu pindah lantai. Task 2 dan 3.
2. Jawaban foto yang masih di jalan saat pengguna sampai di tangga: dibuang. Task 3.
3. Pengguna berdiri di mulut tangga lalu pergi ke arah lain: rute biasa berlanjut tanpa tombol. Task 2.
4. Dua tangga dengan jarak hampir sama: rute tidak berganti tangga tiap 1 m. Task 3.
5. Lantai tujuan ada, tetapi titik hentinya di pulau terpisah: perilaku sekarang (minta pindah lantai), bukan rute menembus dinding. Task 1.

## Peta berkas

| Berkas | Tanggung jawab |
| --- | --- |
| `web/lib/navcore/itinerary.ts` (baru) | Menyusun rute lintas lantai |
| `web/lib/navcore/transfer.ts` (baru) | Aturan sampai, batal, dan penempatan |
| `web/lib/navcore/navModel.ts`, `frame.ts`, `floorCheck.ts`, `replay.ts` | Penghubung di model, geser penyelarasan, keadaan setelah pindah |
| `web/lib/navar/session.ts`, `web/app/nav/page.tsx` | Menjalankan bagian rute, tombol, pratinjau berjalan |
| `web/lib/mapset/routeTest.ts`, `web/components/mapset/MapSetRoutePanel.tsx` | Uji rute lintas lantai |

---

### Task 1: Perencana rute lintas lantai

**Files:**
- Create: `web/lib/navcore/itinerary.ts`, `web/lib/navcore/itinerary.test.ts`
- Modify: `web/lib/navcore/navModel.ts`, `web/lib/navcore/navModel.test.ts`

**Interfaces (Produces):**

```ts
// web/lib/navcore/navModel.ts
export type NavConnector = {
  id: string; name: string; kind: "stairs" | "elevator"; points: { floorId: string | null; x: number; y: number; z: number }[];
};
// NavModel mendapat: connectors: NavConnector[]; stairGuidance: "text" | "arrows"

// web/lib/navcore/itinerary.ts
export const ELEVATOR_COST_M = 15;
export type Place = { floorId: string; point: Vec2 };
export type RouteFloor = { floorId: string; grid: WalkGrid | null };
export type WalkLeg = { kind: "walk"; floorId: string; points: Vec2[]; lengthM: number };
export type RideLeg = {
  kind: "ride"; connector: NavConnector; fromFloorId: string; toFloorId: string; path: Vec3[]; lengthM: number; up: boolean;
};
export type Itinerary = { legs: (WalkLeg | RideLeg)[]; lengthM: number };
export function planItinerary(floors: readonly RouteFloor[], connectors: readonly NavConnector[], start: Place, goal: Place): Itinerary | null;
export function floorsConnected(connectors: readonly NavConnector[], from: string, to: string): boolean;
```

- [ ] **Step 1: Tes yang gagal** di `itinerary.test.ts`, dengan grid dari `gridFromRows`.

| Tes | Susunan dan harapan |
| --- | --- |
| `same floor keeps the plain route` | Satu `WalkLeg` yang `points` dan `lengthM`-nya sama dengan `planRoute` |
| `two floors use the stairs` | `walk, ride, walk`. `ride.path` terurut dari lantai asal, `up` benar, `lengthM` total adalah jumlah ketiganya |
| `the same stairs work downwards` | Tangga yang sama dari lantai atas: `path` terbalik dan `up` salah |
| `three floors chain two stairs` | `walk, ride, walk, ride, walk` |
| `an elevator goes straight to the floor` | Lift tiga lantai: satu `ride` dari lantai 1 ke 3, biaya 15, `lengthM` 0, `path` dua titik |
| `cheapest connector wins` | Tangga 12 m di ujung jauh kalah dari lift di dekat pengguna, dan sebaliknya |
| `unreachable stops are skipped` | Titik henti di pulau terpisah: memakai penghubung lain, atau `null` bila tidak ada |
| `no connector gives null` | `null`, dan `floorsConnected` `false` |
| `a blocked floor may detour` | Tujuan selantai di pulau lain yang tersambung lewat lantai atas: rute lewat lantai atas. Bila `planRoute` langsung berhasil, rute langsung selalu dipakai walau lebih panjang |
| `missing grid never throws` | Lantai dengan `grid: null` dilewati |

Di `navModel.test.ts`: `connectors to hidden floors are dropped`. Tangga ke lantai yang disaring tidak masuk model. Lift kehilangan titik di lantai yang disaring dan dibuang bila tersisa satu. Respons tanpa `connectors` dan `stair_guidance` memberi `[]` dan `"text"`, begitu juga model v1.

- [ ] **Step 2:** `node --test "lib/**/*.test.ts"` dari `web/`. Expected: gagal, modul belum ada.
- [ ] **Step 3: Implementasi.** Dijkstra di atas posisi awal, tujuan, dan semua titik henti. Sisi selantai memakai panjang `planRoute`, sisi tangga panjang 3D, sisi lift `ELEVATOR_COST_M`. `planRoute` dua titik yang sama dihitung sekali. Titik yang tidak punya sel jalan dalam 0,5 m tetap boleh dipakai, karena admin sudah diberi peringatan di editor.
- [ ] **Step 4:** Jalankan lagi. Expected: semua lulus.
- [ ] **Step 5:** Commit `feat(nav): rute lintas lantai lewat penghubung`.

---

### Task 2: Aturan pindah lantai

**Files:**
- Create: `web/lib/navcore/transfer.ts`, `web/lib/navcore/transfer.test.ts`
- Modify: `web/lib/navcore/frame.ts`, `web/lib/navcore/floorCheck.ts`, `web/lib/navcore/replay.ts` dan tesnya

**Interfaces (Produces):**

```ts
// web/lib/navcore/transfer.ts. `user` = posisi HP di M, `eyeM` = tinggi HP di atas lantai.
export const STOP_REACHED_M = 1.5, LEAVE_M = 3, LEAVE_HEIGHT_M = 0.7, KEEP_M = 2, DEFAULT_EYE_M = 1.5;
export function reachedStop(user: Vec3, stop: Vec3): boolean;                    // mendatar saja
export function leftStop(user: Vec3, stop: Vec3, eyeM: number): boolean;
export type Placement = { kind: "keep" | "snap"; shiftM: Vec3 } | { kind: "reset" };
export function placeOnFloor(input: { user: Vec3; stop: Vec3; eyeM: number; tracked: boolean; ride: "stairs" | "elevator" }): Placement;

// web/lib/navcore/frame.ts
export function shiftAlignment(a: Alignment, deltaM: Vec3): Alignment;           // geser di kerangka M

// web/lib/navcore/floorCheck.ts
export function settledFloorCheck(): FloorCheck;                                 // pembanding mati, menyala lagi oleh low_streak
```

- [ ] **Step 1: Tes yang gagal.**

```ts
const stop: Vec3 = [10, 5, 4];
const input = { stop, eyeM: 1.3, tracked: true, ride: "stairs" as const };

test("placement keeps, snaps or resets the position", () => {
  assert.deepEqual(placeOnFloor({ ...input, user: [11, 5, 5] }), { kind: "keep", shiftM: [0, 0, 4 + 1.3 - 5] });
  assert.equal(placeOnFloor({ ...input, user: [12, 5, 5] }).kind, "keep");
  assert.deepEqual(placeOnFloor({ ...input, user: [12.5, 6, 5] }), { kind: "snap", shiftM: [-2.5, -1, 4 + 1.3 - 5] });
  assert.deepEqual(placeOnFloor({ ...input, user: [10, 5, 5], tracked: false }), { kind: "reset" });
  assert.deepEqual(placeOnFloor({ ...input, user: [10, 5, 5], ride: "elevator" }), { kind: "reset" });
});

test("walking away cancels the ride, walking down the stairs does not", () => {
  const mouth: Vec3 = [0, 0, 4];
  assert.equal(leftStop([3.1, 0, 5.3], mouth, 1.3), true);
  assert.equal(leftStop([2.9, 0, 5.3], mouth, 1.3), false);
  assert.equal(leftStop([3.1, 0, 4.5], mouth, 1.3), false); // turun 0,8 m: sedang di tangga
});

test("shiftAlignment moves the camera by the same amount in M", () => {
  const a: Alignment = { yawDeg: 37, translation: [1, 2, 3] };
  const before = xrToG(applyAlignment(a, [4, 1, -2])), after = xrToG(applyAlignment(shiftAlignment(a, [0.5, -1, 0.25]), [4, 1, -2]));
  [0.5, -1, 0.25].forEach((d, i) => assert.ok(Math.abs(after[i] - before[i] - d) < 1e-9));
});
```

Bandingkan angka pecahan dengan toleransi 1e-9. Tambahkan dua tes lagi:

- `a placed anchor yields to the first real fix`: penjaga baru diisi `evaluate` dengan `inliers: 1`. Fix nyata 300 inlier yang berjarak 0,5 m dan 10 derajat diterima, dan `applied` bergeser paling sedikit 95% ke fix itu. Fix yang berjarak 4 m menjadi `candidate`.
- `replay treats a transfer as a new anchor`: entri log `mode: "pindah"` dengan `proposed` dan `pose` mengosongkan penjaga lalu mengisinya dengan cara yang sama. Entri `pindah` tanpa `proposed` sama dengan reset.

- [ ] **Step 2:** Jalankan tes web. Expected: gagal.
- [ ] **Step 3: Implementasi**, lalu jalankan lagi. Expected: semua lulus.
- [ ] **Step 4:** Commit `feat(nav): aturan sampai, batal, dan penempatan saat pindah lantai`.

---

### Task 3: Sesi AR dan halaman

**Files:**
- Modify: `web/lib/navar/session.ts`, `web/app/nav/page.tsx`, `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`, `web/lib/i18n/i18n.test.ts`

**Interfaces:**

```ts
// tambahan pada NavState
via: { name: string; kind: "stairs" | "elevator"; toFloorId: string } | null;     // penghubung berikutnya di rute
transfer: { name: string; kind: "stairs" | "elevator"; fromFloorId: string; toFloorId: string; up: boolean } | null;
// tambahan pada NavSession
stayOnFloor(): void;   // "Saya masih di ...": batal naik dan lokalisasi ulang di lantai asal
walk(): void;          // hanya pratinjau: kamera berjalan menyusuri rute
```

- [ ] **Step 1: `waitingForFloor` hanya bila tidak ada jalan.** Nilainya benar bila lantai aktif bukan lantai tujuan **dan** `floorsConnected` salah, atau `planItinerary` memberi `null` setelah posisi pertama diterima. Selain itu sesi melokalisasi di lantai aktif seperti biasa.
- [ ] **Step 2: Rute per bagian.**
  - `planItinerary` dipanggil saat posisi pertama diterima, saat lantai berganti, dan saat bagian jalan sekarang buntu. Di antaranya, tiap 1 m hanya bagian jalan sekarang yang dihitung ulang dengan `planRoute` ke ujung bagian yang sama.
  - Panah dan minimap hanya menampilkan bagian jalan di lantai aktif. Pin berada di titik henti dengan nama penghubung, atau di tujuan bila bagian ini yang terakhir.
  - `distanceM` adalah sisa bagian ini ditambah `lengthM` semua bagian berikutnya.
  - `arrived` hanya untuk tujuan akhir.
- [ ] **Step 3: Sampai di titik henti.** `reachedStop` mengisi `transfer`, menaikkan `run.epoch`, menyembunyikan panah dan pin, dan menghentikan pengambilan foto. `onFrame` tetap membaca pose supaya `leftStop` dan putusnya pelacakan terdeteksi. Pelacakan putus atau reset ruang referensi pada keadaan ini dicatat di log dan menandai `tracked: false` sampai perpindahan selesai. `leftStop` hanya diperiksa selama `tracked` benar.
- [ ] **Step 4: Tiba lewat tombol.** `setFloor(transfer.toFloorId)` memakai `placeOnFloor`. `eyeM` adalah median `run.heights`, atau `DEFAULT_EYE_M`.
  - `keep` dan `snap`: penyelarasan digeser, penjaga diisi dengan `evaluate({ proposed, inliers: 1, ... })`, `floorCheck` menjadi `settledFloorCheck()`, `run.heights` dipertahankan, dan rute di lantai baru langsung dihitung dan tampil pada frame yang sama. Foto berikutnya dikirim tanpa jeda.
  - `reset`, atau lantai yang bukan tujuan penghubung: sama seperti `setFloor` sekarang.
  - Log: `mode: "pindah"`, `status` berisi nama penghubung, `cara: "tombol"`, `penempatan`, `durasiS`, `proposed`, dan `pose`. Fix pertama yang diterima sesudahnya mencatat `geserSetelahPindahM` dan `putarSetelahPindahDeg`.
- [ ] **Step 5: Halaman.**

| Kunci `arNav.` | id | en |
| --- | --- | --- |
| `viaStairs` | Lewat {name}. | Via {name}. |
| `goUp` | Naik ke {floor} tanpa melihat HP, lalu tekan tombol di bawah. | Go up to {floor} without looking at your phone, then press the button below. |
| `goDown` | Turun ke {floor} tanpa melihat HP, lalu tekan tombol di bawah. | Go down to {floor} without looking at your phone, then press the button below. |
| `takeLift` | Naik {name} ke {floor}, lalu tekan tombol di bawah. | Take {name} to {floor}, then press the button below. |
| `stillOnFloor` | Saya masih di {floor} | I am still on {floor} |

Tombol utama memakai `arNav.imOnFloor` yang sudah ada. Selama `transfer` terisi, tombol lantai lain tetap ada di bawahnya. Tambahkan kelima kunci ke daftar di tes `arNav MapSet keys have matching parameters in both locales`.

- [ ] **Step 6: Pratinjau berjalan.** Dengan `?preview=1`, pratinjau boleh dimulai dari lantai yang bukan lantai tujuan bila ada jalannya, dan tombol "Jalankan" (`arNav.previewWalk`, en "Walk") menggerakkan kamera 1,5 m/s setinggi 1,5 m menyusuri rute, termasuk lewat garis penghubung. Di tangga kamera berhenti di titik henti seberang dan menunggu tombol lantai. Selain gerak kamera, semua langkah di atas memakai kode yang sama dengan sesi AR. Pratinjau tidak mengirim foto.
- [ ] **Step 7:** Tes web, `npx tsc --noEmit`, `npm run build`. Expected: semua lulus.
- [ ] **Step 8: Lihat di browser** dengan server tiruan di tiket. Simpan tangkapan layar untuk tiap keadaan:

| Mode | Yang harus terlihat |
| --- | --- |
| `v2-tangga`, dari Ruang Satu ke Ruang Tiga | Panah menuju Tangga Tengah, "Lewat Tangga Tengah.", jarak seluruh rute. Sampai: dua tombol, tanpa panah. Setelah tombol: panah ke Ruang Tiga tanpa menunggu |
| `v2-tangga`, arah sebaliknya | Teks "Turun ke", bukan "Naik ke" |
| `v2-tangga-panah` | Sama persis dengan `v2-tangga` pada tahap ini |
| `v2-dua` dan `v2` | Sama seperti sebelum pekerjaan ini |

- [ ] **Step 9:** Commit `feat(nav): antar pengunjung ke lantai lain dalam mode teks`.

---

### Task 4: Uji rute di editor

**Files:**
- Modify: `web/lib/mapset/routeTest.ts`, `web/lib/mapset/routeTest.test.ts`, `web/components/mapset/MapSetEditor.tsx`, `web/components/mapset/MapSetRoutePanel.tsx`, `web/components/mapset/MapSetViewport.tsx`, i18n

- [ ] **Step 1: Tes yang gagal:** `draft route crosses floors with the visitor planner`. Uji rute ke lantai lain memberi bagian yang sama dengan `planItinerary` dari `navcore`. Lantai yang belum selesai dihitung memberi `no_floor`. Tanpa jalan tetap `other_floor`.
- [ ] **Step 2: Implementasi.** Grid tiap lantai berasal dari `bake.all`, penghubung dari draf dengan tinggi yang sudah terisi. Panel menampilkan panjang per bagian, contohnya "Lantai 9, 24,1 m", "Tangga timur", "Lantai 10, 18,0 m". Viewport menggambar bagian di lantai aktif dan garis penghubungnya.
- [ ] **Step 3:** Tes web, `npx tsc --noEmit`, `npm run build`, dan lihat di browser dengan server coba editor: buat satu tangga, lalu uji rute dari Koridor A ke Perpustakaan. Satu tangkapan layar.
- [ ] **Step 4:** Commit `feat(mapset): uji rute lintas lantai di editor`.

---

### Task 5: Pemeriksaan akhir

- [ ] **Step 1:** Suite server penuh dengan `web/out` hasil build. Expected: sama dengan sebelum pekerjaan, karena server tidak diubah.
- [ ] **Step 2:** `uv run ruff check .`, `uv run ruff format --check .`, tes web, `npx tsc --noEmit`.
- [ ] **Step 3:** `git diff --stat origin/main..HEAD -- server spike tests deploy pyproject.toml uv.lock web/package.json web/package-lock.json` kosong.

**Tidak bisa dibuktikan di laptop:** pelacakan WebXR di tangga, dan apakah pengguna berada dalam 2 m dari titik henti saat menekan tombol. Uji lapangan menurut spec bagian 11 butir 5: 5 naik dan 5 turun, rute tampil paling lama 2 detik setelah tombol, 10 dari 10.
