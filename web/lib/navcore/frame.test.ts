// Port tes spike WebXR (web/spike-webxr/lib.test.mjs), nama tes sama.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  alignmentsAgree, applyAlignment, blendAlignment, colmapForwardG, gToXr, headingDeg, intrinsicsFromProjection,
  solveYawTranslation, unityAlignmentToXr, xrForward, xrPoseToUnity, xrToG,
  type Alignment, type Quat, type Vec3,
} from "./frame.ts";

function close(actual: readonly number[], expected: readonly number[]) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${value} ≈ ${expected[i]}`));
}

// Rotasi vektor oleh kuaternion xyzw (sama seperti rotate_vec_by_quat_xyzw di server).
function rotateByQuat([qx, qy, qz, qw]: Quat, [vx, vy, vz]: Vec3): Vec3 {
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}
const near = (a: readonly number[], b: readonly number[], eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < eps);
const yawQuat = (deg: number): Quat => [0, Math.sin(deg * Math.PI / 360), 0, Math.cos(deg * Math.PI / 360)];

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

test("xrPoseBecomesTheUnityPoseTheServerExpects", () => {
  const half = 0.35;  // kamera WebXR diputar 40 derajat di sumbu Y, plus sedikit pitch
  const q: Quat = [Math.sin(0.1), Math.sin(half), 0.05, Math.cos(half)];
  const n = Math.hypot(...q);
  const rotation = q.map((v) => v / n) as Quat;
  const { ar_position, ar_rotation } = xrPoseToUnity([1, 1.5, -2], rotation);
  assert.deepEqual(ar_position, [1, 1.5, 2]);
  const forwardXr = rotateByQuat(rotation, [0, 0, -1]);
  // Server: depan kamera Unity = ar_rotation * +Z, di kerangka U yang sumbu Z-nya dibalik dari XR.
  assert.ok(near(rotateByQuat(ar_rotation, [0, 0, 1]), [forwardXr[0], forwardXr[1], -forwardXr[2]]));
});

test("serverAlignmentMapsXrSessionPointsToBuildingAxes", () => {
  // Server: p_U = RotY(yaw) * p_B + t (Unity, tangan kiri). Spike: applyAlignment(a, p_XR) = gToXr(p_G).
  const yaw = 37, t: Vec3 = [0.4, -1.2, 2.5];
  const rad = yaw * Math.PI / 180;
  const unityRotY = ([x, y, z]: Vec3): Vec3 => [Math.cos(rad) * x + Math.sin(rad) * z, y, -Math.sin(rad) * x + Math.cos(rad) * z];
  const pointG: Vec3 = [3, -4, 1.2];
  const pointB: Vec3 = [pointG[0], pointG[2], pointG[1]];
  const pU = unityRotY(pointB).map((v, i) => v + t[i]) as Vec3;
  const pXr: Vec3 = [pU[0], pU[1], -pU[2]];
  const alignment = unityAlignmentToXr({ yaw_deg: yaw, translation: t });
  assert.ok(near(applyAlignment(alignment, pXr), gToXr(pointG), 1e-9));
});

test("headingDegIsYawOfForwardOnTheFloorPlane", () => {
  close([headingDeg([0, 0, 1])!, headingDeg([1, 0, 0])!], [0, 90]);
  assert.equal(headingDeg([0, 1, 0]), null);
});

test("blendAlignmentTakesTheShortYawArcAndLerpsTranslation", () => {
  const mid = blendAlignment({ yawDeg: 170, translation: [0, 0, 0] }, { yawDeg: -170, translation: [2, 0, 4] }, 0.5);
  assert.ok(Math.abs(Math.abs(mid.yawDeg) - 180) < 1e-9);
  close(mid.translation, [1, 0, 2]);
  close(blendAlignment({ yawDeg: 0, translation: [0, 0, 0] }, { yawDeg: 10, translation: [1, 1, 1] }, 2).translation, [1, 1, 1]);
});

test("xrForwardRotatesMinusZ", () => {
  close(xrForward([0, 0, 0, 1]), [0, 0, -1]);
  close(xrForward(yawQuat(90)), [-1, 0, 0]);
});

test("alignmentsAgreeWithinHalfMetreAndFiveDegreesAtTheCamera", () => {
  const a: Alignment = { yawDeg: 10, translation: [0, 0, 0] };
  assert.equal(alignmentsAgree(a, { yawDeg: 12, translation: [0.3, 0, 0] }, [0, 0, 0]), true);
  assert.equal(alignmentsAgree(a, { yawDeg: 10, translation: [0.8, 0, 0] }, [0, 0, 0]), false);
  assert.equal(alignmentsAgree(a, { yawDeg: 17, translation: [0, 0, 0] }, [0, 0, 0]), false);
});
