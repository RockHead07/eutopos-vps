import assert from "node:assert/strict";
import { test } from "node:test";
import { latestGate } from "./latestGate.ts";

test("latestGate keeps only the newest request current", () => {
  const gate = latestGate();
  const first = gate.begin();
  const second = gate.begin();
  assert.equal(first(), false);
  assert.equal(second(), true);
});

test("latestGate cancel retires the pending request", () => {
  const gate = latestGate();
  const pending = gate.begin();
  gate.cancel();
  assert.equal(pending(), false);
});
