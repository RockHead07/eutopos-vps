import assert from "node:assert/strict";
import { test } from "node:test";
import {
  IDENTITY, applyPose, composePose, inversePose, poseFromPlayCanvas, poseToPlayCanvas, samePose, wrapYaw,
  dragReleased, stagePoseDraft, type Vec3,
} from "./pose.ts";

const assertVec = (actual: Vec3, expected: Vec3) => {
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-9));
};
const quatFromEulerY = (yaw: number): [number, number, number, number] => {
  const halfAngle = yaw * Math.PI / 360;
  return [0, Math.sin(halfAngle), 0, Math.cos(halfAngle)];
};

test("pose draft keeps the revision from before a poll or subsequent edit", () => {
  const pose = { ...IDENTITY, tx: 2, yaw_deg: 190 };
  const draft = stagePoseDraft(pose, undefined, 3);
  assert.deepEqual(draft, { pose: { ...IDENTITY, tx: 2, yaw_deg: -170 }, revision: 3 });
  assert.equal(stagePoseDraft({ ...pose, tx: 4 }, draft, 4).revision, 3);
});

test("gizmo accepts only a matching user release while mounted", () => {
  assert.equal(dragReleased(1, 1, false), true);
  assert.equal(dragReleased(1, null, false), false);
  assert.equal(dragReleased(1, 2, false), false);
  assert.equal(dragReleased(1, 1, true), false);
  assert.equal(dragReleased(null, null, false), false);
});

test("wrapYaw follows the server convention", () => {
  assert.equal(wrapYaw(-180), 180);
  assert.equal(wrapYaw(540), 180);
  assert.equal(wrapYaw(-190), 170);
  assert.equal(wrapYaw(30), 30);
});

test("applyPose rotates about z then translates", () => {
  assertVec(applyPose({ tx: 2, ty: 0, tz: 3, yaw_deg: 90 }, [1, 0, 0]), [2, 1, 3]);
});

test("inverse and compose round trip", () => {
  const p = { tx: 3.2, ty: -1.5, tz: 4.1, yaw_deg: 37 };
  const q = { tx: 1, ty: 2, tz: 0, yaw_deg: 10 };
  assert.ok(samePose(composePose(p, inversePose(p)), IDENTITY, 1e-9));
  assertVec(applyPose(composePose(p, q), [1, 1, 1]), applyPose(p, applyPose(q, [1, 1, 1])));
});

test("PlayCanvas mapping uses (x, z, -y) and euler Y = yaw", () => {
  const pose = { tx: 1, ty: 2, tz: 3, yaw_deg: 30 };
  assert.deepEqual(poseToPlayCanvas(pose), { position: [1, 3, -2], eulerY: 30 });
  assert.ok(samePose(poseFromPlayCanvas([1, 3, -2], quatFromEulerY(30)), pose, 1e-9));
});

test("poseFromPlayCanvas wraps a 190 degree drag", () => {
  assert.ok(Math.abs(poseFromPlayCanvas([0, 0, 0], quatFromEulerY(190)).yaw_deg + 170) < 1e-9);
});
