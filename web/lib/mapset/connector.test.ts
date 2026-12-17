import assert from "node:assert/strict";
import test from "node:test";
import {
  addPoint, addStop, movePoint, newConnector, removePoint, resolvePoints, segments, setKind, touches,
} from "./connector.ts";

const heights = new Map([["A", 0], ["B", 4], ["C", 8]]);
const stop = (floor_id: string, x: number, y: number) => ({ floor_id, x, y, z: null });
const stairs = () => newConnector("s", "Tangga 1", "stairs", stop("A", 0, 0), stop("B", 10, 0), heights);

test("new stairs get two landings at half height", () => {
  assert.deepEqual(stairs().points, [stop("A", 0, 0), { floor_id: null, x: 3.5, y: 0, z: 2 }, { floor_id: null, x: 6.5, y: 0, z: 2 }, stop("B", 10, 0)]);
});

test("landings never coincide when both mouths are stacked", () => {
  const c = newConnector("s", "T", "stairs", stop("A", 5, 5), stop("B", 5.2, 5), heights);
  assert.deepEqual(c.points.slice(1, 3).map(p => [p.x, p.y]), [[4.6, 5], [5.6, 5]]);
});

test("segments report rise, run and slope", () => {
  const [up, flat] = segments(stairs(), heights);
  assert.deepEqual([up.riseM, up.runM, flat.riseM, flat.runM], [2, 3.5, 0, 3]);
  assert.ok(Math.abs(up.slopeDeg - 29.74) < 0.01);
  assert.equal(segments(stairs(), new Map([["A", 0]])).length, 0);
});

test("stops only move sideways and cannot be removed", () => {
  const c = stairs();
  assert.deepEqual(movePoint(c, 0, [1, 2, 9]).points[0], stop("A", 1, 2));
  const moved = movePoint(c, 1, [1, 2, 1.5]).points;
  assert.deepEqual(moved[1], { floor_id: null, x: 1, y: 2, z: 1.5 });
  assert.deepEqual(moved[2], { floor_id: null, x: 6.5, y: 0, z: 1.5 }); // bordes tetap datar
  assert.equal(removePoint(c, 0), null);
  assert.equal(removePoint(c, 1)!.points.length, 3);
});

test("elevators hold stops only", () => {
  const lift = setKind(stairs(), "elevator", heights);
  assert.deepEqual(lift.points, [stop("A", 0, 0), stop("B", 10, 0)]);
  const three = addStop(lift, "C");
  assert.deepEqual(three.points[2], stop("C", 0, 0));
  assert.equal(addStop(three, "C"), three);
  assert.equal(removePoint(three, 2)!.points.length, 2);
  assert.equal(removePoint(lift, 1), null);
  assert.deepEqual(setKind(three, "stairs", heights).points.map(p => p.floor_id), ["A", null, null, "C"]);
});

test("midpoints, missing heights and the point limit", () => {
  const c = stairs();
  assert.deepEqual(addPoint(c, 0, heights).points[1], { floor_id: null, x: 1.75, y: 0, z: 1 });
  assert.equal(resolvePoints(c, new Map()), null);
  assert.equal(addPoint(c, 0, new Map()), c);
  assert.ok(touches(c, "A") && touches(c, "B") && !touches(c, "C"));
  let full = c;
  for (let n = 4; n < 20; n++) full = addPoint(full, 0, heights);
  assert.equal(full.points.length, 20);
  assert.equal(addPoint(full, 0, heights), full);
});

test("flat landing tolerance includes a centimetre in either direction", () => {
  const c = stairs();
  c.points[1].z = 1;
  c.points[2].z = 1.01;
  assert.equal(movePoint(c, 2, [6, 0, 3]).points[1].z, 3);
  c.points[2].z = 1.02;
  assert.equal(movePoint(c, 2, [6, 0, 3]).points[1].z, 1);
});
