// Pengurai mesh penghalang EOCC v1 (little-endian) dari /occluder.bin, port OccluderData.cs native.
// Format: "EOCC", versi u32, jumlah simpul u32, jumlah indeks u32, floorZ f32, lalu posisi G (f32 x3) dan indeks u32.
// Posisi dipetakan G ke XR (x, z, -y): rotasi murni, jadi urutan simpul segitiga tetap (native membaliknya karena
// kerangka Unity tercermin).

export type OccluderMesh = { positionsXr: Float32Array; indices: Uint32Array; floorZ: number };

const HEADER_BYTES = 20;

export function parseEocc(data: ArrayBuffer): OccluderMesh {
  if (data.byteLength < HEADER_BYTES) throw new Error("berkas EOCC terlalu pendek");
  const view = new DataView(data);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "EOCC") throw new Error("magic EOCC tidak cocok");
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`versi EOCC tidak didukung: ${version}`);
  const vertexCount = view.getUint32(8, true);
  const indexCount = view.getUint32(12, true);
  const floorZ = view.getFloat32(16, true);
  if (!Number.isFinite(floorZ)) throw new Error("floorZ EOCC tidak valid");
  if (indexCount % 3 !== 0) throw new Error("jumlah indeks EOCC bukan kelipatan 3");
  const expected = HEADER_BYTES + vertexCount * 12 + indexCount * 4;
  if (data.byteLength !== expected) throw new Error(`panjang EOCC tidak cocok: dapat ${data.byteLength}, harap ${expected}`);
  const positionsXr = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    const o = HEADER_BYTES + i * 12;
    const gx = view.getFloat32(o, true), gy = view.getFloat32(o + 4, true), gz = view.getFloat32(o + 8, true);
    if (!Number.isFinite(gx) || !Number.isFinite(gy) || !Number.isFinite(gz)) throw new Error("posisi simpul EOCC tidak valid");
    positionsXr[i * 3] = gx;
    positionsXr[i * 3 + 1] = gz;
    positionsXr[i * 3 + 2] = -gy;
  }
  const indices = new Uint32Array(indexCount);
  const base = HEADER_BYTES + vertexCount * 12;
  for (let i = 0; i < indexCount; i++) {
    const index = view.getUint32(base + i * 4, true);
    if (index >= vertexCount) throw new Error("indeks segitiga EOCC di luar jangkauan");
    indices[i] = index;
  }
  return { positionsXr, indices, floorZ };
}
