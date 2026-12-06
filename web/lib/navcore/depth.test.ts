// Port OcclusionPolicy.cs dan bias EutoposRouteArrow.shader native (cabang feat/oklusi-kedalaman, ab3d532).
import assert from "node:assert/strict";
import { test } from "node:test";
import { depthBiasScale, grazingBiasM, occlusionStatus, shouldRetryWithoutDepth } from "./depth.ts";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test("statusIsCheckingUntilTheSessionReports", () => {
  assert.equal(occlusionStatus(null, true), "memeriksa");
});

test("statusIsActiveOnlyWithReadableDepth", () => {
  assert.equal(occlusionStatus({ supported: true, available: true, format: "float32" }, true), "aktif");
  assert.equal(occlusionStatus({ supported: true, available: true, format: "luminance-alpha" }, true), "aktif");
  // R16U butuh usampler, pass kedalaman memakai sampler2D: anggap tidak didukung, jangan menggambar sampah.
  assert.equal(occlusionStatus({ supported: true, available: true, format: "unsigned-short" }, true), "tidak didukung");
  assert.equal(occlusionStatus({ supported: true, available: false, format: null }, true), "tidak didukung");
  assert.equal(occlusionStatus({ supported: false, available: false, format: null }, true), "tidak didukung");
});

test("userSwitchOverridesActiveButNotUnsupported", () => {
  assert.equal(occlusionStatus({ supported: true, available: true, format: "float32" }, false), "dimatikan");
  assert.equal(occlusionStatus({ supported: false, available: false, format: null }, false), "tidak didukung");
});

test("biasMovesAPointTwentyCentimetresTowardTheCamera", () => {
  near(depthBiasScale([0, 0, -2], [0, 0, 0]), 0.9);
  near(depthBiasScale([3, 1.6, 4], [0, 1.6, 0]), 4.8 / 5);
});

test("biasNeverPushesAPointBehindTheNearPlane", () => {
  near(depthBiasScale([0, 0, -0.1], [0, 0, 0]), 0.06 / 0.1);
  assert.equal(depthBiasScale([1, 1, 1], [1, 1, 1]), 1);
});

test("depthNeverCostsCameraAccess", () => {
  // Urutan argumen: kedalaman diminta, sesi gagal dimulai, camera-access diberikan.
  assert.equal(shouldRetryWithoutDepth(true, true, false), true, "sesi gagal saat kedalaman diminta");
  assert.equal(shouldRetryWithoutDepth(true, false, false), true, "sesi jalan tanpa kamera");
  assert.equal(shouldRetryWithoutDepth(true, false, true), false, "kamera dan sesi beres");
  // Sudah tanpa kedalaman: jangan mengulang terus.
  assert.equal(shouldRetryWithoutDepth(false, true, false), false);
  assert.equal(shouldRetryWithoutDepth(false, false, false), false);
});

// Spec native penyelarasan stabil 4.4: bias = clamp(0,15 / max(sin landai, 0,05), 0,20, 1,50) m.
test("grazingBiasGrowsForFarFloorArrows", () => {
  const camera: [number, number, number] = [0, 1.4, 0];
  assert.ok(Math.abs(grazingBiasM([0, 0.03, -4], camera) - 0.4629) < 1e-3);
  near(grazingBiasM([0, 0.03, -1], camera), 0.2);
  near(grazingBiasM([0, 0.03, -40], camera), 1.5);
  near(grazingBiasM(camera, camera), 0.2);
});

test("depthOffReadsAsSwitchedOff", () => {
  // ?depth=off: kedalaman tidak diminta, jadi bukan "tidak didukung".
  assert.equal(occlusionStatus({ supported: true, available: false, format: null }, true, false), "dimatikan");
  assert.equal(occlusionStatus(null, true, false), "memeriksa");
});
