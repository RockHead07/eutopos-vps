// Port OccluderDataTests native. Beda dari native: G ke XR adalah rotasi murni (tanpa pencerminan), jadi urutan simpul
// segitiga TIDAK dibalik (spec 5.2).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEocc } from "./occluder.ts";

function buildEocc(magic: string, version: number, floorZ: number, positionsG: number[], indices: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(20 + positionsG.length * 4 + indices.length * 4);
  const view = new DataView(buffer);
  for (let i = 0; i < 4; i++) view.setUint8(i, magic.charCodeAt(i));
  view.setUint32(4, version, true);
  view.setUint32(8, positionsG.length / 3, true);
  view.setUint32(12, indices.length, true);
  view.setFloat32(16, floorZ, true);
  positionsG.forEach((v, i) => view.setFloat32(20 + i * 4, v, true));
  indices.forEach((v, i) => view.setUint32(20 + positionsG.length * 4 + i * 4, v, true));
  return buffer;
}

const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0];

test("parsesValidFileIntoXrAxesWithoutFlippingWinding", () => {
  const occ = parseEocc(buildEocc("EOCC", 1, -0.2435, [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2]));
  assert.ok(Math.abs(occ.floorZ + 0.2435) < 1e-6);
  // G (x, y, z) ke XR (x, z, -y).
  assert.deepEqual([...occ.positionsXr], [1, 3, -2, 4, 6, -5, 7, 9, -8]);
  assert.deepEqual([...occ.indices], [0, 1, 2]);
});

test("rejectsBadMagic", () => {
  assert.throws(() => parseEocc(buildEocc("NOPE", 1, 0, triangle, [0, 1, 2])));
});

test("rejectsWrongVersion", () => {
  assert.throws(() => parseEocc(buildEocc("EOCC", 2, 0, triangle, [0, 1, 2])));
});

test("rejectsTruncated", () => {
  const full = buildEocc("EOCC", 1, 0, triangle, [0, 1, 2]);
  assert.throws(() => parseEocc(full.slice(0, full.byteLength - 4)));
  assert.throws(() => parseEocc(new ArrayBuffer(10)));
});

test("rejectsIndexOutOfRange", () => {
  assert.throws(() => parseEocc(buildEocc("EOCC", 1, 0, triangle, [0, 1, 3])));
});

test("rejectsIndexCountNotMultipleOfThreeAndNonFiniteValues", () => {
  assert.throws(() => parseEocc(buildEocc("EOCC", 1, 0, triangle, [0, 1])));
  assert.throws(() => parseEocc(buildEocc("EOCC", 1, Number.NaN, triangle, [0, 1, 2])));
  assert.throws(() => parseEocc(buildEocc("EOCC", 1, 0, [0, 0, Number.POSITIVE_INFINITY, 1, 0, 0, 0, 1, 0], [0, 1, 2])));
});
