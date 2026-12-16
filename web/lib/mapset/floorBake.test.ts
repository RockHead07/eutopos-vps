import assert from "node:assert/strict";
import test from "node:test";
import { cellOn, countCells, decodeBits } from "../walkable.ts";
import { bakeWalkable } from "../navbake/bake.ts";
import { IDENTITY } from "./pose.ts";
import { bakeFloor, floorGrid, currentBake, memberCutFloorZ, type BakeMember } from "./floorBake.ts";
import type { SetObject } from "./content.ts";
import type { NavGrid } from "../api";

const params = {
  agent_radius_m: 0.2, agent_height_m: 1.8, step_height_m: 0.1, max_slope_deg: 15, cell_height_m: 0.05,
};
const a: BakeMember = {
  entryId: 1, pose: IDENTITY, cameraZ: null, floorZ: 0,
  positionsG: new Float32Array([0,0,0, 12,0,0, 12,3,0, 0,3,0]),
  indices: new Uint32Array([0,1,2, 0,2,3]),
};
const b = { ...a, entryId: 2, pose: { ...IDENTITY, tx: 12, yaw_deg: 90 } };
const box: SetObject = {
  id: "x", name: "box", floor_id: "f", shape: "box", role: "obstacle", occluder: false,
  center: [10.5, 1.5, 0], size: [1, 1, 1], yaw_deg: 0,
};

function on(g: NavGrid, x: number, y: number) {
  return cellOn(decodeBits(g.bits), Math.floor((y - g.origin[1]) / g.cell_m) * g.width
    + Math.floor((x - g.origin[0]) / g.cell_m));
}

function components(g: NavGrid) {
  const bits = decodeBits(g.bits), cells = new Set<number>();
  for (let i = 0; i < g.width * g.height; i++) if (cellOn(bits, i)) cells.add(i);
  let n = 0;
  for (const start of cells) {
    n++;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop()!;
      if (cells.delete(i)) stack.push(i + 1, i - 1, i + g.width, i - g.width);
    }
  }
  return n;
}

test("12 by 3 floor on cell boundaries preserves the existing Recast raster", async () => {
  const { grid } = (await bakeFloor([a], [], params))!;
  const direct = await bakeWalkable({ ...a, params, grid, objects: [], cameraZ: [] });
  assert.deepEqual(grid, direct.grid);
  console.log("boundary m2", countCells(decodeBits(grid.bits), grid.width * grid.height) / 100);
});

test("12 by 3 floor erodes by agent radius at cell centres", async () => {
  const centered = { ...a, pose: { ...IDENTITY, tx: 0.05, ty: 0.05 } };
  const { grid } = (await bakeFloor([centered], [], params))!;
  const area = countCells(decodeBits(grid.bits), grid.width * grid.height) * grid.cell_m ** 2;
  assert.ok(Math.abs(area / (11.6 * 2.6) - 1) <= 0.05, String(area));
});

test("quarter-turn overlap joins both maps and one obstacle blocks both", async () => {
  const { grid, ms } = (await bakeFloor([a, b], [], params))!;
  console.log("two maps ms", ms);
  assert.equal(components(grid), 1);
  assert.equal(on(grid, 10.5, 10), 1);
  assert.equal(on(grid, 10.5, 1.5), 1);
  const blocked = (await bakeFloor([a, b], [box], params))!;
  assert.equal(on(blocked.grid, 10.5, 1.5), 0);
});

test("one walkable plane bridges a 0.7 m gap", async () => {
  const split = { ...a, positionsG: new Float32Array([
    0,0,0, 5,0,0, 5,3,0, 0,3,0, 5.7,0,0, 12,0,0, 12,3,0, 5.7,3,0,
  ]), indices: new Uint32Array([0,1,2, 0,2,3, 4,5,6, 4,6,7]) };
  assert.equal(components((await bakeFloor([split], [], params))!.grid), 2);
  const plane: SetObject = { ...box, center: [5.35, 1.5, 0], shape: "plane", role: "walkable" };
  assert.equal(components((await bakeFloor([split], [plane], params))!.grid), 1);
});

test("exact server height takes priority, null uses camera height in M", async () => {
  const floorZ = 0.0023456789;
  const result = (await bakeFloor([{ ...a, floorZ }, { ...b, floorZ: null, cameraZ: 1.3 }], [], params))!;
  assert.equal(result.floorZ, floorZ);
  assert.equal(result.members[0].floorZ, floorZ);
  assert.ok(Math.abs(result.members[1].floorZ) < 0.01);
});

test("missing height and empty triangles skip only that member", async () => {
  const bad = [{ ...b, floorZ: null }, { ...b, entryId: 3, indices: new Uint32Array() }];
  const one = (await bakeFloor([a], [], params))!;
  const mixed = (await bakeFloor([...bad, a], [], params))!;
  assert.deepEqual(mixed.grid, one.grid);
  assert.deepEqual(mixed.members, one.members);
  assert.deepEqual(mixed.skipped.map(s => s.reason), ["floor not found", "no triangles"]);
  assert.equal(await bakeFloor(bad, [], params), null);
});

test("floor grid snaps outwards, stays anchored and limits cell count", () => {
  const bounds = (x: number, y: number) => ({ min: [0.18, -0.11, 0], max: [x, y, 1] } as const);
  const grid = floorGrid([bounds(12, 3)])!;
  assert.deepEqual(grid.origin, [0, -0.3]);
  assert.deepEqual(floorGrid([bounds(12, 3), bounds(2, 1)]), grid);
  assert.equal(floorGrid([bounds(150, 100)])!.cell_m, 0.2);
  assert.equal(floorGrid([bounds(300, 300)]), null);
});

test("late results cannot enable publishing a different key", () => {
  assert.equal(currentBake("new", { key: "old", result: 1 }), null);
  assert.equal(currentBake("new", { key: "new", result: 2 }), 2);
});

test("memberCutFloorZ falls back to baked member floorZ minus pose tz for active and ghost floors", () => {
  const all = {
    f1: { result: { floorZ: 0, grid: {} as NavGrid, members: [{ entryId: 1, floorZ: 0.1 }], skipped: [], ms: 1 } },
    f2: { result: { floorZ: 4, grid: {} as NavGrid, members: [{ entryId: 3, floorZ: 4.2 }], skipped: [], ms: 1 } },
  };
  assert.equal(memberCutFloorZ(0, 1, "f1", 0.5, all), 0);
  assert.ok(Math.abs(memberCutFloorZ(null, 3, "f2", 4.0, all)! - 0.2) < 1e-9);
  assert.equal(memberCutFloorZ(null, 3, "f3", 4.0, all), null);
  assert.equal(memberCutFloorZ(null, 3, null, 4.0, all), null);
});
