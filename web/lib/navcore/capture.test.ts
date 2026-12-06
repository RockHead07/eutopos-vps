// Port tes spike WebXR (web/spike-webxr/lib.test.mjs), nama tes sama.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Quat } from "./frame.ts";
import type { PoseSample } from "./capture.ts";
import {
  captureSize, isFullyCovered, isTrackingJump, laplacianVariance, motionAllowsCapture, motionSpeeds, scaleIntrinsics,
  finishCapture, framebufferPixelRatio, LOCALIZE_TIMEOUT_MS, meanLuma, nextLowInlierStreak, nextCaptureAfterTrackingJump,
  requestFailureStatus, screenLogDue,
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

test("trackingJumpPullsTheNextCaptureForwardAtMostOncePerSecond", () => {
  // Jadwal 15 s lagi, pengambilan terakhir 5 s lalu: maju ke sekarang.
  assert.equal(nextCaptureAfterTrackingJump(20_000, 5_000, 0), 5_000);
  // Pengambilan baru 400 ms lalu (loncatan beruntun): tunggu sampai 1 s sejak pengambilan itu.
  assert.equal(nextCaptureAfterTrackingJump(20_000, 5_000, 4_600), 5_600);
  // Jadwal sudah lebih awal: jangan ditunda.
  assert.equal(nextCaptureAfterTrackingJump(4_000, 5_000, 0), 4_000);
  // Belum pernah mengambil: sekarang.
  assert.equal(nextCaptureAfterTrackingJump(20_000, 5_000, null), 5_000);
});

test("captureCompletionPreservesAnEarlierTrackingJumpDeadline", () => {
  const pending = nextCaptureAfterTrackingJump(Infinity, 5_400, 5_000);
  // Respons stabil yang selesai setelah loncatan mencoba menjadwalkan ulang ke 5 s + 15 s.
  const run = { busy: true, nextCapture: 20_000, pendingJumpCaptureMs: pending };
  finishCapture(run);
  assert.deepEqual(run, { busy: false, nextCapture: 6_000, pendingJumpCaptureMs: null });

  // Capture berikutnya kembali memakai jadwal biasa, dan jadwal yang lebih awal tetap menang.
  const next = { busy: true, nextCapture: 21_000, pendingJumpCaptureMs: null };
  finishCapture(next);
  assert.equal(next.nextCapture, 21_000);
  const alreadyDue = { busy: true, nextCapture: 5_500, pendingJumpCaptureMs: pending };
  finishCapture(alreadyDue);
  assert.equal(alreadyDue.nextCapture, 5_500);
});

test("framebufferPixelRatioDefaultsToTwoThirdsOfAPhoneScreen", () => {
  assert.equal(framebufferPixelRatio(null, 3), 2);
  assert.equal(framebufferPixelRatio("native", 3), 2);
  assert.equal(framebufferPixelRatio("css", 3), 1);
  assert.equal(framebufferPixelRatio("full", 3), 3);
  assert.equal(framebufferPixelRatio("full", 4), 3);
  assert.equal(framebufferPixelRatio(null, 1.5), 1.5);
  assert.equal(framebufferPixelRatio(null, 0.75), 0.75);
  assert.equal(framebufferPixelRatio("css", 0.75), 0.75);
});

test("framebufferPixelRatioAcceptsANumberBetweenOneAndThree", () => {
  assert.equal(framebufferPixelRatio("2.5", 3), 2.5);
  assert.equal(framebufferPixelRatio("1.25", 3), 1.25);
  assert.equal(framebufferPixelRatio("3", 3), 3);
  assert.equal(framebufferPixelRatio("2.5", 2), 2);
  assert.equal(framebufferPixelRatio("4", 3), 2);
  assert.equal(framebufferPixelRatio("0.5", 3), 2);
  assert.equal(framebufferPixelRatio("2.555", 3), 2);
  assert.equal(framebufferPixelRatio("abc", 3), 2);
  assert.equal(framebufferPixelRatio("", 3), 2);
});

test("screenLogDueWaitsForCameraThenGivesUp", () => {
  assert.equal(screenLogDue(0, false), false);
  assert.equal(screenLogDue(5, true), true);
  assert.equal(screenLogDue(30, false), true);
});

test("meanLumaAveragesGray", () => {
  assert.equal(meanLuma([0, 255, 255, 0]), 127.5);
  assert.equal(meanLuma([]), 0);
});

// Review 6 Des: galat jaringan tidak boleh dihitung sebagai inlier rendah (pesan galat aslinya tertutup petunjuk cahaya).
test("lowInlierStreakCountsOnlyAnsweredFixes", () => {
  assert.equal(nextLowInlierStreak(0, "ok", 60), 1);
  assert.equal(nextLowInlierStreak(2, "failed", 12), 3);
  assert.equal(nextLowInlierStreak(2, "ok", 150), 0);
  assert.equal(nextLowInlierStreak(2, "galat_permintaan", null), 2);
  assert.equal(nextLowInlierStreak(2, "http_503", null), 2);
  assert.equal(nextLowInlierStreak(2, "basi_tracking", 40), 2);
  assert.equal(nextLowInlierStreak(2, "sesi_berakhir", null), 2);
});

test("requestFailureStatusPrefersSessionEnd", () => {
  assert.equal(requestFailureStatus(true, true), "sesi_berakhir");
  assert.equal(requestFailureStatus(false, true), "batas_waktu");
  assert.equal(requestFailureStatus(false, false), "galat_permintaan");
});

test("localizeTimeoutsAreTighterThanNative", () => {
  assert.equal(LOCALIZE_TIMEOUT_MS.single, 6000);
  assert.equal(LOCALIZE_TIMEOUT_MS.multi, 10000);
});

test("lowInlierStreakIgnoresTimeouts", () => {
  assert.equal(nextLowInlierStreak(2, "batas_waktu", null), 2);
});
