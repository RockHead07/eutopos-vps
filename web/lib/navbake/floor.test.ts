import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateFloorZ } from "./floor.ts";

function addQuad(
  verts: number[],
  tris: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
) {
  const base = verts.length / 3;
  verts.push(...a, ...b, ...c, ...d);
  tris.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

test("estimateFloorZ finds v3 floor", () => {
  const verts: number[] = [];
  const tris: number[] = [];
  // Lantai 20 m2 (5 x 4 m) di z = -0.246.
  addQuad(verts, tris, [0, 0, -0.246], [5, 0, -0.246], [5, 4, -0.246], [0, 4, -0.246]);
  // Atap meja 2 m2 (2 x 1 m) di z = 0.45.
  addQuad(verts, tris, [0, 0, 0.45], [2, 0, 0.45], [2, 1, 0.45], [0, 1, 0.45]);
  // Dinding vertikal (5 x 3 m) di y = 0.
  addQuad(verts, tris, [0, 0, -0.246], [5, 0, -0.246], [5, 0, 2.754], [0, 0, 2.754]);

  const z = estimateFloorZ(new Float32Array(verts), new Uint32Array(tris), [1.3, 1.3], 15);
  assert.notEqual(z, null);
  assert.ok(Math.abs((z as number) - -0.245) < 1e-6, `got ${z}`);
});

test("estimateFloorZ ignores steep and out-of-window triangles", () => {
  const verts: number[] = [];
  const tris: number[] = [];
  // Dinding vertikal dan plafon di z = 2.5 m (di luar h0 +- 0.5 m).
  addQuad(verts, tris, [0, 0, -0.5], [4, 0, -0.5], [4, 0, 2.5], [0, 0, 2.5]);
  addQuad(verts, tris, [0, 0, 2.5], [4, 0, 2.5], [4, 4, 2.5], [0, 4, 2.5]);

  const z = estimateFloorZ(new Float32Array(verts), new Uint32Array(tris), [1.3], 15);
  assert.equal(z, null);
});

test("estimateFloorZ returns null without cameras", () => {
  const verts = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  const tris = new Uint32Array([0, 1, 2]);
  assert.equal(estimateFloorZ(verts, tris, [], 15), null);
});
