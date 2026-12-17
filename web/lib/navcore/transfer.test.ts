import assert from "node:assert/strict";
import test from "node:test";
import { applyAlignment, shiftAlignment, xrToG, type Alignment, type Vec3 } from "./frame.ts";
import { createJumpGuard } from "./guard.ts";
import { settledFloorCheck, nextFloorCheck } from "./floorCheck.ts";
import { reachedStop, leftStop, placeOnFloor } from "./transfer.ts";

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

test("stop distances include the boundary and ignore phone height", () => {
  assert.ok(reachedStop([11.5, 5, 6], stop));
  assert.equal(reachedStop([11.51, 5, 4], stop), false);
  assert.equal(leftStop([13, 5, 5.3], stop, 1.3), false);
  assert.equal(leftStop([14, 5, 6], stop, 1.3), true);
});

test("a settled floor resumes comparisons on low streak", () => {
  const check = settledFloorCheck();
  assert.equal(check.comparing, false);
  assert.equal(nextFloorCheck(check, { kind: "low_streak" }).comparing, true);
});

test("a placed anchor yields to the first real fix", () => {
  for (const x of [0.5, 4]) {
    const guard = createJumpGuard();
    const camPosXr: Vec3 = [0, 0, 0];
    guard.evaluate({ proposed: { yawDeg: 0, translation: [0, 0, 0] }, inliers: 1, camPosXr });
    const fix = guard.evaluate({ proposed: { yawDeg: 10, translation: [x, 0, 0] }, inliers: 300, camPosXr });
    if (x === 4) assert.equal(fix.decision, "candidate");
    else {
      assert.equal(fix.decision, "accepted");
      assert.ok(fix.applied!.translation[0] >= 0.95 * x);
      assert.ok(fix.applied!.yawDeg >= 0.95 * 10);
    }
  }
});
