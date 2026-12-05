// Port tes spike WebXR (web/spike-webxr/lib.test.mjs), nama tes sama.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Quat } from "./frame.ts";
import type { PoseSample } from "./capture.ts";
import {
  captureSize, isFullyCovered, isTrackingJump, laplacianVariance, motionAllowsCapture, motionSpeeds, scaleIntrinsics,
} from "./capture.ts";

function close(actual: readonly number[], expected: readonly number[]) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${value} ≈ ${expected[i]}`));
}
const yawQuat = (deg: number): Quat => [0, Math.sin(deg * Math.PI / 360), 0, Math.cos(deg * Math.PI / 360)];

test("sharpImagesScoreHigherThanBlurredOnes", () => {
  const w = 32, h = 32;
  const sharp = new Uint8Array(w * h), soft = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    sharp[y * w + x] = (x + y) % 2 ? 255 : 0;
    soft[y * w + x] = Math.round(127 + 60 * Math.sin(x / 6));
  }
  assert.ok(laplacianVariance(sharp, w, h) > 100 * laplacianVariance(soft, w, h));
  assert.equal(laplacianVariance(new Uint8Array(w * h).fill(90), w, h), 0);
});

test("isFullyCoveredRejectsReadbackOutsideTexture", () => {
  const w = 4, h = 3;
  const full = new Uint8Array(w * h * 4).fill(255);
  assert.equal(isFullyCovered(full, w, h), true);
  // tekstur lebih kecil dari frame: readPixels di luar batas mengembalikan alfa 0 di pojok jauh
  const partial = full.slice();
  partial[((h - 1) * w + (w - 1)) * 4 + 3] = 0;
  assert.equal(isFullyCovered(partial, w, h), false);
});

test("motionSpeedsMeasuresLinearAndAngularSpeed", () => {
  const speeds = motionSpeeds(
    { timeMs: 0, position: [0, 0, 0], rotation: yawQuat(0) },
    { timeMs: 500, position: [0.1, 0, 0], rotation: yawQuat(30) },
  );
  close([speeds!.linearMps, speeds!.angularDps], [0.2, 60]);
  assert.equal(motionSpeeds({ timeMs: 5, position: [0, 0, 0], rotation: yawQuat(0) },
    { timeMs: 5, position: [0, 0, 0], rotation: yawQuat(0) }), null);
});

test("motionGateUsesNativeLimitsOf30DegPerSecAnd08MPerSec", () => {
  assert.equal(motionAllowsCapture({ linearMps: 0.2, angularDps: 20 }), true);
  assert.equal(motionAllowsCapture({ linearMps: 0.2, angularDps: 60 }), false);
  assert.equal(motionAllowsCapture({ linearMps: 1.0, angularDps: 5 }), false);
  assert.equal(motionAllowsCapture(null), false);
});

test("captureSizeCapsTheLongSideAt1024LikeTheServerResize", () => {
  assert.deepEqual(captureSize(851, 1920), { width: 454, height: 1024, scale: 1024 / 1920 });
  assert.deepEqual(captureSize(1920, 851), { width: 1024, height: 454, scale: 1024 / 1920 });
  assert.deepEqual(captureSize(640, 480), { width: 640, height: 480, scale: 1 });
});

test("scaleIntrinsicsScalesFocalAndPrincipalPointTogether", () => {
  assert.deepEqual(scaleIntrinsics({ fx: 1000, fy: 1002, cx: 425.5, cy: 960 }, 0.5), { fx: 500, fy: 501, cx: 212.75, cy: 480 });
});

test("trackingJumpFlagsImpossibleFrameToFrameMotionOnly", () => {
  const pose = (timeMs: number, x: number, deg: number): PoseSample => ({ timeMs, position: [x, 0, 0], rotation: yawQuat(deg) });
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(33, 0.03, 3)), false);
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(33, 0.4, 0)), true);
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(33, 0, 20)), true);
  // Jeda frame panjang (aplikasi di latar) bukan loncatan tracking.
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(2000, 0.4, 20)), false);
});
