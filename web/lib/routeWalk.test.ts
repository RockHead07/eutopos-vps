import assert from "node:assert/strict";
import { test } from "node:test";
import { ARRIVE_M, arrived, pointAlong, WALK_MPS } from "./routeWalk.ts";

test("route walk constants match the phone app", () => {
  assert.equal(ARRIVE_M, 1.0);
  assert.equal(WALK_MPS, 1.0);
});

test("pointAlong starts at the first point", () => {
  assert.deepEqual(pointAlong([[0, 0], [3, 0], [3, 4]], 0), [0, 0]);
});

test("pointAlong interpolates inside the second segment", () => {
  assert.deepEqual(pointAlong([[0, 0], [3, 0], [3, 4]], 5), [3, 2]);
});

test("pointAlong past the end returns the last point", () => {
  assert.deepEqual(pointAlong([[0, 0], [3, 0], [3, 4]], 99), [3, 4]);
});

test("pointAlong skips zero-length segments without dividing by zero", () => {
  assert.deepEqual(pointAlong([[0, 0], [0, 0], [2, 0]], 1), [1, 0]);
  assert.deepEqual(pointAlong([[1, 1], [1, 1]], 0.5), [1, 1]);
});

test("pointAlong with a single point returns it", () => {
  assert.deepEqual(pointAlong([[5, 6]], 3), [5, 6]);
});

test("arrived is strictly within one metre", () => {
  assert.equal(arrived([0, 0.99], [0, 0]), true);
  assert.equal(arrived([0, 1.0], [0, 0]), false);
});
