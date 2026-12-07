# MapSet Rencana 2: Editor MapSet di Dashboard

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin bisa membuat MapSet, menyusun lantai dalam satu kerangka dengan gizmo 4-DoF, meninjau dan menerapkan hasil registrasi, mengganti versi, dan membuat penghubung tangga, semuanya dari dashboard.

**Architecture:** Halaman daftar `/mapsets/` dan editor `/mapset/?id=` memakai ulang kerangka editor 3D (`EditorWorkspace`, komponen `editor3d/ui`, `EditorCameraControls`, pola gizmo dan picker PlayCanvas). Viewport MapSet dibuat terpisah dari `Viewport.tsx` area karena isinya berbeda: beberapa mesh, masing-masing dengan transform pose. Semua logika yang bisa diuji (pose, status, pilihan versi, masalah penghubung) ada di `web/lib/mapset/*.ts` dan diuji dengan `node --test`. Server hanya mendapat dua tambahan kecil.

**Tech Stack:** Next.js 16.3.8 (ekspor statis), React 19.3, PlayCanvas 2.23.3, TypeScript 5.9.3, `node --test` (type stripping Node 24), FastAPI/SQLModel, pytest.

**Spec:** `docs/specs/2026-12-07-mapset-multi-lantai-design.md` (bagian 5, 6, 8, 9, 18). API server sudah ada di `main` (PR #139 dan #140).

## Global Constraints

- Tanpa dependensi baru, baik npm maupun Python.
- Pose: `p_M = Rz(yaw) p_G + t`. Yaw dibungkus ke `(-180, 180]`, sama dengan `server/mapset_math.py` (`-180` menjadi `180`).
- Sumbu: G ke PlayCanvas `(x, y, z) -> (x, z, -y)` (`web/lib/splatAxes.ts`). Yaw pada sumbu Z di G sama dengan sudut Euler Y di PlayCanvas, konvensi yang sudah dipakai `applyTransform` di `Viewport.tsx`.
- Gizmo hanya translasi X/Y/Z dan rotasi pada sumbu atas. Gizmo tidak muncul untuk induk (spec bagian 9).
- Penulisan hanya untuk admin (`me.is_admin`, pola `canEdit` di `app/area/page.tsx`). Selain admin, editor hanya baca.
- Halaman memakai `?id=` dan `Suspense` seperti `app/area/page.tsx` (ekspor statis). Lebar minimum lewat `EditorWidthGate`.
- Semua teks UI lewat i18n di `web/lib/i18n/en.ts` dan `id.ts`. Kunci editor berawalan `editor3d.mapset.` supaya tercakup tes paritas `i18n.test.ts`. Kunci halaman daftar berawalan `mapsets.`.
- Setiap penulisan mengirim `revision` entri. Jawaban 409 `stale revision` berarti muat ulang detail dan tampilkan pesan. Draf yang hilang harus terlihat, tidak boleh hilang diam-diam.
- Teks: komentar bahasa Indonesia, identifier bahasa Inggris, tanpa em dash, berkas CRLF.
- Uji rute lintas lantai di editor bukan bagian rencana ini (Rencana 3).

## Keputusan perencana (untuk ditinjau Bagus)

- **Isi area di viewport MapSet:** hanya mesh dan penanda ruangan (hanya baca). Objek nav dan lapisan walkable tidak digambar. Walkable dipakai di panel Masalah untuk memeriksa ujung penghubung. Alasannya, yang dinilai di editor ini adalah sambungan antarlantai, dan mesh sudah cukup untuk itu. Spec bagian 9 menyebut objek dan area jalan juga, jadi ini penyimpangan kecil yang disengaja.
- **Status di Inspector:** `terkunci` (induk segar), `tersimpan`, `belum disimpan`, dan `basi` dengan alasan dari `freshness`.
- **"Registrasi ulang yang terdampak"** mencakup anggota bukan induk berstatus `reference_changed`, `alignment_changed`, atau `version_changed`. Induk yang basi dipulihkan dengan tombol "Terima versi terbit" (`origin-version` dengan versi terbitnya sendiri).

## Review Focus

1. **Dua admin menyunting entri yang sama.** Yang kedua menerima 409 `stale revision`. Detail dimuat ulang dan pesan menjelaskan bahwa draf dibuang. Tes: `isStaleRevision` di Task 3.
2. **Anggota yang mesh-nya belum ada** (job mesh belum selesai). Anggota tetap tampil di Hierarchy dengan keterangan "mesh belum tersedia", dan pose tetap bisa diisi lewat angka. Tes: `memberMeshState` di Task 3.
3. **Registrasi gagal dengan kode yang belum dikenal UI.** Tampilkan pesan umum dan kode mentahnya, jangan kosong. Tes: `registrationMessage` di Task 3.
4. **Ganti versi induk yang sedang dilayani** (`reload: "started"`). Status jangan ditampilkan `tersimpan` sebelum muat ulang selesai, dan `reload_error` layanan ditampilkan bila ada. Tes: `originReloadState` di Task 3.
5. **Yaw melewati 180 derajat saat gizmo diputar.** Nilai di Inspector dan yang dikirim ke server tetap di `(-180, 180]`. Tes: `poseFromPlayCanvas` pada 190 derajat di Task 2.

---

### Task 1: Server: `applied_at` di riwayat pose dan keanggotaan area

**Files:**
- Modify: `server/mapset_api.py` (`_pose_out`, rute baru)
- Test: `tests/test_mapset_api.py` (tambah di akhir berkas)

**Interfaces:**
- Produces: setiap pose dalam respons membawa `applied_at` (ISO UTC atau `null`). `GET /api/areas/{area_id}/map-set` mengembalikan `{"id", "slug", "name", "entry_id", "is_origin"}` atau `null`. Area yang tidak ada dijawab 404. Hak baca sama dengan `GET /api/map-sets/{id}`.

- [ ] **Step 1: Tulis tes yang gagal**

```python
def test_pose_history_includes_applied_at(client):
    # induk + satu anggota dengan pose manual, lalu GET .../poses
    # pose applied: applied_at berupa string ISO; usulan registrasi yang belum diterapkan: applied_at None

def test_area_map_set_reports_membership(client):
    # GET /api/areas/origin/map-set -> {"id": gid, "slug": "...", "name": "...", "entry_id": eid, "is_origin": True}
    # area bukan anggota -> None; area tidak ada -> 404
```

- [ ] **Step 2: Jalankan, pastikan gagal.** Run: `uv run pytest tests/test_mapset_api.py -k "applied_at or area_map_set" -q`. Expected: FAIL (`KeyError 'applied_at'` dan 404 rute tidak ada).
- [ ] **Step 3: Implementasi.** Tambah `applied_at` ke `_pose_out` dengan `iso_utc` bila tidak null. Rute baru memakai `mapset.member_entry` dan `MapSet`.
- [ ] **Step 4: Jalankan tes yang sama dan seluruh `tests/test_mapset_*.py`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(mapset): applied_at di riwayat pose dan keanggotaan area`.

### Task 2: `web/lib/mapset/pose.ts`

**Files:**
- Create: `web/lib/mapset/pose.ts`
- Test: `web/lib/mapset/pose.test.ts`

**Interfaces:**
- Produces:
  - `type Vec3 = [number, number, number]`
  - `type Pose4 = { tx: number; ty: number; tz: number; yaw_deg: number }` (nama bidang sama dengan JSON server)
  - `IDENTITY: Pose4`
  - `wrapYaw(deg: number): number`
  - `applyPose(pose: Pose4, p: Vec3): Vec3`
  - `inversePose(pose: Pose4): Pose4`
  - `composePose(a: Pose4, b: Pose4): Pose4` (a setelah b, sama dengan `Pose4.compose` di server)
  - `poseToPlayCanvas(pose: Pose4): { position: Vec3; eulerY: number }`
  - `poseFromPlayCanvas(position: Vec3, quat: [number, number, number, number]): Pose4` (quat urutan x, y, z, w, hanya komponen yaw yang dipakai)
  - `roundPose(pose: Pose4): Pose4` (meter 4 desimal, derajat 4 desimal, lalu `wrapYaw`)
  - `samePose(a: Pose4, b: Pose4, eps?: number): boolean` (bawaan `1e-6`)

- [ ] **Step 1: Tulis tes yang gagal**

```ts
test("wrapYaw follows the server convention", () => {
  assert.equal(wrapYaw(-180), 180); assert.equal(wrapYaw(540), 180);
  assert.equal(wrapYaw(-190), 170); assert.equal(wrapYaw(30), 30);
});
test("applyPose rotates about z then translates", () => {
  assertVec(applyPose({ tx: 2, ty: 0, tz: 3, yaw_deg: 90 }, [1, 0, 0]), [2, 1, 3]);
});
test("inverse and compose round trip", () => {
  const p = { tx: 3.2, ty: -1.5, tz: 4.1, yaw_deg: 37 };
  assert.ok(samePose(composePose(p, inversePose(p)), IDENTITY, 1e-9));
  assertVec(applyPose(composePose(p, { tx: 1, ty: 2, tz: 0, yaw_deg: 10 }), [1, 1, 1]),
            applyPose(p, applyPose({ tx: 1, ty: 2, tz: 0, yaw_deg: 10 }, [1, 1, 1])));
});
test("PlayCanvas mapping uses (x, z, -y) and euler Y = yaw", () => {
  assert.deepEqual(poseToPlayCanvas({ tx: 1, ty: 2, tz: 3, yaw_deg: 30 }), { position: [1, 3, -2], eulerY: 30 });
  const q = quatFromEulerY(30);  // helper tes: [0, sin(15deg), 0, cos(15deg)]
  assert.ok(samePose(poseFromPlayCanvas([1, 3, -2], q), { tx: 1, ty: 2, tz: 3, yaw_deg: 30 }, 1e-9));
});
test("poseFromPlayCanvas wraps a 190 degree drag", () => {
  assert.ok(Math.abs(poseFromPlayCanvas([0, 0, 0], quatFromEulerY(190)).yaw_deg - -170) < 1e-9);
});
```

- [ ] **Step 2: Jalankan, pastikan gagal.** Run (dari `web/`): `node --test lib/mapset/pose.test.ts`. Expected: FAIL (modul tidak ada).
- [ ] **Step 3: Implementasi** di `web/lib/mapset/pose.ts`. Yaw dari quaternion memakai rumus yang sama dengan `transformPatch` di `Viewport.tsx`.
- [ ] **Step 4: Jalankan lagi.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): pose 4-DoF MapSet dan pemetaan ke PlayCanvas`.

### Task 3: `web/lib/mapset/status.ts` dan `web/lib/mapset/links.ts`

**Files:**
- Create: `web/lib/mapset/status.ts`, `web/lib/mapset/links.ts`
- Modify: `web/lib/api.ts` (tipe dan `mapsetApi`, tanpa mengubah yang lama)
- Test: `web/lib/mapset/status.test.ts`, `web/lib/mapset/links.test.ts`

**Interfaces:**
- Consumes: `Pose4`, `Vec3`, `applyPose`, `inversePose` dari Task 2. `Version`, `WalkableData`, `ServiceStatus`, `ApiError` dari `web/lib/api.ts`. `decodeBits`, `cellOn` dari `web/lib/walkable.ts`.
- Produces di `web/lib/api.ts`:
  - `type Freshness = "ok" | "no_published_version" | "no_alignment" | "version_changed" | "alignment_changed" | "no_pose" | "reference_changed"`
  - `type MapSetPose = Pose4 & { id: number; source: "origin" | "registration" | "manual" | "revert"; status: "proposed" | "applied" | "superseded"; map_version_id: number; stats: Record<string, unknown>; created_by: string; created_at: string; applied_at: string | null }`
  - `type RegistrationFrame = { name: string; position_m: Vec3; residual_m: number | null; inlier: boolean }`
  - `type Registration = { id: number; entry_id: number; map_version_id: number; status: "queued" | "running" | "done" | "failed"; progress: number; error: string | null; summary: { target_area_id?: string | null; pairs?: number; inliers?: number; median_residual_m?: number | null; spread_m?: number; tilt_deg_median?: number | null; reasons?: string[]; warnings?: string[]; per_target?: unknown[]; frames?: RegistrationFrame[]; skipped?: { area_id: string; freshness: Freshness }[] }; created_at: string; started_at: string | null; finished_at: string | null }`
  - `type MapSetEntry = { id: number; area_id: string; label: string; is_origin: boolean; revision: number; published_version: { id: number; version: number } | null; freshness: Freshness; applied: MapSetPose | null; proposed: MapSetPose | null; registration: Pick<Registration, "id" | "status" | "progress" | "error"> | null }`
  - `type MapSetDetail = { id: number; slug: string; name: string; building_id: number; origin_area_id: string; entries: MapSetEntry[] }`
  - `type MapSetSummary = { id: number; slug: string; name: string; origin_area_id: string; entry_count: number }`
  - `type AreaMapSet = { id: number; slug: string; name: string; entry_id: number; is_origin: boolean }`
  - `type LinkEndpoint = { area_id: string; x: number; y: number; z: number }`
  - `type NavLinkData = { id: number; name: string; kind: "stairs" | "elevator"; a: LinkEndpoint; b: LinkEndpoint; bidirectional: boolean; cost_factor: number }`
  - `mapsetApi`: `list(buildingId)`, `create(buildingId, {slug, name, origin_area_id, origin_label})`, `get(id)`, `remove(id)`, `addEntry(id, {area_id, label})`, `renameEntry(entryId, label)`, `removeEntry(entryId)`, `savePose(entryId, pose: Pose4, revision)`, `poses(entryId)`, `applyPose(poseId, revision)`, `revertPose(poseId, revision)`, `register(entryId, mapVersionId?)`, `registration(entryId)`, `switchOrigin(entryId, mapVersionId, revision)` yang mengembalikan `{entry: MapSetEntry; reload: "not_needed" | "started"; warning: string}`, `links(id)`, `addLink(id, body)`, `editLink(linkId, patch)`, `removeLink(linkId)`, `areaMapSet(areaId)`. Rute persis seperti `server/mapset_api.py`.
- Produces di `status.ts`:
  - `type EntryStatus = { kind: "locked" | "saved" | "unsaved" | "stale"; reason: TranslationKey | null }`
  - `entryStatus(entry: Pick<MapSetEntry, "is_origin" | "freshness">, dirty: boolean): EntryStatus`
  - `registrationMessage(error: string | null): TranslationKey | null`
  - `residualClass(frame: RegistrationFrame): "good" | "fair" | "outlier"` (inlier dengan residu paling besar 0,1 m `good`, inlier lain `fair`, selain itu `outlier`)
  - `versionChoices(versions: Version[], areaId: string): Version[]` (area sama, status `candidate`, `ready`, atau `retired`, urut versi menurun)
  - `versionSwitch(publishedId: number | null, targetId: number, versions: Version[]): { from: number | null; to: number } | null` (nomor versi, `null` bila sama)
  - `readyAfterRemoval(versions: Version[], areaId: string): number[]` (nomor versi berstatus `ready`)
  - `affectedEntries(entries: MapSetEntry[]): number[]` (id anggota bukan induk berstatus `reference_changed`, `alignment_changed`, atau `version_changed`)
  - `originNeedsAcknowledge(entry: MapSetEntry): boolean` (induk dengan `version_changed` atau `alignment_changed`)
  - `isStaleRevision(error: unknown): boolean` (`ApiError` 409 dengan pesan `stale revision`)
  - `memberMeshState(settings: { mesh: { available: boolean } } | null): "ready" | "missing"`
  - `originReloadState(service: Pick<ServiceStatus, "reloading" | "reload_error">): "loading" | "failed" | "done"`
  - `MEMBER_COLORS: readonly string[]` (6 warna) dan `memberColor(index: number): string`
- Produces di `links.ts`:
  - `LINK_SNAP_M = 0.5`
  - `onWalkable(grid: Pick<WalkableData, "cell_m" | "origin" | "width" | "height">, bits: Uint8Array, x: number, y: number, tolerance?: number): boolean` (jarak titik ke kotak sel walkable terdekat paling besar `tolerance`, kotak sel `origin + (kolom, baris) * cell_m`, baris 0 = y terendah)
  - `linkProblems(links: NavLinkData[], grids: ReadonlyMap<string, { grid: WalkableData; bits: Uint8Array } | null>): { link_id: number; end: "a" | "b"; reason: "off_walkable" | "no_walkable" }[]`
  - `endpointToM(end: LinkEndpoint, pose: Pose4): Vec3`
  - `endpointFromM(pointM: Vec3, areaId: string, pose: Pose4): LinkEndpoint`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
test("entryStatus", () => {
  assert.deepEqual(entryStatus({ is_origin: true, freshness: "ok" }, false), { kind: "locked", reason: null });
  assert.deepEqual(entryStatus({ is_origin: false, freshness: "ok" }, false), { kind: "saved", reason: null });
  assert.deepEqual(entryStatus({ is_origin: false, freshness: "ok" }, true), { kind: "unsaved", reason: null });
  assert.deepEqual(entryStatus({ is_origin: false, freshness: "reference_changed" }, false),
    { kind: "stale", reason: "editor3d.mapset.freshness.reference_changed" });
  assert.equal(entryStatus({ is_origin: true, freshness: "alignment_changed" }, false).kind, "stale");
});
test("registrationMessage covers known codes and falls back", () => {
  for (const code of ["no_overlap", "no_ready_target", "too_few_inliers", "spread_too_small",
    "residual_too_large", "map_unavailable", "no_alignment", "interrupted"])
    assert.equal(registrationMessage(code), `editor3d.mapset.registration.${code}`);
  assert.equal(registrationMessage("something_new"), "editor3d.mapset.registration.unknown");
  assert.equal(registrationMessage(null), null);
});
test("residualClass", () => {
  assert.equal(residualClass({ name: "a", position_m: [0, 0, 0], residual_m: 0.05, inlier: true }), "good");
  assert.equal(residualClass({ name: "a", position_m: [0, 0, 0], residual_m: 0.25, inlier: true }), "fair");
  assert.equal(residualClass({ name: "a", position_m: [0, 0, 0], residual_m: 0.05, inlier: false }), "outlier");
});
test("versionSwitch and readyAfterRemoval", () => {
  // versi area "lt10": id 5 v2 published, id 7 v3 ready, id 8 v4 candidate, id 9 milik area lain
  assert.deepEqual(versionSwitch(5, 8, versions), { from: 2, to: 4 });
  assert.equal(versionSwitch(5, 5, versions), null);
  assert.deepEqual(readyAfterRemoval(versions, "lt10"), [3]);
  assert.deepEqual(versionChoices(versions, "lt10").map((v) => v.id), [8, 7]);
});
test("affectedEntries and originNeedsAcknowledge", () => { /* induk version_changed tidak masuk affected, tetapi originNeedsAcknowledge true */ });
test("isStaleRevision", () => {
  assert.ok(isStaleRevision(new ApiError("stale revision", 409)));
  assert.ok(!isStaleRevision(new ApiError("origin is locked", 409)));
});
test("memberMeshState and originReloadState", () => {
  assert.equal(memberMeshState(null), "missing");
  assert.equal(memberMeshState({ mesh: { available: false } }), "missing");
  assert.equal(originReloadState({ reloading: true, reload_error: null }), "loading");
  assert.equal(originReloadState({ reloading: false, reload_error: "x" }), "failed");
  assert.equal(originReloadState({ reloading: false, reload_error: null }), "done");
});
// links.test.ts, grid 3x1, cell_m 1, origin [0, 0], hanya sel kolom 2 walkable
test("onWalkable measures distance to the nearest walkable cell", () => {
  assert.ok(onWalkable(grid, bits, 2.5, 0.5)); assert.ok(onWalkable(grid, bits, 1.6, 0.5));
  assert.ok(!onWalkable(grid, bits, 1.4, 0.5)); assert.ok(!onWalkable(grid, bits, 5, 0.5));
});
test("linkProblems flags off-walkable ends and areas without walkable", () => { /* satu ujung (1.4, 0.5) off_walkable, area tanpa grid no_walkable */ });
test("endpoint conversion round trip", () => {
  const pose = { tx: 2, ty: 0, tz: 3, yaw_deg: 90 };
  assertVec(endpointToM({ area_id: "b", x: 1, y: 0, z: 0 }, pose), [2, 1, 3]);
  assert.deepEqual(roundEnd(endpointFromM([2, 1, 3], "b", pose)), { area_id: "b", x: 1, y: 0, z: 0 });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal.** Run (dari `web/`): `node --test lib/mapset/status.test.ts lib/mapset/links.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementasi** tipe dan `mapsetApi` di `web/lib/api.ts`, lalu `status.ts` dan `links.ts`. Tambahkan kunci i18n yang dirujuk (`editor3d.mapset.freshness.*`, `editor3d.mapset.registration.*`) ke `en.ts` dan `id.ts`.
- [ ] **Step 4: Jalankan** `node --test lib/mapset/*.test.ts lib/i18n/i18n.test.ts` dan `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): klien API dan logika status MapSet`.

### Task 4: Halaman daftar `/mapsets/`

**Files:**
- Create: `web/app/mapsets/page.tsx`
- Modify: `web/lib/links.ts` (entri `LINKS` baru, `labelKey: "nav.mapSets"`, ikon yang sudah ada di `web/lib/Icon.tsx`), `web/lib/i18n/en.ts`, `web/lib/i18n/id.ts`

**Interfaces:**
- Consumes: `api.buildings()`, `api.versions()`, `api.me()`, `mapsetApi.list`, `mapsetApi.create`, `mapsetApi.remove`, `readyAfterRemoval`.

Isi halaman: pilih gedung (bawaan gedung pertama), tabel MapSet (nama, slug, induk, jumlah anggota, tautan ke `/mapset/?id=`), formulir buat MapSet untuk admin (nama, slug dengan pola server `^[a-z0-9][a-z0-9-]{0,39}$`, induk dari area gedung yang punya versi terbit, label induk), dan tombol hapus dengan konfirmasi. Konfirmasi hapus menyebut versi `ready` tiap anggota yang akan terbit otomatis setelah MapSet dihapus (spec bagian 18 nomor 8). Galat server ditampilkan apa adanya, seperti `app/maps/page.tsx`.

- [ ] **Step 1: Implementasi** halaman dan entri navigasi.
- [ ] **Step 2: Verifikasi.** Run (dari `web/`): `npx tsc --noEmit && npm run build`. Expected: lulus, rute `/mapsets` ada di keluaran build.
- [ ] **Step 3: Commit** `feat(web): halaman daftar MapSet`.

### Task 5: Editor MapSet: kerangka, viewport, Hierarchy

**Files:**
- Create: `web/app/mapset/page.tsx`, `web/components/mapset/MapSetEditor.tsx`, `web/components/mapset/MapSetViewport.tsx`, `web/components/mapset/MapSetHierarchy.tsx`
- Modify: `web/lib/i18n/en.ts`, `web/lib/i18n/id.ts`

**Interfaces:**
- Consumes: `EditorWorkspace`, `EditorWidthGate`, `EditorFrame`, `EditorCameraControls`, `editor3d/ui/*`, `navApi.settings`, `navApi.meshUrl`, `readWithProgress`, `areaApi.graph`, `areaApi.walkable`, `mapsetApi.get`, `mapsetApi.links`, `poseToPlayCanvas`, `memberColor`, `memberMeshState`, `entryStatus`.
- Produces:
  - `type MapSetSelection = { kind: "set" } | { kind: "entry"; entryId: number } | { kind: "link"; linkId: number; end: "a" | "b" | null }`
  - `type MemberView = { entryId: number; areaId: string; mesh: ArrayBuffer | null; pose: Pose4; color: string; visible: boolean; locked: boolean; rooms: { name: string; x: number; y: number }[] }`
  - `MapSetViewport` props: `members: MemberView[]`, `links: NavLinkData[]`, `frames: RegistrationFrame[] | null`, `selected: MapSetSelection | null`, `tint: boolean`, `tool: "select" | "move" | "rotate" | "link"`, `canEdit: boolean`, `onSelect(sel: MapSetSelection | null): void`, `onPoseChange(entryId: number, pose: Pose4, done: boolean): void`, `onLinkEndMove(linkId: number, end: "a" | "b", pointM: Vec3): void`, `onPick(entryId: number, pointM: Vec3): void`

Perilaku:
- `MapSetEditor` memuat detail, penghubung, dan untuk tiap anggota: `navApi.settings`, mesh (dengan progres, dibatalkan saat unmount, di-cache per sha), `areaApi.graph` (ruangan), dan `areaApi.walkable` (untuk Task 8). Anggota tanpa mesh tetap tampil.
- `MapSetViewport`: satu entitas akar per anggota dengan transform dari `poseToPlayCanvas`, mesh GLB sebagai anak. Penanda ruangan per anggota (hanya baca). Toggle tampil per anggota, "isolasi" (hanya anggota terpilih), dan toggle "warna per anggota" (`tint`). Kamera dan picker memakai pola `Viewport.tsx`. Semua entitas, blob URL, gizmo, dan picker dihancurkan saat unmount.
- `MapSetHierarchy`: akar MapSet, satu baris per anggota (label, area, `v` versi terbit, ikon gembok untuk induk, tanda basi bila `entryStatus` `stale`, mata, isolasi). Di bawah tiap anggota ada daftar penghubung yang salah satu ujungnya di area itu.

- [ ] **Step 1: Implementasi** halaman, editor, viewport, dan Hierarchy (tanpa gizmo dan penyuntingan).
- [ ] **Step 2: Verifikasi.** Run: `npx tsc --noEmit && npm run build && node --test lib/i18n/i18n.test.ts`. Expected: lulus.
- [ ] **Step 3: Commit** `feat(web): editor MapSet, viewport banyak lantai dan Hierarchy`.

### Task 6: Gizmo dan Inspector anggota

**Files:**
- Create: `web/components/mapset/MapSetInspector.tsx`
- Modify: `web/components/mapset/MapSetEditor.tsx`, `web/components/mapset/MapSetViewport.tsx`, i18n

**Interfaces:**
- Consumes: `mapsetApi.savePose`, `renameEntry`, `removeEntry`, `poses`, `revertPose`, `addEntry`, `roundPose`, `samePose`, `poseFromPlayCanvas`, `entryStatus`, `isStaleRevision`, `readyAfterRemoval`, `api.versions`.

Perilaku:
- Gizmo translasi dan rotasi pada anggota terpilih bukan induk, pola `TranslateGizmo`/`RotateGizmo` di `Viewport.tsx` (rotasi hanya sumbu atas). Seret mengubah draf pose (status `belum disimpan`). Pose dikirim hanya lewat Simpan.
- Inspector anggota: label (bisa diganti), area, versi terbit, status beserta alasannya, isian `x`, `y`, `z`, `yaw` (`AxisField`), tombol Simpan (aktif hanya bila ada draf), Reset (kembali ke pose `applied`), Keluarkan dari MapSet (bukan induk, konfirmasi menyebut versi `ready` yang akan terbit otomatis), dan riwayat pose. Tombol Kembalikan hanya untuk pose `superseded` yang punya `applied_at` dan `map_version_id` sama dengan versi terbit. Induk: isian hanya baca dengan gembok.
- Inspector akar MapSet: nama, slug, tombol Tambah anggota (area gedung yang sama, belum jadi anggota, punya versi terbit). Menambah anggota otomatis mengantre registrasi di server.
- Setiap penulisan memakai `revision` entri. `isStaleRevision` berarti muat ulang detail dan tampilkan `editor3d.mapset.staleRevision`.

- [ ] **Step 1: Implementasi.**
- [ ] **Step 2: Verifikasi.** Run: `npx tsc --noEmit && npm run build && node --test lib/mapset/*.test.ts lib/i18n/i18n.test.ts`. Expected: lulus.
- [ ] **Step 3: Commit** `feat(web): gizmo 4-DoF dan Inspector anggota MapSet`.

### Task 7: Registrasi, ganti versi, dan laporan

**Files:**
- Create: `web/components/mapset/RegistrationPanel.tsx`
- Modify: `MapSetEditor.tsx`, `MapSetInspector.tsx`, `MapSetViewport.tsx`, i18n

**Interfaces:**
- Consumes: `mapsetApi.register`, `registration`, `applyPose`, `switchOrigin`, `api.service`, `registrationMessage`, `residualClass`, `versionChoices`, `versionSwitch`, `affectedEntries`, `originNeedsAcknowledge`, `originReloadState`.

Perilaku:
- Selama ada registrasi `queued` atau `running`, editor memeriksa `mapsetApi.registration` tiap 2 detik untuk anggota itu (berhenti saat unmount), lalu memuat ulang detail saat selesai.
- Panel bawah "Registrasi" untuk anggota terpilih: status dan progres, pesan galat (`registrationMessage`, kode mentah ikut ditampilkan untuk `unknown`), angka mutu (`pairs`, `inliers`, `median_residual_m`, `spread_m`, `tilt_deg_median`, peringatan `tilt`), daftar `skipped` untuk `no_ready_target`, dan tombol Terapkan usulan.
- Titik frame dari `summary.frames` digambar di viewport (sudah dalam kerangka M) dengan warna `residualClass`, hanya untuk anggota terpilih.
- Terapkan usulan: bila `versionSwitch(versi terbit, usulan.map_version_id)` tidak null, minta konfirmasi "versi terbit berganti dari vX ke vY" (spec bagian 18 nomor 5).
- Tombol Registrasi ulang (anggota bukan induk). Ganti versi untuk anggota: pilih dari `versionChoices`, lalu `register(entryId, versionId)`. Usulannya diterapkan lewat alur di atas.
- Ganti versi untuk induk: pilih versi lalu `switchOrigin`. Tampilkan `warning` dari server. Bila `reload: "started"`, periksa `api.service()` tiap 2 detik dengan `originReloadState`, dan status induk ditampilkan "sedang memuat" sampai `done` (lalu muat ulang detail) atau `failed` (tampilkan galatnya). Bila `originNeedsAcknowledge`, tampilkan tombol "Terima versi terbit" (`switchOrigin` dengan versi terbitnya sendiri).
- Inspector akar: tombol "Registrasi ulang yang terdampak (N)" dari `affectedEntries`. Memanggil `register` untuk masing-masing. 409 `registration is already active` dilewati tanpa galat.

- [ ] **Step 1: Implementasi.**
- [ ] **Step 2: Verifikasi.** Run: `npx tsc --noEmit && npm run build && node --test lib/mapset/*.test.ts lib/i18n/i18n.test.ts`. Expected: lulus.
- [ ] **Step 3: Commit** `feat(web): registrasi, ganti versi, dan laporan mutu di editor MapSet`.

### Task 8: Penghubung dan panel Masalah

**Files:**
- Create: `web/components/mapset/LinkInspector.tsx`
- Modify: `MapSetEditor.tsx`, `MapSetViewport.tsx`, `MapSetInspector.tsx` bila perlu, i18n

**Interfaces:**
- Consumes: `mapsetApi.links`, `addLink`, `editLink`, `removeLink`, `endpointFromM`, `endpointToM`, `linkProblems`, `LINK_SNAP_M`, `ProblemsPanel` atau pola yang sama.

Perilaku:
- Alat "Tambah penghubung": klik pertama di mesh satu anggota menjadi ujung A, klik kedua di mesh anggota lain menjadi ujung B. Klik kedua di anggota yang sama menampilkan petunjuk dan tidak membuat penghubung. Anggota ditentukan dari mesh instance yang terpilih picker. Titik dikonversi ke G area dengan `endpointFromM`. Bawaan: nama `Tangga {n}`, `kind: "stairs"`, `bidirectional: true`, `cost_factor: 1`.
- Penghubung digambar sebagai dua bola dan satu garis di M (`endpointToM`). Memilih satu bola memasang gizmo translasi. Hasil seret dikirim sebagai `editLink(id, {a: {x, y, z}})` atau `{b: ...}` dalam koordinat G area ujung itu.
- `LinkInspector`: nama, jenis, dua arah, faktor biaya (lebih dari 0), koordinat ujung (hanya baca), Hapus.
- Panel bawah "Masalah": hasil `linkProblems` (pesan menyebut toleransi `LINK_SNAP_M`) dan anggota berstatus basi. Mengklik satu baris memilih objeknya.

- [ ] **Step 1: Implementasi.**
- [ ] **Step 2: Verifikasi.** Run: `npx tsc --noEmit && npm run build && node --test lib/mapset/*.test.ts lib/i18n/i18n.test.ts`. Expected: lulus.
- [ ] **Step 3: Commit** `feat(web): penghubung antarlantai dan panel Masalah MapSet`.

### Task 9: Pita pemberitahuan di editor area

**Files:**
- Modify: `web/app/area/page.tsx`, `web/components/editor3d/Editor3D.tsx` (satu prop opsional dan satu elemen), i18n

**Interfaces:**
- Consumes: `mapsetApi.areaMapSet`.

Perilaku: bila area itu anggota MapSet, bagian atas editor area menampilkan pita "Area ini anggota MapSet {name}. Versi peta diganti dari editor MapSet. Kalibrasi membuat posenya perlu ditinjau." dengan tautan ke `/mapset/?id=`. Galat saat mengambil keanggotaan tidak menghalangi editor area (pita tidak tampil).

- [ ] **Step 1: Implementasi.**
- [ ] **Step 2: Verifikasi.** Run: `npx tsc --noEmit && npm run build`. Expected: lulus.
- [ ] **Step 3: Commit** `feat(web): pita MapSet di editor area`.

### Task 10: Verifikasi akhir

- [ ] **Step 1:** Run dari akar repo: `uv run pytest -q`, `uv run --locked ruff check .`, `uv run --locked ruff format --check .`. Run dari `web/`: `node --test lib/*.test.ts lib/**/*.test.ts`, `npx tsc --noEmit`, `npm run build`. Expected: semua lulus.
- [ ] **Step 2:** Pemeriksaan di browser dilakukan Claude setelah serah terima, di server dev lokal: buat MapSet, dua anggota, seret gizmo, Simpan, riwayat, registrasi dengan data contoh, penghubung, panel Masalah, pita di editor area, dan lebar minimum.
