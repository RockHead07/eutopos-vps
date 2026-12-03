# Kamera editor ala Unity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kamera editor 3D mengikuti Scene view Unity: terbang hanya selama klik kanan ditahan, Alt + klik kiri orbit, klik tengah geser, scroll zoom, klik kiri tidak pernah menggerakkan kamera.

**Architecture:** Mesin keadaan input murni `EditorCameraInput` (`web/lib/editorCamera/input.ts`, dites `node --test`) menerjemahkan peristiwa DOM menjadi mode dan delta per frame. Skrip PlayCanvas `EditorCameraControls` memasang pendengar DOM, memakai mesin itu, lalu menjalankan `FlyController`, `OrbitController`, `FocusController` publik mesin. `Viewport.tsx` mengganti `camera-controls` dengan skrip ini; `Editor3D.tsx` mendiamkan pintasan selama terbang.

**Tech Stack:** Next.js 16, React 19, PlayCanvas 2.23.3, TypeScript, `node --test` (Node 26).

**Spec:** `docs/specs/2026-12-03-kamera-editor-unity-design.md`

Worktree: `D:/wt/editor-camera` (cabang `feat/editor-kamera-unity` dari `origin/main` `35923ad`).

## Global Constraints

- Tanpa paket baru (`npm ci` dari lockfile boleh bila `web/node_modules` belum ada).
- Rujukan struktur: `web/node_modules/playcanvas/scripts/esm/camera-controls.mjs` (MIT) untuk cara memakai `Pose`, `InputFrame({ move: [0,0,0], rotate: [0,0,0] })`, `controller.attach(pose, false)`, `controller.update(frame, dt)`, dan `screenToWorld`. Jangan menyalin seluruh berkas; tulis ulang hanya bagian yang dipakai.
- Nilai: kecepatan awal `3` m/s, batas `0.5` sampai `20` m/s, langkah scroll `x1.2` per takik, Shift `x3`, ambang klik `4` px (sama dengan picking yang ada).
- Tombol keyboard dibaca dari `KeyboardEvent.code` (`KeyW`, `KeyA`, `KeyS`, `KeyD`, `KeyQ`, `KeyE`, `ShiftLeft`, `ShiftRight`) supaya tidak bergantung tata letak keyboard.
- Teks UI lewat i18n `id` dan `en`. Berkas CRLF, komentar bahasa Indonesia, identifier Inggris, tanpa em dash.
- Uji tiap task: dari `web/`, `node --test lib/`, `npx tsc --noEmit --incremental false`, `npm run build`.
- Cek browser HANYA di server dev lokal (`python -m spike.editor_dev_server`, lihat `docs/uji-pakai-editor-3d.md`, `http://127.0.0.1:8765/area/?id=floor10-dev`). Jangan membuka dashboard produksi atau PC lab.
- Tanpa commit, push, merge kecuali Bagus memerintahkan.

## Review Focus

1. Klik kanan dilepas di luar kanvas atau jendela kehilangan fokus saat W ditahan: kamera berhenti, tidak terus terbang. Dipaku oleh `blurReleasesEverything` dan `releaseRightStopsFlying` (Task 1), plus pointer capture dan cek browser (Task 2).
2. Mengetik huruf W/A/S/D di kotak nama Inspector: kamera diam dan pintasan diam. Dipaku oleh cek browser Task 3 langkah 4 (pendengar keyboard skrip mengabaikan target `input, textarea, select, [contenteditable]`, sama dengan `Editor3D.tsx`).
3. Alt + klik kiri pada objek: kamera orbit, objek TIDAK terpilih. Dipaku oleh `leftWithoutAltDoesNothing` dan `altLeftOrbits` (Task 1) dan cek browser.
4. Tampilan atas (ortografik): klik kanan + W tidak terbang, klik kanan seret menggeser. Dipaku oleh `topViewDisablesFly` (Task 1).
5. Menu konteks browser tidak muncul saat klik kanan di kanvas, tetapi tetap muncul di luar kanvas. Dipaku oleh cek browser Task 3.

---

### Task 1: Mesin keadaan input (murni)

**Files:**
- Create: `web/lib/editorCamera/input.ts`
- Test: `web/lib/editorCamera/input.test.ts`

**Interfaces (Produces):**

```ts
export type CameraMode = "idle" | "look" | "orbit" | "pan" | "dolly";
export type CameraFrame = {
  mode: CameraMode;
  move: [number, number, number]; // [kanan, naik dunia, maju] dalam meter untuk frame ini
  rotate: [number, number];       // delta piksel mouse untuk look atau orbit
  pan: [number, number];          // delta piksel mouse untuk pan
  zoom: number;                   // positif = mendekat; dari scroll atau Alt+klik kanan seret
  speed: number;                  // kecepatan terbang sekarang (m/s)
  speedChanged: boolean;          // true pada frame setelah scroll mengubah kecepatan
};
export class EditorCameraInput {
  constructor(options?: { speed?: number });
  pointerDown(button: 0 | 1 | 2, alt: boolean): void;
  pointerUp(button: 0 | 1 | 2): void;
  pointerMove(dx: number, dy: number): void;
  wheel(deltaY: number): void;
  key(code: string, down: boolean): void;
  blur(): void;
  setTopView(top: boolean): void;
  get flying(): boolean;            // klik kanan ditahan tanpa Alt, bukan tampilan atas
  get suppressShortcuts(): boolean; // sama dengan flying
  get speed(): number;
  frame(dtSeconds: number): CameraFrame; // menghabiskan delta mouse dan scroll yang terkumpul
}
```

- [ ] **Step 1: Tes gagal** (nama persis, `node:test` + `assert`):

```text
wasdIgnoredWithoutRightButton: key("KeyW", true); frame(1) -> mode "idle", move [0,0,0]
rightButtonWithWMovesForward: pointerDown(2,false); key("KeyW",true); frame(1) -> move [0,0,3]
qeMoveAlongWorldUp: klik kanan + KeyE -> move[1] = 3; KeyQ -> -3
shiftTriplesSpeed: klik kanan + KeyW + ShiftLeft -> move [0,0,9]
diagonalIsNormalized: klik kanan + KeyW + KeyD -> panjang move = 3 (toleransi 1e-9)
rightLooks: pointerDown(2,false); pointerMove(10,-4); frame -> mode "look", rotate [10,-4]
wheelWhileFlyingChangesSpeed: klik kanan; wheel(-100) -> speed 3.6, zoom 0, speedChanged true; frame berikutnya speedChanged false; wheel(100) dua kali dari 3 -> 2.0833 (toleransi 1e-4)
speedIsClamped: 30 takik ke atas -> 20; 30 takik ke bawah -> 0.5
wheelWithoutRightButtonZooms: wheel(-100) -> zoom > 0, speed tetap 3
altLeftOrbits: pointerDown(0,true); pointerMove(6,2) -> mode "orbit", rotate [6,2]
leftWithoutAltDoesNothing: pointerDown(0,false); pointerMove(6,2) -> mode "idle", rotate [0,0]
middlePans: pointerDown(1,false); pointerMove(5,7) -> mode "pan", pan [5,7]
altRightDollies: pointerDown(2,true); pointerMove(0,10) -> mode "dolly", zoom != 0, flying false
releaseRightStopsFlying: klik kanan + KeyW; pointerUp(2); frame(1) -> move [0,0,0], flying false
blurReleasesEverything: klik kanan + KeyW + ShiftLeft; blur(); pointerDown(2,false); frame(1) -> move [0,0,0] (Shift dan W ikut lepas)
topViewDisablesFly: setTopView(true); klik kanan + KeyW -> move [0,0,0], flying false; pointerMove(3,4) -> mode "pan", pan [3,4]
suppressShortcutsWhileFlying: klik kanan -> suppressShortcuts true; pointerUp(2) -> false
frameConsumesDeltas: pointerMove(10,0); frame; frame -> rotate kedua [0,0]
```

- [ ] **Step 2:** `node --test lib/editorCamera/` dari `web/`. Expected: gagal karena modul belum ada.
- [ ] **Step 3: Implementasi `input.ts`.** Kecepatan scroll: satu takik = tanda `deltaY` (bukan besarnya); `deltaY < 0` menaikkan. Zoom scroll biasa: `zoom = -deltaY` apa adanya (skala diserahkan ke skrip). Dolly Alt+klik kanan: `zoom = -dy`.
- [ ] **Step 4:** `node --test lib/`. Expected: semua lulus.

### Task 2: Skrip kamera dan integrasi

**Files:**
- Create: `web/components/editor3d/EditorCameraControls.ts`
- Modify: `web/components/editor3d/Viewport.tsx` (ganti `camera-controls`; prop baru `onFlyingChange?: (flying: boolean) => void`; picking mengabaikan klik dengan Alt; teks keterangan pintasan dan toast kecepatan)
- Modify: `web/components/editor3d/Editor3D.tsx` (ref `flying`; `onKeyDown` keluar lebih awal bila `flying`)
- Modify: `web/lib/i18n/id.ts`, `web/lib/i18n/en.ts`

**Interfaces:**
- Consumes: Task 1 (`EditorCameraInput`, `CameraFrame`).
- Produces: `class EditorCameraControls extends pc.Script` (`scriptName = "editorCameraControls"`) dengan `reset(focus: pc.Vec3, position: pc.Vec3): void`, `focusPoint: pc.Vec3`, `rotateSpeed: number`, `pitchRange: pc.Vec2`, `zoomRange: pc.Vec2`, `flying: boolean`, `topView: boolean` (diteruskan ke `setTopView`), event `"flying"` dan `"speed"` lewat `this.fire`.
- i18n baru: `editor3d.cameraHelp` (id: "Klik kanan + WASD/QE: terbang · Shift: cepat · Scroll saat terbang: kecepatan · Alt + klik kiri: orbit · Klik tengah: geser · Scroll: zoom · F: fokus"; en padanannya), `editor3d.cameraHelpToggle` (id "Pintasan kamera", en "Camera shortcuts"), `editor3d.flySpeed` (id "Kecepatan {speed} m/s", en "Speed {speed} m/s").

- [ ] **Step 1:** `EditorCameraControls`: pendengar `pointerdown`/`pointerup`/`pointermove` (`movementX/Y`) dan `wheel` (`passive: false`, `preventDefault` hanya di kanvas) pada kanvas, `setPointerCapture` saat klik kanan atau tengah turun; `contextmenu` di kanvas dicegah; `keydown`/`keyup` pada `window` diabaikan bila target ada di `input, textarea, select, [contenteditable]`; `blur` pada `window` memanggil `input.blur()`. Mode ke controller: `look` dan terbang memakai `FlyController` (rotate dari delta piksel x `rotateSpeed`, move dari `CameraFrame.move` dalam sumbu kamera untuk kanan/maju dan sumbu dunia untuk naik); `orbit`, `pan`, `dolly`, zoom scroll memakai `OrbitController` (pan lewat `screenToWorld`); `reset` memakai `FocusController` lalu kembali ke orbit. Saat terbang berakhir, orbit dipasang ulang dengan titik fokus di depan kamera sejauh jarak orbit terakhir.
- [ ] **Step 2:** `Viewport.tsx`: ganti impor dan `camera.script.create(Controls)` dengan `EditorCameraControls`; hapus `enableFly = false`; `frame()` di tampilan atas menyetel `controls.topView = true` (selain itu `false`) dan tetap memakai `rotateSpeed = 0` seperti sekarang; `onUp` picking keluar bila `event.altKey`; tampilkan `editor3d.cameraHelp` di pojok kiri bawah viewport dengan tombol `editor3d.cameraHelpToggle` (keadaan buka/tutup disimpan di `localStorage` kunci `eutopos.editor3d.cameraHelp`, dibungkus try/catch); toast `editor3d.flySpeed` 1,2 s setelah event `"speed"`.
- [ ] **Step 3:** `Editor3D.tsx`: `onKeyDown` keluar paling awal bila `flying.current` true (sebelum F dan Escape).
- [ ] **Step 4:** `node --test lib/`, `npx tsc --noEmit --incremental false`, `npm run build`. Expected: lulus semua.

### Task 3: Cek browser (Claude)

- [ ] **Step 1:** Jalankan server dev lokal, buka editor area `floor10-dev` di browser bawaan.
- [ ] **Step 2:** Tabel spec 5.1 satu per satu: klik kanan + gerak, + W/A/S/D/Q/E, + Shift, + scroll (toast muncul), Alt + klik kiri, Alt + klik kanan, klik tengah, scroll, F. Catat lulus/gagal.
- [ ] **Step 3:** Tanpa klik kanan: W/E/R mengganti alat, kamera diam; klik kiri memilih objek, kamera diam; Alt + klik pada objek tidak memilih.
- [ ] **Step 4:** Ketik "wasd" di kotak nama Inspector: kamera dan alat diam. Tahan klik kanan + W lalu pindah tab: kembali, kamera diam. Klik kanan di luar kanvas: menu konteks browser muncul.
- [ ] **Step 5:** Tampilan atas: klik kanan + W tidak terbang, klik kanan seret menggeser, scroll zoom.
- [ ] **Step 6:** Temuan gagal menjadi perbaikan (tes dulu bila di `input.ts`), lalu ulangi Task 2 Step 4.
