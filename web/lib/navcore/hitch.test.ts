import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorkTimer, MAX_WORK_ITEMS } from "./hitch.ts";

test("measureKeepsOnlySlowWorkAndReturnsTheValue", () => {
  const ticks = [0, 10, 10, 130];
  const work = createWorkTimer(() => ticks.shift()!);
  const value = { route: 1 };
  let calls = 0;
  assert.equal(work.measure("cepat", () => 42), 42);
  assert.equal(work.measure("lambat", () => {
    calls++;
    return value;
  }), value);
  assert.equal(calls, 1);
  assert.deepEqual(work.take(), [{ label: "lambat", ms: 120 }]);
});

test("measureRecordsSlowWorkEvenWhenItThrows", () => {
  const ticks = [0, 80];
  const work = createWorkTimer(() => ticks.shift()!);
  const failure = new Error("x");
  assert.throws(() => work.measure("gagal", () => { throw failure; }), (error) => error === failure);
  assert.deepEqual(work.take(), [{ label: "gagal", ms: 80 }]);
});

test("takeKeepsOnlyTheSlowestItems", () => {
  let now = 0;
  const work = createWorkTimer(() => now);
  for (let ms = 60; ms <= 150; ms += 10) {
    work.measure(String(ms), () => { now += ms; });
  }
  const items = work.take();
  assert.equal(items.length, MAX_WORK_ITEMS);
  assert.deepEqual(items.map((item) => item.ms), [150, 140, 130, 120, 110, 100, 90, 80]);
  assert.deepEqual(work.take(), []);
});
