import { test } from "node:test";
import assert from "node:assert/strict";
import { glbTriangles } from "./glb.ts";

function buildGlb(gltf: Record<string, unknown>, bin?: Uint8Array): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunkLen = jsonBytes.length + jsonPad;

  const hasBin = bin !== undefined;
  const binPad = hasBin ? (4 - (bin.length % 4)) % 4 : 0;
  const binChunkLen = hasBin ? bin.length + binPad : 0;

  const totalLen = 12 + 8 + jsonChunkLen + (hasBin ? 8 + binChunkLen : 0);
  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const u8 = new Uint8Array(out);

  view.setUint32(0, 0x46546c67, true); // glTF
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);

  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, 0x4e4f534a, true); // JSON
  u8.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) u8[20 + jsonBytes.length + i] = 0x20;

  if (hasBin) {
    const off = 20 + jsonChunkLen;
    view.setUint32(off, binChunkLen, true);
    view.setUint32(off + 4, 0x004e4942, true); // BIN\0
    u8.set(bin, off + 8);
  }
  return out;
}

test("glbTriangles converts to G", () => {
  // Satu segitiga di GLB: titik 0 = (1, 3, -2) -> G (1, 2, 3).
  const bin = new ArrayBuffer(36 + 12);
  const dv = new DataView(bin);
  const coords = [1, 3, -2, 4, 0, -5, 0, 1, 2];
  coords.forEach((v, i) => dv.setFloat32(i * 4, v, true));
  dv.setUint32(36, 0, true);
  dv.setUint32(40, 1, true);
  dv.setUint32(44, 2, true);

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 1, componentType: 5125, count: 3, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 12 },
    ],
    buffers: [{ byteLength: 48 }],
  };

  const { positionsG, indices } = glbTriangles(buildGlb(gltf, new Uint8Array(bin)));
  assert.deepEqual(Array.from(positionsG), [1, 2, 3, 4, 5, 0, 0, -2, 1]);
  assert.deepEqual(Array.from(indices), [0, 1, 2]);
});

test("glbTriangles handles stride, u16 indices, and no indices", () => {
  // Primitive 0: stride 16 byte (12 byte POS + 4 byte ekstra), offset awal 2 (tidak sejajar 4),
  // indeks uint16. Primitive 1: tanpa indeks (berurutan).
  const bin = new ArrayBuffer(2 + 3 * 16 + 6 + 3 * 12);
  const dv = new DataView(bin);

  // Primitive 0 positions mulai byte 2, stride 16: (1, 0, 0), (2, 0, 0), (1, 0, -1)
  const p0 = [
    [1, 0, 0],
    [2, 0, 0],
    [1, 0, -1],
  ];
  for (let i = 0; i < 3; i++) {
    const o = 2 + i * 16;
    dv.setFloat32(o, p0[i][0], true);
    dv.setFloat32(o + 4, p0[i][1], true);
    dv.setFloat32(o + 8, p0[i][2], true);
    dv.setUint32(o + 12, 0xdeadbeef, true);
  }
  const idxOff = 2 + 3 * 16;
  dv.setUint16(idxOff, 0, true);
  dv.setUint16(idxOff + 2, 2, true);
  dv.setUint16(idxOff + 4, 1, true);

  // Primitive 1 positions mulai idxOff + 6: (0, 5, 0), (1, 5, 0), (0, 5, -1)
  const p1Off = idxOff + 6;
  const p1 = [0, 5, 0, 1, 5, 0, 0, 5, -1];
  p1.forEach((v, i) => dv.setFloat32(p1Off + i * 4, v, true));

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION: 0 }, indices: 1, mode: 4 },
          { attributes: { POSITION: 2 } },
        ],
      },
    ],
    accessors: [
      { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: 3, type: "VEC3" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 2, byteLength: 48, byteStride: 16 },
      { buffer: 0, byteOffset: idxOff, byteLength: 6 },
      { buffer: 0, byteOffset: p1Off, byteLength: 36 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  };

  const { positionsG, indices } = glbTriangles(buildGlb(gltf, new Uint8Array(bin)));
  assert.equal(positionsG.length, 18);
  // Vertex 2 (GLB 1,0,-1) -> G (1,1,0); vertex 3 (GLB 0,5,0) -> G (0,0,5).
  assert.deepEqual(Array.from(positionsG.slice(6, 9)), [1, 1, 0]);
  assert.deepEqual(Array.from(positionsG.slice(9, 12)), [0, 0, 5]);
  assert.deepEqual(Array.from(indices), [0, 2, 1, 3, 4, 5]);
});

test("glbTriangles rejects node transform and mode 1", () => {
  const bin = new Uint8Array(36);
  const baseGltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [1, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
  };
  assert.throws(() => glbTriangles(buildGlb(baseGltf, bin)));

  const mode1Gltf = {
    ...baseGltf,
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 1 }] }],
  };
  assert.throws(() => glbTriangles(buildGlb(mode1Gltf, bin)));

  // Tanpa chunk BIN juga ditolak.
  assert.throws(() => glbTriangles(buildGlb({ ...baseGltf, nodes: [{ mesh: 0 }] })));
});
