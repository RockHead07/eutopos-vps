# Penghubung lantai 3 dari 3: panah di tangga (rencana implementasi)

**Status:** dieksekusi lewat PR #166 (2026-12-18), mati secara bawaan. Belum diuji di WebXR nyata dan belum lulus uji lapangan 5 naik dan 5 turun dengan pendamping.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bila admin menyalakannya, panah AR tetap tampil mengikuti tangga dan lantai berganti sendiri saat tiba.

**Architecture:** Fungsi murni `stepStairs` menempelkan posisi HP ke garis penghubung, mengoreksi tinggi di bordes, dan memberi tahu kapan tiba, kembali, atau hilang. Sesi AR memakainya hanya untuk tangga, hanya bila sakelar menyala, dan hanya setelah pengguna memilih "Lanjut dengan panah".

**Tech Stack:** TypeScript, PlayCanvas, WebXR, Next.js static export, `node --test`. Tanpa dependensi baru, tanpa perubahan server.

**Spec:** `docs/specs/2026-12-17-penghubung-lantai-design.md`, mode panah di bagian 8 dan seluruh bagian 9. Bila bertentangan, spec yang menang.

**Prasyarat:** rencana 1 dan 2 sudah masuk `main`, dan uji lapangan mode teks sudah dijalankan.

**Diubah 17 Desember 2026, sebelum dikerjakan:** aturan lama "pelacakan putus berarti panah hilang" hanya bertahan pada 1 dari 3 jejak turun nyata.
Sekarang panah berhenti sementara, dan lantai tidak lagi berganti sendiri setelah pelacakan pernah putus.

## Global Constraints

- Sakelar mati secara bawaan. Mode teks tetap yang dipakai untuk lift, untuk sakelar mati, dan setelah "Tanpa panah".
- Foto tidak dikirim sejak sampai di titik henti sampai tiba.
- Angka awal: jendela 1 m ke belakang dan 3 m ke depan; bordes dihitung 0,3 m dari kedua ujungnya, paling sedikit 0,5 detik; selisih tinggi paling banyak 1,0 m; keluar jalur lebih dari 2,5 m selama 2 detik; tiba 1 m sebelum ujung; kembali hanya dihitung setelah pernah maju lebih dari 2 m; panah diangkat 0,15 m di ruas miring.
- Saat tiba otomatis, tinggi disetel ke garis penghubung di titik kemajuan, bukan ke tinggi lantai.
- Pelacakan putus: panah hilang pada frame yang sama. Bila posisi kembali 1,0 m atau kurang dari posisi terakhir sebelum putus, panah tampil lagi. Lebih dari itu, atau ruang referensi di-reset: `lost`.
- Setelah pelacakan pernah putus, lantai **tidak pernah** berganti sendiri pada perjalanan itu. Pengguna menekan tombol, dan penempatannya `reset`.
- Angka di atas boleh disetel hanya bila `periksa_tangga.ts` menuntutnya, dan perubahannya dilaporkan. Kriteria di alat itu tidak diubah.
- Repo publik: tanpa jejak nyata atau bentuk tangga gedung di tes maupun dokumen. Komentar berbahasa Indonesia tanpa em dash. Commit lokal per task, tanpa atribusi AI.

## Review Focus

1. Dua ruas yang bersebelahan (tangga U): kemajuan tidak boleh melompat ke ruas di sebelahnya. Jejak nyata yang ada tidak membedakannya, jadi tes buatan yang menjaganya. Task 1.
2. Pengguna berbalik arah di tengah tangga, lalu kembali ke lantai asal: lantai asal pulih. Task 1 dan 3.
3. Pelacakan putus di tengah tangga: panah hilang saat itu juga. Bila HP pulih dengan posisi beku sementara pengguna tetap berjalan, lantai tidak boleh berganti sendiri. Task 1 dan 3.
4. Koreksi tinggi di bordes: panah bergeser halus, bukan meloncat. Task 3.
5. Admin mematikan sakelar saat pengunjung sedang di tangga: sesi yang berjalan selesai seperti biasa, pemuatan berikutnya memakai mode teks. Task 4.

## Peta berkas

| Berkas | Tanggung jawab |
| --- | --- |
| `web/lib/navcore/stairs.ts` (baru) | Kemajuan di tangga, koreksi bordes, tiba, kembali, hilang |
| `web/lib/navcore/route.ts`, `web/lib/navar/chevrons.ts` | Panah di garis 3D |
| `web/lib/navar/session.ts`, `web/app/nav/page.tsx` | Konfirmasi, keadaan di tangga, tiba otomatis |
| `web/components/mapset/MapSetInspector.tsx`, `web/lib/api.ts` | Sakelar dan konfirmasi keselamatan |

---

### Task 1: Kemajuan di tangga

**Files:**
- Create: `web/lib/navcore/stairs.ts`, `web/lib/navcore/stairs.test.ts`

**Interfaces (Produces):** nama dan tanda tangan ini dipakai `periksa_tangga.ts`. Jangan diganti.

```ts
export type StairPath = { points: Vec3[]; at: number[]; totalM: number };   // at[i] = jarak 3D dari awal sampai titik i
export type StairState = { s: number; farthestM: number; offsetZ: number; flat: { sinceMs: number; errors: number[] } | null; offSinceMs: number | null; broken: boolean };
export type StairStep = { state: StairState; event: null | "arrived" | "returned" | "confirm" | "lost"; reason?: "height" | "off_path" };
export function stairPath(points: readonly Vec3[]): StairPath;
export function pathHeightAt(path: StairPath, s: number): number;
export function startStairs(): StairState;
/** Pelacakan pulih. null bila posisi berpindah lebih dari 1 m. Selain itu `broken` menjadi benar, hitungan bordes dan keluar jalur diulang. */
export function resumeStairs(state: StairState, beforeM: Vec3, afterM: Vec3): StairState | null;
/** footM = posisi HP di M dikurangi tinggi HP, memakai penyelarasan saat naik dimulai, tanpa offsetZ. */
export function stepStairs(path: StairPath, state: StairState, footM: Vec3, nowMs: number): StairStep;
```

- [ ] **Step 1: Tes yang gagal.** Tangga buatan berbentuk U, kedua ruas berjarak 2 m: `[0,0,0] -> [0,4,2] -> [2,4,2] -> [2,0,4]`. Pembantu `walk(path, opts)` menyusuri garis dengan 10 langkah per detik dan 0,5 m/s, dengan pilihan tambahan galat tinggi yang naik merata.

| Tes | Yang diperiksa |
| --- | --- |
| `walking up arrives at the top` | Tepat satu `arrived`, ketika `s` pertama kali mencapai `totalM - 1` |
| `the neighbouring flight never captures progress` | Di `s = 1`, posisi HP tiba-tiba berada di ruas kedua (`s = 9`): `s` paling banyak menjadi 4 dalam satu langkah |
| `a landing corrects the height` | Dengan galat 0,3 m di bordes, `offsetZ` menjadi -0,3 dengan toleransi 0,02 setelah 0,5 detik di antara 0,3 m dari kedua ujung bordes, dan tetap 0 sebelum itu |
| `an offset above one metre is lost` | Galat 1,1 m di bordes: `lost`, `height` |
| `leaving the stairs is lost after two seconds` | 2,6 m dari garis selama 1,9 detik: belum. Setelah 2 detik: `lost`, `off_path`. Kembali ke garis di antaranya mengulang hitungan |
| `turning back restores the first floor` | Maju 3 m lalu mundur: satu `returned`. Berdiri di awal tanpa pernah maju 2 m: tidak ada peristiwa |
| `arrival settles on the line, not on the floor` | Saat `arrived`, `footM.z + offsetZ` sama dengan `pathHeightAt(path, s)`, dan bukan 4 |
| `stairs without a landing still arrive` | Garis lurus dua titik |
| `a short break resumes, a long jump does not` | Pindah 0,9 m: `s` tetap, `broken` benar, `flat` dan `offSinceMs` kosong. Pindah 1,1 m: `null` |
| `after a break the floor never changes by itself` | Setelah `resumeStairs`, naik sampai ujung memberi `confirm`, bukan `arrived`. Berbalik ke awal juga `confirm`, bukan `returned` |
| `a break on the landing restarts the half second` | Putus di tengah bordes: `offsetZ` tidak berubah sampai 0,5 detik baru terkumpul |
| `state is never mutated` | Objek `state` yang dibekukan tidak menimbulkan galat |

- [ ] **Step 2:** `node --test "lib/**/*.test.ts"` dari `web/`. Expected: gagal, modul belum ada.
- [ ] **Step 3: Implementasi.** Titik terdekat dicari dalam 3D, hanya di antara `s - 1` dan `s + 3`. Ruas dianggap bordes bila beda tingginya 0,01 m atau kurang. Koreksinya adalah median selisih sejak masuk bordes. Bila `broken` benar, syarat `arrived` dan `returned` yang terpenuhi memberi `confirm` dan `offsetZ` tidak disetel ke garis.
- [ ] **Step 4:** Jalankan lagi. Expected: semua lulus.
- [ ] **Step 5: Jejak nyata.** `node D:/riset-multilantai/alat/periksa_tangga.ts` dari akar worktree. Expected: enam baris `ok` dan baris terakhir `LULUS`. Dua baris tanpa putus harus `arrived` dengan tinggi meleset paling banyak 0,3 m. Empat baris yang pelacakannya putus dua kali harus `confirm`. Semuanya di ujung yang benar dan melewati ketiga ruas berurutan.
- [ ] **Step 6:** Commit `feat(nav): ikuti kemajuan di tangga`.

---

### Task 2: Panah di garis 3D

**Files:**
- Modify: `web/lib/navcore/route.ts`, `web/lib/navcore/route.test.ts`, `web/lib/navar/chevrons.ts`, `web/lib/navar/session.ts`

**Interfaces (Produces):**

```ts
// web/lib/navcore/route.ts
export type FlowChevron3 = { id: number; position: Vec3; direction: Vec3; alpha: number };
export function flowChevrons3(points: readonly Vec3[] | null, o: FlowOptions): FlowChevron3[];
// web/lib/navar/chevrons.ts: update(points: readonly Vec3[] | null, nowMs, dtS, cameraLocal)
```

- [ ] **Step 1: Tes yang gagal.** `flat 3d flow equals the 2d flow`: pada garis dengan z tetap, `id`, `alpha`, dan x, y sama dengan `flowChevrons`. `chevrons climb with the stairs`: jarak antar panah diukur sepanjang garis 3D, `direction` bersatuan 1 dan naik di ruas miring. Tes `flowChevrons` dan `placeChevrons` yang lama tidak diubah.
- [ ] **Step 2: Implementasi.** Panah miring mengikuti `direction`. Angkatnya 0,03 m di ruas datar dan 0,15 m di ruas miring. Penghalusan yang ada berlaku juga untuk kemiringan.
- [ ] **Step 3:** Tes web, `tsc`, build, lalu `v2` di browser. Expected: panah di lantai datar tampak sama seperti sebelumnya. Bandingkan dua tangkapan layar.
- [ ] **Step 4:** Commit `feat(nav): panah mengikuti garis 3D`.

---

### Task 3: Mode panah di sesi dan halaman

**Files:**
- Modify: `web/lib/navar/session.ts`, `web/app/nav/page.tsx`, i18n beserta tesnya

**Interfaces:** `NavState.transfer` mendapat `stage: "ask" | "text" | "arrows" | "lost"`. `NavSession` mendapat `rideWithArrows(): void` dan `rideWithoutArrows(): void`. Pada lift, atau bila `model.stairGuidance` bukan `arrows`, `stage` langsung `text` dan semuanya sama dengan rencana 2.

- [ ] **Step 1: Menuju tangga.** Dalam mode panah, garis panah adalah bagian jalan sekarang disambung garis tangganya, jadi ujungnya tampak naik atau turun sebelum pengguna sampai.
- [ ] **Step 2: Konfirmasi.** Sampai di titik henti: `stage` `ask`, panah tersembunyi, foto berhenti. `rideWithArrows` memulai `startStairs` dengan penyelarasan saat itu. `rideWithoutArrows` pindah ke `text` untuk penghubung ini saja.
- [ ] **Step 3: Di tangga.** Tiap frame memanggil `stepStairs`. Garis panah adalah sisa tangga disambung awal bagian jalan berikutnya. Perubahan `offsetZ` dihaluskan dengan `BLEND_MS` yang sudah ada. Mesh penghalang lantai dimatikan, oklusi kedalaman kamera tetap. `leftStop` tidak diperiksa.
  - Pose hilang atau `emulated`: panah disembunyikan pada frame yang sama dan `stepStairs` tidak dipanggil. `stage` tetap `arrows`, tanpa teks tambahan, tombol lantai tetap ada. Posisi kaki terakhir disimpan.
  - Pose kembali: `resumeStairs` dengan posisi kaki terakhir dan yang baru. `null` berarti `lost`.
  - `watchCrossing` dari rencana 2 tetap mencatat tiap putus dan pulih. Jangan membuat pencatat kedua.
- [ ] **Step 4: Selesai.**
  - `arrived` dan `returned`: penyelarasan digeser tegak sebesar `offsetZ`, lalu memakai jalur yang sama dengan `keep` di rencana 2 tanpa menyetel tinggi ke lantai. Lantai aktif menjadi tujuan atau asal penghubung.
  - `confirm`: panah hilang, `stage` `text`, kedua tombol lantai tampil, dan tombolnya berakhir dengan `reset`.
  - `lost`, atau reset ruang referensi: `stage` `lost`, panah hilang pada frame yang sama, dan tombol lantai selalu berakhir dengan `reset`.
  - Tombol lantai dan "Saya masih di ..." tetap ada selama di tangga.
  - Log `pindah` mendapat `cara: "otomatis" | "tombol"`, `mode: "pindah"`, `panduan: "panah" | "teks"`, dan `koreksiBordesM`. `putus` sudah ada sejak rencana 2.
- [ ] **Step 5: Teks.**

| Kunci `arNav.` | id | en |
| --- | --- | --- |
| `stairsAsk` | Berhenti sebentar. Pegang pegangan dan lihat anak tangga, bukan HP. | Stop for a moment. Hold the handrail and watch the steps, not your phone. |
| `withArrows` | Lanjut dengan panah | Continue with arrows |
| `withoutArrows` | Tanpa panah | Without arrows |
| `stairsLost` | Posisi hilang. Lanjutkan sampai {floor}, lalu tekan tombol. | Position lost. Continue to {floor}, then press the button. |

Selama `stage` `arrows`, HUD tidak menampilkan teks selain tombol lantai.

- [ ] **Step 6:** Tes web, `tsc`, build. Lihat di browser, mode `v2-tangga-panah`, dengan "Jalankan" yang kini juga menyusuri tangga setelah "Lanjut dengan panah". Di pratinjau kamera harus diam selama `ask`, sebab kamera pratinjau rencana 2 langsung berjalan terus ke tangga. Satu tangkapan layar untuk tiap keadaan: menuju tangga, konfirmasi, di ruas pertama, di bordes, dan setelah lantai berganti sendiri. Ulangi ke arah turun. `v2-tangga` harus tetap sama seperti rencana 2.
- [ ] **Step 7:** Commit `feat(nav): mode panah di tangga`.

---

### Task 4: Sakelar untuk admin

**Files:**
- Modify: `web/lib/api.ts`, `web/components/mapset/MapSetInspector.tsx`, `web/components/mapset/MapSetEditor.tsx`, i18n

- [ ] **Step 1:** Sakelar "Panah AR di tangga" di panel MapSet, dengan nilai dari `stair_guidance` di `GET /content`. Menyalakannya membuka dialog konfirmasi, mematikannya langsung. Keduanya memakai `PUT .../stair-guidance` dan tidak mengubah draf.

| Kunci `editor3d.mapset.` | id | en |
| --- | --- | --- |
| `stairArrows` | Panah AR di tangga | AR arrows on stairs |
| `stairArrowsHint` | Berlaku saat pengunjung memuat ulang halaman. Tidak ikut draf dan Terbitkan. | Applies when visitors reload the page. Not part of the draft or publishing. |
| `stairArrowsTitle` | Nyalakan panah di tangga? | Turn on arrows on stairs? |
| `stairArrowsBody` | Pengunjung bisa tergoda melihat HP sambil menaiki atau menuruni tangga, dan risikonya jatuh. Nyalakan hanya untuk uji dengan pendamping, atau setelah disetujui penanggung jawab gedung. | Visitors may look at their phone while using the stairs and could fall. Turn this on only for accompanied tests, or after the building owner has agreed. |
| `stairArrowsOn` | Nyalakan | Turn on |

- [ ] **Step 2:** Tes web, `tsc`, build. Lihat di browser dengan server coba editor: sakelar, dialog, dan nilainya bertahan setelah halaman dimuat ulang. Dua tangkapan layar.
- [ ] **Step 3:** Commit `feat(mapset): sakelar panah di tangga`.

---

### Task 5: Pemeriksaan akhir

- [ ] **Step 1:** `periksa_tangga.ts` sekali lagi. Expected: `LULUS`.
- [ ] **Step 2:** Suite server penuh dengan `web/out` hasil build, `ruff check`, `ruff format --check`, tes web, dan `tsc`.
- [ ] **Step 3:** `git diff --stat <SHA dasar>..HEAD -- server spike tests deploy pyproject.toml uv.lock web/package.json web/package-lock.json` kosong.

**Tidak bisa dibuktikan di laptop:** pelacakan WebXR di tangga, naik tangga sungguhan (jejak "naik" hanya jejak turun yang dibalik), dan keterbacaan panah. Uji lapangan menurut spec bagian 11 butir 6: 5 naik dan 5 turun dengan pendamping, lantai tiba benar 10 dari 10 (otomatis, atau lewat tombol bila pelacakan pernah putus), dan pergeseran pada fix pertama setelah tiba 1 m atau kurang pada paling sedikit 8 dari 10. Sampai itu lulus, sakelar tetap mati.
