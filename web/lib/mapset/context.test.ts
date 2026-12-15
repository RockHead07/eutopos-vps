import assert from "node:assert/strict";
import test from "node:test";
import type { MapSetPose, NavGrid } from "../api.ts";
import type { ClipboardItem } from "../editorClipboard.ts";
import type { NavObjectData } from "../navbake/types.ts";
import { IDENTITY, applyPose, type Vec3 } from "./pose.ts";
import { relativePose, poseUsable, sameFloor, carryItem, leakyObstacles, unpublished } from "./context.ts";

const active = { tx: 12, ty: 0, tz: 0.05, yaw_deg: 90 };
function close(actual: Vec3, expected: Vec3) {
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-9));
}

test("relativePose maps M to the active G and round trips", () => {
  close(applyPose(relativePose(active, IDENTITY), [10.5, 6, 0]), [6, 1.5, -0.05]);
  let seed = 42;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pose = () => ({ tx: random() * 10, ty: random(), tz: random(), yaw_deg: random() * 360 });
  for (let i = 0; i < 50; i++) {
    const a = pose(), b = pose();
    const p: Vec3 = [random(), random(), random()];
    close(applyPose(relativePose(b, a), applyPose(relativePose(a, b), p)), p);
  }
});

test("poseUsable requires an applied pose and accepts reference changes only", () => {
  const applied = active as MapSetPose;
  assert.ok(poseUsable({ applied, freshness: "ok" }));
  assert.ok(poseUsable({ applied, freshness: "reference_changed" }));
  assert.ok(!poseUsable({ applied, freshness: "version_changed" }));
  assert.ok(!poseUsable({ applied: null, freshness: "ok" }));
});

test("sameFloor includes one metre after the pose and excludes missing heights", () => {
  assert.ok(sameFloor(0, 0.95, active));
  assert.ok(!sameFloor(0, 0.96, active));
  assert.ok(!sameFloor(null, 0, active));
  assert.ok(!sameFloor(0, null, active));
});

const box: NavObjectData = {
  id: 1, name: "Box", center: [6, 1.5, 1], size: [1, 1, 2], yaw_deg: 10, shape: "box", role: "obstacle", occluder: false,
};
test("carryItem transforms xy and yaw once, preserving source height and floor", () => {
  const item = carryItem({ kind: "nav-object", area_id: "b", v: 1, floor_z: 0.2, object: box }, active);
  assert.ok(item.kind === "nav-object");
  close(item.object.center, [10.5, 6, 1]);
  assert.equal(item.object.yaw_deg, 100);
  assert.equal(item.floor_z, 0.2);
  const room = carryItem({ kind: "room", v: 1, area_id: "b", room: { x: 6, y: 1.5, name: "R" } }, active);
  assert.ok(room.kind === "room");
  close([room.room.x, room.room.y, 0], [10.5, 6, 0]);
  for (const kind of ["pose", "link"] as const) {
    const other = { kind } as ClipboardItem;
    assert.equal(carryItem(other, active), other);
  }
});

function leaks(patch: Partial<NavObjectData>, filled = true) {
  const grid: NavGrid = { frame: "building", units: "m", width: 20, height: 20, origin: [9.5, 5], cell_m: 0.1, bits: "" };
  const bits = new Uint8Array(50).fill(filled ? 255 : 0);
  return leakyObstacles(new Map([["key", { ...box, ...patch }]]), 0, 1.8,
    [{ label: "A", toActive: relativePose(active, IDENTITY), walkable: { grid, bits } }]);
}

test("leakyObstacles samples the rotated footprint in the other grid", () => {
  for (const yaw_deg of [0, 45]) {
    const rows = leaks({ yaw_deg });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].key, "key");
    assert.equal(rows[0].label, "A");
    assert.ok(Math.abs(rows[0].areaM2 - 1) <= 0.15);
  }
  assert.equal(leaks({ role: "no_walk" }).length, 1);
  assert.deepEqual(leaks({}, false), []);
});

test("leakyObstacles ignores small, high and non-blocking objects", () => {
  assert.deepEqual(leaks({ size: [0.3, 0.3, 1] }), []);
  assert.deepEqual(leaks({ center: [6, 1.5, 3] }), []);
  for (const role of ["none", "ignore", "walkable"] as const) assert.deepEqual(leaks({ role }), []);
});

test("unpublished compares cells and room targets including name and coordinates", () => {
  const grid: NavGrid = { frame: "building", units: "m", width: 2, height: 1, origin: [0, 0], cell_m: 1, bits: "Aw==" };
  const room = { id: 2, name: "R", x: 1, y: 0 };
  const saved = { ...grid, targets: [{ ...room, id: "R2" }] };
  assert.equal(unpublished(grid, [room], saved), false);
  assert.ok(unpublished({ ...grid, bits: "AQ==" }, [room], saved));
  assert.ok(unpublished(grid, [{ ...room, name: "New" }], saved));
  assert.ok(unpublished(grid, [{ ...room, y: 1 }], saved));
  assert.ok(unpublished(grid, [room, { ...room, id: 3 }], saved));
  assert.ok(unpublished(grid, [room], null));
});
