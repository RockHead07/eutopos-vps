import assert from "node:assert/strict";
import { test } from "node:test";
import type { WalkableData } from "../api.ts";
import { endpointFromM, endpointToM, linkProblems, onWalkable } from "./links.ts";

const grid = { width: 3, height: 1, cell_m: 1, origin: [0, 0] } as WalkableData;
const bits = new Uint8Array([0b100]);

test("onWalkable measures distance to the nearest walkable cell", () => {
  assert.ok(onWalkable(grid, bits, 2.5, 0.5));
  assert.ok(onWalkable(grid, bits, 1.6, 0.5));
  assert.ok(onWalkable(grid, bits, 1.5, 0.5));
  assert.ok(!onWalkable(grid, bits, 1.4, 0.5));
  assert.ok(!onWalkable(grid, bits, 5, 0.5));
});

test("linkProblems flags off-walkable ends and areas without walkable", () => {
  const problems = linkProblems([{
    id: 3, name: "Test", kind: "stairs", bidirectional: true, cost_factor: 1,
    a: { area_id: "a", x: 1.4, y: 0.5, z: 0 },
    b: { area_id: "b", x: 2.5, y: 0.5, z: 0 },
  }], new Map([["a", { grid, bits }], ["b", null]]));
  assert.deepEqual(problems, [
    { link_id: 3, end: "a", reason: "off_walkable" },
    { link_id: 3, end: "b", reason: "no_walkable" },
  ]);
});

test("endpoint conversion round trip", () => {
  const pose = { tx: 2, ty: 0, tz: 3, yaw_deg: 90 };
  const m = endpointToM({ area_id: "b", x: 1, y: 0, z: 0 }, pose);
  m.forEach((value, i) => assert.ok(Math.abs(value - [2, 1, 3][i]) < 1e-9));
  const { area_id, x, y, z } = endpointFromM([2, 1, 3], "b", pose);
  assert.deepEqual({ area_id, x: Math.round(x), y: Math.round(y), z: Math.round(z) }, { area_id: "b", x: 1, y: 0, z: 0 });
});
