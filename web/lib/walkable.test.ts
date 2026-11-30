import { test } from "node:test";
import assert from "node:assert/strict";
import { cellOn, decodeBits, encodeBits } from "./walkable.ts";

test("encodeBits round-trips decodeBits", () => {
  const cells = Uint8Array.from([1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1, 0]);
  const bits = decodeBits(encodeBits(cells));
  assert.equal(bits.length, 2);
  for (let i = 0; i < cells.length; i++) {
    assert.equal(cellOn(bits, i), cells[i], `cell ${i}`);
  }
});

test("encodeBits matches server encode", () => {
  // baris 0 (y terendah) = 1 0 1 1 0, baris 1 = 0 1 1 0 1, baris 2 = 1 1 0 0 0; nilai dari walkable.encode Python
  assert.equal(
    encodeBits(Uint8Array.from([1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 0])),
    "zQ4=",
  );
});
