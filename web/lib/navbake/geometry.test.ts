import { test } from "node:test";
import assert from "node:assert/strict";
import type { GridGeom, NavObjectData } from "./types";
import { boxCornersXY, cellToRowCol, dropIgnored, gToRecast, planeTriangles, recastBounds } from "./geometry.ts";

function makeObj(overrides: Partial<NavObjectData> = {}): NavObjectData {
  return {
    id: 1,
    name: "obj",
    shape: "box",
    role: "ignore",
    occluder: false,
    center: [0, 0, 0],
    size: [2, 1, 1],
    yaw_deg: 0,
    ...overrides,
  };
}

test("gToRecast matches splatAxes", () => {
  assert.deepEqual(gToRecast([1, 2, 3]), [1, 3, -2]);
});

test("cellToRowCol flips rows", () => {
  const g: GridGeom = { origin: [0, 0], cell_m: 0.1, width: 100, height: 60 };
  assert.deepEqual(cellToRowCol(75, 60 - 1 - 45, g), [45, 75]);
});

test("boxCornersXY yaw 90", () => {
  const corners = boxCornersXY(makeObj({ center: [0, 0, 0], size: [2, 1, 1], yaw_deg: 90 }));
  assert.equal(corners.length, 4);
  const expected: [number, number][] = [
    [0.5, -1],
    [0.5, 1],
    [-0.5, 1],
    [-0.5, -1],
  ];
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(corners[i][0] - expected[i][0]) < 1e-9);
    assert.ok(Math.abs(corners[i][1] - expected[i][1]) < 1e-9);
  }
  // Cek urutan berlawanan jarum jam (luas bertanda > 0).
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = corners[i];
    const [x1, y1] = corners[(i + 1) % 4];
    area2 += x0 * y1 - x1 * y0;
  }
  assert.ok(area2 > 0);
});

test("planeTriangles faces up in Recast", () => {
  for (const yaw of [0, 37]) {
    const { verts, tris } = planeTriangles(
      makeObj({ shape: "plane", role: "walkable", center: [2, -1, 0.5], size: [3, 2, 0], yaw_deg: yaw }),
    );
    assert.equal(verts.length, 12);
    assert.equal(tris.length, 6);
    for (let t = 0; t < 6; t += 3) {
      const a = tris[t] * 3;
      const b = tris[t + 1] * 3;
      const c = tris[t + 2] * 3;
      const e1x = verts[b] - verts[a];
      const e1y = verts[b + 1] - verts[a + 1];
      const e1z = verts[b + 2] - verts[a + 2];
      const e2x = verts[c] - verts[a];
      const e2y = verts[c + 1] - verts[a + 1];
      const e2z = verts[c + 2] - verts[a + 2];
      // Komponen Y dari cross(e1, e2) = e1z * e2x - e1x * e2z (arah atas Recast).
      const ny = e1z * e2x - e1x * e2z;
      assert.ok(ny > 0, `yaw=${yaw} tri=${t / 3} ny=${ny}`);
      assert.ok(Math.abs(e1y) < 1e-9 && Math.abs(e2y) < 1e-9);
    }
  }
});

test("dropIgnored removes floating shard only", () => {
  // Segitiga 0 di lantai z=0 (pusat 0.33, 0.33, 0); segitiga 1 melayang di z=1.2 (pusat 0.33, 0.33, 1.2).
  const positionsG = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    0, 0, 1.2, 1, 0, 1.2, 0, 1, 1.2,
  ]);
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const ignore = makeObj({ center: [0.3, 0.3, 1.2], size: [1, 1, 0.5], yaw_deg: 0 });
  const kept = dropIgnored(positionsG, indices, [ignore]);
  assert.deepEqual(Array.from(kept), [0, 1, 2]);
  assert.deepEqual(Array.from(dropIgnored(positionsG, indices, [])), [0, 1, 2, 3, 4, 5]);
});

test("dropIgnored keeps order and inclusive edges", () => {
  // Tiga segitiga dengan centroid:
  // tri 0: (-2, 0, 0) di luar; tri 1: (1, 0.5, 0.5) tepat di tepi kotak pusat (0,0,0) ukuran (2,1,1);
  // tri 2: (3, 0, 0) di luar.
  const positionsG = new Float32Array([
    -2, 0, 0, -2, 0, 0, -2, 0, 0,
    1, 0.5, 0.5, 1, 0.5, 0.5, 1, 0.5, 0.5,
    3, 0, 0, 3, 0, 0, 3, 0, 0,
  ]);
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const ignore = makeObj({ center: [0, 0, 0], size: [2, 1, 1], yaw_deg: 0 });
  const kept = dropIgnored(positionsG, indices, [ignore]);
  assert.deepEqual(Array.from(kept), [0, 1, 2, 6, 7, 8]);
});

test("recastBounds aligns with grid", () => {
  const g: GridGeom = {
    origin: [-35.397617, -10.987358],
    cell_m: 0.1,
    width: 364,
    height: 289,
  };
  const { bmin, bmax } = recastBounds(g, -0.45, 3.55);
  const expMin = [-35.397617, -0.45, -17.912642];
  const expMax = [1.002383, 3.55, 10.987358];
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(bmin[i] - expMin[i]) < 1e-6, `bmin[${i}]=${bmin[i]}`);
    assert.ok(Math.abs(bmax[i] - expMax[i]) < 1e-6, `bmax[${i}]=${bmax[i]}`);
  }
});
