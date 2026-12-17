import assert from "node:assert/strict";
import test from "node:test";
import { ELEVATOR_COST_M, floorsConnected, planItinerary, type Place } from "./itinerary.ts";
import type { NavConnector } from "./navModel.ts";
import { gridFromRows, planRoute } from "./route.ts";

const floor = (floorId: string, rows = ["....................."]) => ({ floorId, grid: gridFromRows(rows) });
const floors = [floor("A"), floor("B"), floor("C")];
const at = (floorId: string, x: number): Place => ({ floorId, point: [x, 0.5] });
const point = (floorId: string | null, x: number, z: number) => ({ floorId, x, y: 0.5, z });
const stairs = (x: number, a = "A", b = "B", z = 0): NavConnector => ({
  id: a + x, name: "T", kind: "stairs", points: [point(a, x, z), point(null, x + 1.5, z + 2), point(b, x, z + 4)],
});
const lift: NavConnector = { id: "L", name: "L", kind: "elevator",
  points: [point("A", 0.5, 0), point("B", 0.5, 4), point("C", 0.5, 8)] };
const a = at("A", 0.5), b = at("B", 8.5), c = at("C", 12.5);
const t = stairs(4.5);
const path = [[4.5, 0.5, 0], [6, 0.5, 2], [4.5, 0.5, 4]];

test("same floor keeps the plain route", () => {
  const goal = at("A", 8.5);
  const route = planRoute(floors[0].grid, a.point, goal.point)!;
  assert.deepEqual(planItinerary(floors, [t], a, goal),
    { legs: [{ kind: "walk", floorId: "A", ...route }], lengthM: route.lengthM });
});

test("two floors use the stairs", () => {
  const trip = planItinerary(floors, [t], a, b)!;
  assert.deepEqual(trip.legs.map(l => l.kind), ["walk", "ride", "walk"]);
  assert.deepEqual(trip.legs[1], { kind: "ride", connector: t, fromFloorId: "A", toFloorId: "B", up: true, lengthM: 5, path });
  assert.equal(trip.lengthM, 4 + 5 + 4);
});

test("the same stairs work downwards", () => {
  const ride = planItinerary(floors, [t], b, a)!.legs[1];
  assert.ok(ride.kind === "ride" && !ride.up);
  assert.deepEqual(ride.path, [...path].reverse());
});

test("three floors chain two stairs", () => {
  const both = [stairs(9.5, "B", "C", 4), t];
  const trip = planItinerary(floors, both, a, c)!;
  assert.ok(floorsConnected(both, "A", "C"));
  assert.deepEqual(trip.legs.map(l => l.kind), ["walk", "ride", "walk", "ride", "walk"]);
});

test("an elevator goes straight to the floor", () => {
  const trip = planItinerary(floors, [lift], a, c)!;
  assert.equal(ELEVATOR_COST_M, 15);
  assert.equal(trip.legs.length, 3);
  assert.equal(trip.lengthM, 12);
  assert.deepEqual(trip.legs[1], { kind: "ride", connector: lift, fromFloorId: "A", toFloorId: "C", up: true,
    lengthM: 0, path: [[0.5, 0.5, 0], [0.5, 0.5, 8]] });
});

test("cheapest connector wins", () => {
  const far = stairs(18.5);
  far.points[1].x = 18.5 - Math.sqrt(32);
  for (const [x, expected] of [[0.5, lift], [18.5, far]] as const) {
    const ride = planItinerary(floors, [far, lift], at("A", x), at("B", x))!.legs[1];
    assert.ok(ride.kind === "ride");
    assert.equal(ride.connector, expected);
    assert.ok(Math.abs(ride.lengthM - (expected === far ? 12 : 0)) < 1e-9);
  }
});

test("unreachable stops are skipped", () => {
  const islands = [floor("A", ["..#......"]), floor("B")];
  assert.equal(planItinerary(islands, [t], a, b), null);
  const ride = planItinerary(islands, [t, lift], a, b)!.legs[1];
  assert.ok(ride.kind === "ride" && ride.connector === lift);
});

test("no connector gives null", () => {
  assert.equal(planItinerary(floors, [], a, b), null);
  assert.equal(floorsConnected([], "A", "B"), false);
});

test("a blocked floor may detour", () => {
  const both = [stairs(0.5), stairs(8.5)];
  const goal = at("A", 8.5);
  const trip = planItinerary([floor("A", ["..#......"]), floor("B")], both, a, goal)!;
  assert.deepEqual(trip.legs.map(l => l.kind), ["walk", "ride", "walk", "ride", "walk"]);
  const long = floor("A", [".........", ...Array(12).fill(".#######.")]);
  const direct = planItinerary([long, floor("B")], both, a, goal)!;
  assert.ok(direct.lengthM > trip.lengthM);
  assert.equal(direct.legs.length, 1);
});

test("missing grid never throws", () => {
  assert.equal(planItinerary([floor("A"), { floorId: "B", grid: null }], [t], a, b), null);
});

test("exact stops keep zero-length walks on both sides", () => {
  const trip = planItinerary(floors, [t], at("A", 4.5), at("B", 4.5))!;
  assert.deepEqual(trip.legs.map(l => [l.kind, l.lengthM]), [["walk", 0], ["ride", 5], ["walk", 0]]);
});
