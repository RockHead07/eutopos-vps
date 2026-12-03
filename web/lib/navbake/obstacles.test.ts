import { test } from "node:test";
import assert from "node:assert/strict";
import { bandObstacleMask } from "./obstacles.ts";
import type { GridGeom, Vec3 } from "./types.ts";

const GRID: GridGeom = { origin: [0, 0], cell_m: 0.1, width: 40, height: 40 };
const Z_LO = 0.15;
const Z_HI = 1.8;

type Mesh = { positions: number[]; indices: number[] };

function newMesh(): Mesh {
  return { positions: [], indices: [] };
}

function addQuad(mesh: Mesh, a: Vec3, b: Vec3, c: Vec3, d: Vec3) {
  const base = mesh.positions.length / 3;
  mesh.positions.push(...a, ...b, ...c, ...d);
  mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function addWall(mesh: Mesh, [ax, ay]: [number, number], [bx, by]: [number, number], zHi: number) {
  addQuad(mesh, [ax, ay, 0], [bx, by, 0], [bx, by, zHi], [ax, ay, zHi]);
}

function addBox(mesh: Mesh, z0: number, z1: number) {
  const a: Vec3 = [1, 1, z0];
  const b: Vec3 = [2, 1, z0];
  const c: Vec3 = [2, 2, z0];
  const d: Vec3 = [1, 2, z0];
  const e: Vec3 = [1, 1, z1];
  const f: Vec3 = [2, 1, z1];
  const g: Vec3 = [2, 2, z1];
  const h: Vec3 = [1, 2, z1];
  addQuad(mesh, a, d, c, b);
  addQuad(mesh, e, f, g, h);
  addQuad(mesh, a, b, f, e);
  addQuad(mesh, b, c, g, f);
  addQuad(mesh, c, d, h, g);
  addQuad(mesh, d, a, e, h);
}

function mask(mesh: Mesh): Uint8Array {
  return bandObstacleMask(
    new Float32Array(mesh.positions),
    new Uint32Array(mesh.indices),
    GRID,
    Z_LO,
    Z_HI,
  );
}

function cell(result: Uint8Array, row: number, col: number): number {
  return result[row * GRID.width + col];
}

function assertEmpty(mesh: Mesh) {
  assert.deepEqual(mask(mesh), new Uint8Array(GRID.height * GRID.width));
}

test("wall in band marks the cells it crosses", () => {
  const mesh = newMesh();
  addWall(mesh, [1, 1], [1, 2], 2.5);
  const result = mask(mesh);
  assert.equal(result.length, GRID.width * GRID.height);
  for (let row = 10; row <= 19; row++) {
    assert.ok(cell(result, row, 9) === 1 || cell(result, row, 10) === 1, `row ${row}`);
  }
  for (let row = 0; row < GRID.height; row++) {
    for (let col = 0; col < GRID.width; col++) {
      if (col !== 9 && col !== 10) assert.equal(cell(result, row, col), 0);
    }
  }
});

test("floor triangles are not obstacles", () => {
  const mesh = newMesh();
  addQuad(mesh, [0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]);
  assertEmpty(mesh);
});

test("noisy floor bumps below zLo stay walkable", () => {
  const mesh = newMesh();
  let seed = 42;
  for (let row = 0; row <= 4; row++) {
    for (let col = 0; col <= 4; col++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const z = (seed / 2 ** 32) * 0.06 - 0.03;
      mesh.positions.push(col, row, z);
    }
  }
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const a = row * 5 + col;
      mesh.indices.push(a, a + 1, a + 6, a, a + 6, a + 5);
    }
  }
  assertEmpty(mesh);
});

test("beam above agent height is ignored", () => {
  const mesh = newMesh();
  addBox(mesh, 2.0, 2.3);
  assertEmpty(mesh);
});

test("step below zLo is not an obstacle", () => {
  const mesh = newMesh();
  addBox(mesh, 0, 0.1);
  assertEmpty(mesh);
});

test("grazing triangle marks cells", () => {
  const result = mask({ positions: [2, 2, 0.2, 3, 2, 0, 2, 3, 0], indices: [0, 1, 2] });
  assert.equal(cell(result, 20, 20), 1);
  assert.equal(cell(result, 20, 29), 0);
});

test("triangles outside the grid are clipped", () => {
  const mesh = newMesh();
  addWall(mesh, [-1, 2], [0.5, 2], 2);
  const result = mask(mesh);
  assert.equal(result.length, GRID.width * GRID.height);
  for (let col = 0; col <= 4; col++) {
    assert.ok(cell(result, 19, col) === 1 || cell(result, 20, col) === 1, `col ${col}`);
  }
});

test("degenerate triangles are ignored", () => {
  assertEmpty({ positions: [1, 1, 1, 2, 2, 1, 3, 3, 1], indices: [0, 1, 2] });
  assertEmpty({ positions: [1, NaN, 1, 2, 2, 1, 1, 2, 1], indices: [0, 1, 2] });
});
