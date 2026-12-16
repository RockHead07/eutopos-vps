import assert from "node:assert/strict";
import { test } from "node:test";
import type { WalkableData } from "../api.ts";
import { encodeBits } from "../walkable.ts";
import { endpointFromM, endpointToM, floorLinkProblems, linkProblems, onWalkable } from "./links.ts";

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

test("floorLinkProblems checks endpoints in M against ready floor grids and skips unbaked floors", () => {
  // Grid lantai di M meliputi x in [2, 3], y in [0, 1]
  const mGrid = { width: 3, height: 1, cell_m: 1, origin: [0, 0] as [number, number], bits: encodeBits(new Uint8Array([0, 0, 1])) };
  const members = [
    { area_id: "a", floor_id: "f1", pose: { tx: 2, ty: 0, tz: 0, yaw_deg: 0 } },
    { area_id: "b", floor_id: "f2", pose: { tx: 3, ty: 0, tz: 4, yaw_deg: 90 } },
    { area_id: "c", floor_id: "f3", pose: { tx: 0, ty: 0, tz: 8, yaw_deg: 0 } },
    { area_id: "d", floor_id: null, pose: { tx: 0, ty: 0, tz: 0, yaw_deg: 0 } },
  ];
  const floors = new Map([
    ["f1", { status: "ready", grid: mGrid }],
    ["f2", { status: "ready", grid: mGrid }],
    ["f3", { status: "baking", grid: null }],
  ]);
  // a:(0.5,0.5) -> M:(2.5,0.5) on walkable; b:(0.5,0.5) yaw 90 tx 3 -> M:(2.5,0.5) on walkable
  const okLink = {
    id: 1, name: "Tangga", kind: "stairs" as const, bidirectional: true, cost_factor: 1,
    a: { area_id: "a", x: 0.5, y: 0.5, z: 0 },
    b: { area_id: "b", x: 0.5, y: 0.5, z: 0 },
  };
  assert.deepEqual(floorLinkProblems([okLink], members, floors), []);

  // Ujung a keluar area jalan; ujung b di lantai yang masih baking tidak diperingatkan
  const badAndBaking = {
    id: 2, name: "Luar", kind: "stairs" as const, bidirectional: true, cost_factor: 1,
    a: { area_id: "a", x: 5, y: 0.5, z: 0 },
    b: { area_id: "c", x: 9, y: 9, z: 0 },
  };
  assert.deepEqual(floorLinkProblems([badAndBaking], members, floors), [
    { link_id: 2, end: "a", reason: "off_walkable" },
  ]);

  // Lantai belum dipasang atau lantai ready tanpa grid menghasilkan no_walkable
  const noGridFloors = new Map([["f1", { status: "ready", grid: null }]]);
  const missingLink = {
    id: 3, name: "Kosong", kind: "stairs" as const, bidirectional: true, cost_factor: 1,
    a: { area_id: "a", x: 0.5, y: 0.5, z: 0 },
    b: { area_id: "d", x: 0.5, y: 0.5, z: 0 },
  };
  assert.deepEqual(floorLinkProblems([missingLink], members, noGridFloors), [
    { link_id: 3, end: "a", reason: "no_walkable" },
    { link_id: 3, end: "b", reason: "no_walkable" },
  ]);
});
