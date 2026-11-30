import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { GridGeom, NavObjectData, NavParams } from "./types.ts";
import { cellOn, decodeBits } from "../walkable.ts";
import { RECAST_VERSION, bakeWalkable, type BakeInput } from "./bake.ts";

const DEFAULT_PARAMS: NavParams = {
  agent_radius_m: 0.2,
  agent_height_m: 1.8,
  step_height_m: 0.1,
  max_slope_deg: 15,
  cell_height_m: 0.05,
};

const DEFAULT_GRID: GridGeom = {
  origin: [0, 0],
  cell_m: 0.1,
  width: 100,
  height: 60,
};

type MeshBuilder = { verts: number[]; tris: number[] };

function newMesh(): MeshBuilder {
  return { verts: [], tris: [] };
}

function addQuad(
  m: MeshBuilder,
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
) {
  const base = m.verts.length / 3;
  m.verts.push(...a, ...b, ...c, ...d);
  m.tris.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function addFloor(m: MeshBuilder, x0: number, y0: number, x1: number, y1: number, z = 0) {
  addQuad(m, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]);
}

function addBox(
  m: MeshBuilder,
  cx: number,
  cy: number,
  z0: number,
  sx: number,
  sy: number,
  z1: number,
) {
  const x0 = cx - sx / 2;
  const x1 = cx + sx / 2;
  const y0 = cy - sy / 2;
  const y1 = cy + sy / 2;
  // Atap (+Z) dan alas (-Z)
  addQuad(m, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  addQuad(m, [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
  // Empat sisi vertikal
  addQuad(m, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  addQuad(m, [x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]);
  addQuad(m, [x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]);
  addQuad(m, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
}

function buildInput(m: MeshBuilder, overrides: Partial<BakeInput> = {}): BakeInput {
  return {
    positionsG: new Float32Array(m.verts),
    indices: new Uint32Array(m.tris),
    objects: [],
    grid: DEFAULT_GRID,
    params: DEFAULT_PARAMS,
    floorZ: null,
    cameraZ: [1.3],
    ...overrides,
  };
}

function cellAt(bitsB64: string, width: number, row: number, col: number): number {
  const bits = decodeBits(bitsB64);
  return cellOn(bits, row * width + col);
}

function countIslands(bitsB64: string, width: number, height: number): number {
  const bits = decodeBits(bitsB64);
  const visited = new Uint8Array(width * height);
  let islands = 0;
  const dirs = [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
  ];
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      if (!cellOn(bits, idx) || visited[idx]) continue;
      islands++;
      visited[idx] = 1;
      const q: [number, number][] = [[r, c]];
      for (let head = 0; head < q.length; head++) {
        const [cr, cc] = q[head];
        for (const [dr, dc] of dirs) {
          const nr = cr + dr;
          const nc = cc + dc;
          if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
          const nIdx = nr * width + nc;
          if (visited[nIdx] || !cellOn(bits, nIdx)) continue;
          visited[nIdx] = 1;
          q.push([nr, nc]);
        }
      }
    }
  }
  return islands;
}

test("axis: box at (7.5, 4.5) blocks row 45 col 75 only", async () => {
  const m = newMesh();
  addFloor(m, 0, 0, 10, 6, 0);
  addBox(m, 7.5, 4.5, 0, 1, 1, 1);

  const out = await bakeWalkable(buildInput(m));
  assert.equal(cellAt(out.grid.bits, 100, 45, 75), 0);
  assert.equal(cellAt(out.grid.bits, 100, 15, 25), 1);
  assert.equal(cellAt(out.grid.bits, 100, 45, 25), 1);
});

test("table top is not walkable and blocks floor below", async () => {
  const m = newMesh();
  addFloor(m, 0, 0, 10, 6, 0);
  // Meja padat 1 x 1 m dengan puncak di z = 0.75 m.
  addBox(m, 7.5, 4.5, 0, 1, 1, 0.75);

  const out = await bakeWalkable(buildInput(m));
  // Di bawah meja dan di sekitar radius agen (0.20 m = 2 sel) harus 0.
  for (let r = 39; r <= 50; r++) {
    for (let c = 69; c <= 80; c++) {
      assert.equal(cellAt(out.grid.bits, 100, r, c), 0, `expected blocked at r=${r} c=${c}`);
    }
  }
  assert.equal(cellAt(out.grid.bits, 100, 15, 25), 1);
});

test("tall obstacle object blocks floor", async () => {
  const m = newMesh();
  addFloor(m, 0, 0, 10, 6, 0);
  const obstacle: NavObjectData = {
    id: 1,
    name: "Penghalang 2m",
    shape: "box",
    role: "obstacle",
    occluder: false,
    center: [7.5, 4.5, 1.0],
    size: [1.0, 1.0, 2.0],
    yaw_deg: 0,
  };

  const out = await bakeWalkable(buildInput(m, { objects: [obstacle] }));
  for (let r = 40; r < 50; r++) {
    for (let c = 70; c < 80; c++) {
      assert.equal(cellAt(out.grid.bits, 100, r, c), 0, `expected blocked at r=${r} c=${c}`);
    }
  }
  assert.equal(cellAt(out.grid.bits, 100, 15, 25), 1);
});

test("plane bridges a floor gap", async () => {
  const m = newMesh();
  // Dua pulau lantai dipisahkan celah 0.6 m (x 4.7..5.3).
  addFloor(m, 0, 0, 4.7, 6, 0);
  addFloor(m, 5.3, 0, 10, 6, 0);

  const before = await bakeWalkable(buildInput(m));
  assert.equal(countIslands(before.grid.bits, 100, 60), 2);

  const bridge: NavObjectData = {
    id: 2,
    name: "Jembatan",
    shape: "plane",
    role: "walkable",
    occluder: false,
    center: [5.0, 3.0, 0.0],
    size: [1.4, 2.0, 0.0],
    yaw_deg: 0,
  };
  const after = await bakeWalkable(buildInput(m, { objects: [bridge] }));
  assert.equal(countIslands(after.grid.bits, 100, 60), 1);
});

test("no_walk zone cuts", async () => {
  const m = newMesh();
  addFloor(m, 0, 0, 10, 6, 0);
  const noWalk: NavObjectData = {
    id: 3,
    name: "Zona Larangan",
    shape: "box",
    role: "no_walk",
    occluder: false,
    center: [5.0, 3.0, 1.0],
    size: [1.0, 1.0, 2.0],
    yaw_deg: 0,
  };

  const out = await bakeWalkable(buildInput(m, { objects: [noWalk] }));
  // Sel dalam zona (r 25..34, c 45..54) dan tepi radius agen (1 sel di luar) harus 0.
  for (let r = 24; r <= 35; r++) {
    for (let c = 44; c <= 55; c++) {
      assert.equal(cellAt(out.grid.bits, 100, r, c), 0, `expected blocked at r=${r} c=${c}`);
    }
  }
  assert.equal(cellAt(out.grid.bits, 100, 10, 10), 1);
});

test("ignore removes floating shard", async () => {
  const m = newMesh();
  addFloor(m, 0, 0, 10, 6, 0);
  // Lempeng serpihan melayang 1 x 1 m pada z = 1.2 m di atas (5.0, 3.0).
  addFloor(m, 4.5, 2.5, 5.5, 3.5, 1.2);

  const withoutIgnore = await bakeWalkable(buildInput(m));
  assert.equal(cellAt(withoutIgnore.grid.bits, 100, 30, 50), 0);

  const ignoreObj: NavObjectData = {
    id: 4,
    name: "Abaikan Serpihan",
    shape: "box",
    role: "ignore",
    occluder: false,
    center: [5.0, 3.0, 1.2],
    size: [1.2, 1.2, 0.4],
    yaw_deg: 0,
  };
  const withIgnore = await bakeWalkable(buildInput(m, { objects: [ignoreObj] }));
  assert.equal(cellAt(withIgnore.grid.bits, 100, 30, 50), 1);
});

test("bake uses coarse cell size", async () => {
  const m = newMesh();
  addFloor(m, 0, 0, 10, 6, 0);
  addBox(m, 7.5, 4.5, 0, 1, 1, 1);

  const coarseGrid: GridGeom = { origin: [0, 0], cell_m: 0.2, width: 50, height: 30 };
  const out = await bakeWalkable(buildInput(m, { grid: coarseGrid }));
  assert.equal(out.grid.cell_m, 0.2);
  assert.equal(out.grid.width, 50);
  assert.equal(out.grid.height, 30);
  // G (7.5, 4.5) pada cell 0.2 -> col 37, row 22.
  assert.equal(cellAt(out.grid.bits, 50, 22, 37), 0);
  assert.equal(cellAt(out.grid.bits, 50, 7, 12), 1);
});

test("cells without geometry stay blocked", async () => {
  const m = newMesh();
  // Lantai hanya di x 2..8, y 1..5 di dalam grid 10 x 6 m (margin 2 m di kiri/kanan).
  addFloor(m, 2, 1, 8, 5, 0);

  const out = await bakeWalkable(buildInput(m));
  assert.equal(cellAt(out.grid.bits, 100, 5, 5), 0);
  assert.equal(cellAt(out.grid.bits, 100, 55, 95), 0);
  assert.equal(cellAt(out.grid.bits, 100, 30, 50), 1);
});

test("recast version matches package.json", () => {
  const pkgPath = new URL("../../package.json", import.meta.url);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
    dependencies: Record<string, string>;
  };
  assert.equal(RECAST_VERSION, pkg.dependencies["@recast-navigation/core"]);
});

test("floor not found throws", async () => {
  const m = newMesh();
  // Hanya dinding vertikal tanpa bidang lantai horizontal.
  addQuad(m, [0, 0, 0], [5, 0, 0], [5, 0, 3], [0, 0, 3]);

  await assert.rejects(() => bakeWalkable(buildInput(m)), /floor not found/);
});

test("floorZ override is used", async () => {
  const m = newMesh();
  addFloor(m, 0, 0, 10, 6, -0.25);

  const out = await bakeWalkable(buildInput(m, { floorZ: -0.25, cameraZ: [] }));
  assert.equal(out.floorZ, -0.25);
  assert.equal(cellAt(out.grid.bits, 100, 30, 50), 1);
});

test("output grid matches input geometry", async () => {
  const m = newMesh();
  addFloor(m, -2, -1, 6, 4, 0);
  const grid: GridGeom = { origin: [-2, -1], cell_m: 0.1, width: 80, height: 50 };

  const out = await bakeWalkable(buildInput(m, { grid }));
  assert.equal(out.grid.frame, "building");
  assert.equal(out.grid.units, "m");
  assert.equal(out.grid.cell_m, 0.1);
  assert.deepEqual(out.grid.origin, [-2, -1]);
  assert.equal(out.grid.width, 80);
  assert.equal(out.grid.height, 50);
  assert.equal(decodeBits(out.grid.bits).length, Math.ceil((80 * 50) / 8));
  assert.equal(out.recastVersion, RECAST_VERSION);
  assert.ok(out.ms >= 0);
});
