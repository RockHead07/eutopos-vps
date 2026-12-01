/** Bit sel `i` (row-major, LSB dulu, baris 0 = y terendah), sama dengan server/walkable.py encode(). */
export function decodeBits(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Kebalikan decodeBits: satu nilai 0/1 per sel menjadi base64 bit LSB dulu per byte. */
export function encodeBits(cells: Uint8Array): string {
  const bytes = new Uint8Array(Math.ceil(cells.length / 8));
  for (let i = 0; i < cells.length; i++) {
    if (cells[i]) bytes[i >> 3] |= 1 << (i & 7);
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export const cellOn = (bits: Uint8Array, i: number) => (bits[i >> 3] >> (i & 7)) & 1;

export function countCells(bits: Uint8Array, n: number): number {
  let c = 0;
  for (let i = 0; i < n; i++) c += cellOn(bits, i);
  return c;
}
