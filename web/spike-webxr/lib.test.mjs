import assert from "node:assert/strict";
import { test } from "node:test";
import { alignmentsAgree, correctionIntervalMs, exceedsDeadband, applyAlignment, blendAlignment, fixQuality, isTrackingJump, median, strongestFrameAgrees, xrForward, captureSize, scaleIntrinsics, colmapForwardG, createJumpGuard, headingDeg, motionAllowsCapture, motionSpeeds, gToXr, intrinsicsFromProjection, isFullyCovered, laplacianVariance, flipRowsRgba, solveYawTranslation, unityAlignmentToXr, xrPoseToUnity, xrToG } from "./lib.mjs";

function close(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${value} ≈ ${expected[i]}`));
}

test("identityProjectionCentersIntrinsics", () => {
  const p = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  assert.deepEqual(intrinsicsFromProjection(p, 800, 600), { fx: 400, fy: 300, cx: 400, cy: 300 });
});

test("portraitProjectionUsesTopLeftImageOrigin", () => {
  const p = new Float32Array([2, 0, 0, 0, 0, 1.5, 0, 0, 0.25, -0.125, -1, -1, 0, 0, -0.2, 0]);
  assert.deepEqual(intrinsicsFromProjection(p, 480, 640), { fx: 480, fy: 480, cx: 180, cy: 280 });
});

test("landscapeProjectionUsesItsOwnWidthAndHeight", () => {
  const p = new Float32Array([1.5, 0, 0, 0, 0, 2, 0, 0, -0.125, 0.25, -1, -1, 0, 0, -0.2, 0]);
  assert.deepEqual(intrinsicsFromProjection(p, 640, 480), { fx: 480, fy: 480, cx: 360, cy: 300 });
});

test("buildingToXrMapsAxesAndRoundTrips", () => {
  assert.deepEqual(gToXr([1, 2, 3]), [1, 3, -2]);
  assert.deepEqual(xrToG(gToXr([1, 2, 3])), [1, 2, 3]);
});

test("colmapForwardRotatesPositiveZ", () => {
  assert.deepEqual(colmapForwardG([0, 0, 0, 1]), [0, 0, 1]);
  close(colmapForwardG([0, Math.SQRT1_2, 0, Math.SQRT1_2]), [1, 0, 0]);
});

test("alignmentRecoversNinetyDegreesAndTranslation", () => {
  const alignment = solveYawTranslation([2, 1, 3], [0, 0, -1], [7, -4, 6], [-1, 0, 0]);
  assert.ok(alignment);
  close([alignment.yawDeg, ...alignment.translation], [90, 4, 5, 6]);
  close(applyAlignment(alignment, [2, 1, 3]), [7, 6, 4]);
  close(applyAlignment(alignment, [2, 1, 2]), [6, 6, 4]);
});

test("alignmentRejectsNearlyVerticalOrZeroForward", () => {
  assert.equal(solveYawTranslation([1, 1, 1], [0.2, 1, 0], [2, 2, 2], [0, 1, 0]), null);
  assert.equal(solveYawTranslation([1, 1, 1], [0, 0, -1], [2, 2, 2], [0, 0, 1]), null);
  assert.equal(solveYawTranslation([1, 1, 1], [0, 0, 0], [2, 2, 2], [0, 1, 0]), null);
});

// Rotasi vektor oleh kuaternion xyzw (sama seperti rotate_vec_by_quat_xyzw di server).
function rotateByQuat([qx, qy, qz, qw], [vx, vy, vz]) {
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}
const near = (a, b, eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test("xrPoseBecomesTheUnityPoseTheServerExpects", () => {
  const half = 0.35;  // kamera WebXR diputar 40 derajat di sumbu Y, plus sedikit pitch
  const q = [Math.sin(0.1), Math.sin(half), 0.05, Math.cos(half)];
  const n = Math.hypot(...q);
  const rotation = q.map((v) => v / n);
  const { ar_position, ar_rotation } = xrPoseToUnity([1, 1.5, -2], rotation);
  assert.deepEqual(ar_position, [1, 1.5, 2]);
  const forwardXr = rotateByQuat(rotation, [0, 0, -1]);
  // Server: depan kamera Unity = ar_rotation * +Z, di kerangka U yang sumbu Z-nya dibalik dari XR.
  assert.ok(near(rotateByQuat(ar_rotation, [0, 0, 1]), [forwardXr[0], forwardXr[1], -forwardXr[2]]));
});

test("serverAlignmentMapsXrSessionPointsToBuildingAxes", () => {
  // Server: p_U = RotY(yaw) * p_B + t (Unity, tangan kiri). Spike: applyAlignment(a, p_XR) = gToXr(p_G).
  const yaw = 37, t = [0.4, -1.2, 2.5];
  const rad = yaw * Math.PI / 180;
  const unityRotY = ([x, y, z]) => [Math.cos(rad) * x + Math.sin(rad) * z, y, -Math.sin(rad) * x + Math.cos(rad) * z];
  const pointG = [3, -4, 1.2];
  const pointB = [pointG[0], pointG[2], pointG[1]];
  const pU = unityRotY(pointB).map((v, i) => v + t[i]);
  const pXr = [pU[0], pU[1], -pU[2]];
  const alignment = unityAlignmentToXr({ yaw_deg: yaw, translation: t });
  assert.ok(near(applyAlignment(alignment, pXr), gToXr(pointG), 1e-9));
});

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

test("flipRowsRgbaPutsBottomRowFirst", () => {
  // 2x3 RGBA: baris diberi nilai 1, 2, 3 dari bawah (urutan readPixels)
  const rows = [1, 2, 3].map((v) => Array(2 * 4).fill(v));
  const flipped = flipRowsRgba(new Uint8Array(rows.flat()), 2, 3);
  assert.deepEqual([...flipped], [...rows[2], ...rows[1], ...rows[0]]);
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

const yawQuat = (deg) => [0, Math.sin(deg * Math.PI / 360), 0, Math.cos(deg * Math.PI / 360)];

test("motionSpeedsMeasuresLinearAndAngularSpeed", () => {
  const speeds = motionSpeeds(
    { timeMs: 0, position: [0, 0, 0], rotation: yawQuat(0) },
    { timeMs: 500, position: [0.1, 0, 0], rotation: yawQuat(30) },
  );
  close([speeds.linearMps, speeds.angularDps], [0.2, 60]);
  assert.equal(motionSpeeds({ timeMs: 5, position: [0, 0, 0], rotation: yawQuat(0) },
    { timeMs: 5, position: [0, 0, 0], rotation: yawQuat(0) }), null);
});

test("motionGateUsesNativeLimitsOf30DegPerSecAnd08MPerSec", () => {
  assert.equal(motionAllowsCapture({ linearMps: 0.2, angularDps: 20 }), true);
  assert.equal(motionAllowsCapture({ linearMps: 0.2, angularDps: 60 }), false);
  assert.equal(motionAllowsCapture({ linearMps: 1.0, angularDps: 5 }), false);
  assert.equal(motionAllowsCapture(null), false);
});

test("headingDegIsYawOfForwardOnTheFloorPlane", () => {
  close([headingDeg([0, 0, 1]), headingDeg([1, 0, 0])], [0, 90]);
  assert.equal(headingDeg([0, 1, 0]), null);
});

test("blendAlignmentTakesTheShortYawArcAndLerpsTranslation", () => {
  const mid = blendAlignment({ yawDeg: 170, translation: [0, 0, 0] }, { yawDeg: -170, translation: [2, 0, 4] }, 0.5);
  assert.ok(Math.abs(Math.abs(mid.yawDeg) - 180) < 1e-9);
  close(mid.translation, [1, 0, 2]);
  close(blendAlignment({ yawDeg: 0, translation: [0, 0, 0] }, { yawDeg: 10, translation: [1, 1, 1] }, 2).translation, [1, 1, 1]);
});

const fix = (yawDeg, translation) => ({ yawDeg, translation });
const at = (x, yawDeg) => ({ camPosXr: [x, 0, 0], camYawDeg: yawDeg });

test("guardAcceptsTheFirstFixAsProvisionalWithoutPrior", () => {
  const guard = createJumpGuard();
  const r = guard.evaluate({ proposed: fix(10, [1, 0, 2]), ...at(0, 0), inliers: 300 });
  assert.equal(r.decision, "accepted");
  assert.equal(r.trust, "provisional");
  close([r.applied.yawDeg, ...r.applied.translation], [10, 1, 0, 2]);
  assert.equal(guard.prior([0, 0, 0]), null);
});

test("guardRejectsAnAmbiguousFirstFix", () => {
  const guard = createJumpGuard();
  const r = guard.evaluate({ proposed: fix(10, [1, 0, 2]), ...at(0, 0), inliers: 300, ambiguous: true });
  assert.equal(r.decision, "rejected");
  assert.equal(r.reason, "ambiguous");
  assert.equal(r.applied, null);
});

test("guardAveragesAgreeingFixesFromSeparatedViewsAndThenOffersAPrior", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(10, [0, 0, 0]), ...at(0, 0), inliers: 100 });
  const r = guard.evaluate({ proposed: fix(12, [0.2, 0, 0]), ...at(0, 45), inliers: 100 });
  assert.equal(r.decision, "accepted");
  assert.equal(r.trust, "corroborated");
  // Bobot lama meluruh 0,5: rata-rata (0,5*10 + 12)/1,5 dan (0,5*0 + 0,2)/1,5.
  assert.ok(Math.abs(r.applied.yawDeg - 34 / 3) < 0.01, String(r.applied.yawDeg));
  close(r.applied.translation, [0.2 / 1.5, 0, 0]);
  const prior = guard.prior([0, 0, 0]);
  assert.equal(prior.radiusM, 20);
  close([prior.x, prior.y], [0.2 / 1.5, 0]);
});

test("guardKeepsTheAnchorWhenALiftAliasJumpsFourMetres", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 });
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 60), inliers: 300 });
  const alias = guard.evaluate({ proposed: fix(0, [3.8, 0, 0]), ...at(0, 0), inliers: 250 });
  assert.equal(alias.decision, "candidate");
  close(alias.applied.translation, [0, 0, 0]);
  assert.ok(Math.abs(alias.jumpM - 3.8) < 1e-9);
  // Alias yang sama dari sudut pandang yang sama tidak menambah dukungan.
  assert.equal(guard.evaluate({ proposed: fix(0, [3.8, 0, 0]), ...at(0, 0), inliers: 250 }).decision, "candidate");
});

test("guardSwitchesAnchorOnlyAfterEnoughSeparatedChallengerSupport", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 });
  assert.equal(guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 0), inliers: 300 }).decision, "candidate");
  const r = guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(2, 0), inliers: 300 });
  assert.equal(r.decision, "confirmed");
  close(r.applied.translation, [5, 0, 0]);
});

test("guardTrustsAViewDiverseMultiFrameConsensusImmediately", () => {
  const guard = createJumpGuard();
  const r = guard.evaluateMulti({ proposed: fix(3, [1, 0, 1]), ...at(0, 0), inliers: 400, framesAgreeing: 3, viewDiverse: true });
  assert.equal(r.decision, "accepted");
  assert.equal(r.trust, "trusted");
  assert.ok(guard.prior([0, 0, 0]));
  const narrow = createJumpGuard().evaluateMulti({ proposed: fix(3, [1, 0, 1]), ...at(0, 0), inliers: 400, framesAgreeing: 2, viewDiverse: false });
  assert.equal(narrow.trust, "provisional");
});

test("captureSizeCapsTheLongSideAt1024LikeTheServerResize", () => {
  assert.deepEqual(captureSize(851, 1920), { width: 454, height: 1024, scale: 1024 / 1920 });
  assert.deepEqual(captureSize(1920, 851), { width: 1024, height: 454, scale: 1024 / 1920 });
  assert.deepEqual(captureSize(640, 480), { width: 640, height: 480, scale: 1 });
});

test("scaleIntrinsicsScalesFocalAndPrincipalPointTogether", () => {
  assert.deepEqual(scaleIntrinsics({ fx: 1000, fy: 1002, cx: 425.5, cy: 960 }, 0.5), { fx: 500, fy: 501, cx: 212.75, cy: 480 });
});

test("fixQualityRejectsWeakFixesAndImplausibleCameraHeight", () => {
  assert.deepEqual(fixQuality({ inliers: 350, cameraHeightM: 1.55 }), { ok: true, reason: null });
  assert.equal(fixQuality({ inliers: 150, cameraHeightM: 1.55 }).ok, true);
  assert.equal(fixQuality({ inliers: 90, cameraHeightM: 1.55 }).reason, "inlier_rendah");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 0.75 }).reason, "tinggi_tidak_wajar");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 2.3 }).reason, "tinggi_tidak_wajar");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 1.2, referenceHeightM: 1.55 }).reason, "tinggi_menyimpang");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 1.4, referenceHeightM: 1.55 }).ok, true);
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: Number.NaN }).reason, "tinggi_tidak_wajar");
});

test("medianOfAcceptedHeights", () => {
  assert.equal(median([]), null);
  assert.equal(median([1.6, 1.5, 1.55]), 1.55);
  assert.equal(median([1.4, 1.6]), 1.5);
});

test("trackingJumpFlagsImpossibleFrameToFrameMotionOnly", () => {
  const pose = (timeMs, x, deg) => ({ timeMs, position: [x, 0, 0], rotation: yawQuat(deg) });
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(33, 0.03, 3)), false);
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(33, 0.4, 0)), true);
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(33, 0, 20)), true);
  // Jeda frame panjang (aplikasi di latar) bukan loncatan tracking.
  assert.equal(isTrackingJump(pose(0, 0, 0), pose(2000, 0.4, 20)), false);
});

test("xrForwardRotatesMinusZ", () => {
  close(xrForward([0, 0, 0, 1]), [0, 0, -1]);
  close(xrForward(yawQuat(90)), [-1, 0, 0]);
});

test("alignmentsAgreeWithinHalfMetreAndFiveDegreesAtTheCamera", () => {
  const a = { yawDeg: 10, translation: [0, 0, 0] };
  assert.equal(alignmentsAgree(a, { yawDeg: 12, translation: [0.3, 0, 0] }, [0, 0, 0]), true);
  assert.equal(alignmentsAgree(a, { yawDeg: 10, translation: [0.8, 0, 0] }, [0, 0, 0]), false);
  assert.equal(alignmentsAgree(a, { yawDeg: 17, translation: [0, 0, 0] }, [0, 0, 0]), false);
});

test("strongestFrameMustAgreeWithTheMultiConsensus", () => {
  const consensus = { yawDeg: 0, translation: [0, 0, 0] };
  const frame = (inliers, x) => ({ inliers, alignment: x === null ? null : { yawDeg: 0, translation: [x, 0, 0] }, camPosXr: [0, 0, 0] });
  assert.equal(strongestFrameAgrees([frame(212, 0), frame(246, 0.2), frame(355, 6)], consensus), false);
  assert.equal(strongestFrameAgrees([frame(392, 0), frame(332, 0.1), frame(104, 6)], consensus), true);
  assert.equal(strongestFrameAgrees([frame(500, null), frame(300, 0)], consensus), true);
});

test("guardCapsRequiredChallengerSupportAtThree", () => {
  const guard = createJumpGuard();
  for (let i = 0; i < 6; i++) guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(2 * i, 0), inliers: 300 });
  const first = guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 90), inliers: 300 });
  assert.equal(first.support, 6);
  assert.equal(first.required, 3);
  assert.equal(first.decision, "candidate");
});

test("guardSwitchesAfterThreeConsecutiveAgreeingChallengersFromOneView", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 });
  assert.equal(guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 0), inliers: 300 }).decision, "candidate");
  assert.equal(guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 0), inliers: 300 }).decision, "candidate");
  const r = guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 0), inliers: 300 });
  assert.equal(r.decision, "confirmed");
  close(r.applied.translation, [5, 0, 0]);
});

test("guardCountsAgreeingFixesEvenFromTheSameView", () => {
  const guard = createJumpGuard();
  assert.equal(guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 }).fixes, 1);
  const r = guard.evaluate({ proposed: fix(1, [0.2, 0, 0]), ...at(0, 0), inliers: 300 });
  assert.equal(r.trust, "provisional");
  assert.equal(r.fixes, 2);
});

test("guardCountsEveryAgreeingFrameOfANarrowMultiBatch", () => {
  const r = createJumpGuard().evaluateMulti({ proposed: fix(3, [1, 0, 1]), ...at(0, 0), inliers: 400, framesAgreeing: 3, viewDiverse: false });
  assert.equal(r.trust, "provisional");
  assert.equal(r.fixes, 3);
});

test("deadbandIgnoresCorrectionsUnderTenCentimetresAndOneDegree", () => {
  const shown = { yawDeg: 10, translation: [0, 0, 0] };
  assert.equal(exceedsDeadband(shown, { yawDeg: 10.5, translation: [0.05, 0, 0.05] }, [0, 0, 0]), false);
  assert.equal(exceedsDeadband(shown, { yawDeg: 10, translation: [0.12, 0, 0] }, [0, 0, 0]), true);
  assert.equal(exceedsDeadband(shown, { yawDeg: 11.5, translation: [0, 0, 0] }, [0, 0, 0]), true);
  // Yaw kecil di kamera yang jauh dari asal sesi tetap terasa sebagai geseran posisi.
  assert.equal(exceedsDeadband(shown, { yawDeg: 10.9, translation: [0, 0, 0] }, [10, 0, 0]), true);
});

test("correctionIntervalSlowsDownOnlyOnceTheAnchorIsStable", () => {
  assert.equal(correctionIntervalMs(null), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 2 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 3 }), 15000);
  assert.equal(correctionIntervalMs({ decision: "confirmed", fixes: 5 }), 15000);
  assert.equal(correctionIntervalMs({ decision: "candidate", fixes: 9 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "rejected", fixes: 9 }), 3000);
});
