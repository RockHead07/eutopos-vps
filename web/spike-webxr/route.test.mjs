import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeWalkable, gridFromRows, placeChevrons, planRoute } from "./lib.mjs";

// Fixture bersama dengan server/walkable.py dan WalkableGrid.cs (aturan A* dan pelurusan harus identik).
const fixture = JSON.parse(readFileSync(new URL("../../tests/fixtures/walkable_cases.json", import.meta.url), "utf8"));

for (const c of fixture.cases) {
  test(`planRouteMatchesServerCase_${c.name}`, () => {
    const route = planRoute(gridFromRows(c.rows, c.cell_m, c.origin), c.from, c.to);
    if (c.expect.unreachable) {
      assert.equal(route, null);
      return;
    }
    assert.ok(route);
    assert.equal(route.points.length, c.expect.points.length);
    route.points.forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - c.expect.points[i][k]) < 1e-6, `${c.name} titik ${i}`)));
    assert.ok(Math.abs(route.lengthM - c.expect.length_m) < 1e-5);
  });
}

test("decodeWalkableReadsLittleEndianBitsLikeTheServer", () => {
  for (const b of fixture.bits) {
    const expected = gridFromRows(b.rows, b.cell_m, b.origin);
    const grid = decodeWalkable({
      frame: "building", units: "m", cell_m: b.cell_m, origin: b.origin,
      width: b.rows[0].length, height: b.rows.length, bits: b.b64, targets: [],
    });
    assert.deepEqual([...grid.cells], [...expected.cells]);
  }
  assert.throws(() => decodeWalkable({ frame: "building", units: "m", cell_m: 1, origin: [0, 0], width: 9, height: 1, bits: "AQ==" }));
});

// Port ChevronPlacerTests native: spasi 0,9 m, maksimal 8 m di depan, memudar 2 m.
const place = (points, phase = 0) => placeChevrons(points, 0.9, phase, 8, 2);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-4, `${msg}: ${a} vs ${b}`);

test("straightRouteGivesEightChevronsFacingTheGoal", () => {
  const r = place([[0, 0], [10, 0]]);
  assert.deepEqual(r.map((c) => c.index), [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(r.every((c) => c.direction[0] === 1 && c.direction[1] === 0));
  r.forEach((c, i) => near(c.position[0], 10 - 0.9 * (3 + i), `x${i}`));
  near(r[0].alpha, 0.35, "alfa terjauh");
  near(r[1].alpha, 0.8, "alfa kedua");
  near(r[2].alpha, 1, "alfa ketiga");
});

test("chevronsStayPutInTheWorldWhenTheUserMoves", () => {
  const a = place([[0, 0], [10, 0]]);
  const b = place([[0.4, 0], [10, 0]]);
  const common = b.filter((cb) => a.some((ca) => ca.index === cb.index));
  assert.ok(common.length >= 7);
  for (const cb of common) near(cb.position[0], a.find((ca) => ca.index === cb.index).position[0], "x tetap");
});

test("chevronsFollowABendWithTheLocalDirection", () => {
  const r = place([[0, 0], [5, 0], [5, 5]]);
  const third = r.find((c) => c.index === 3);
  near(third.position[0], 5, "x3");
  near(third.position[1], 2.3, "y3");
  assert.deepEqual(third.direction, [0, 1]);
  const sixth = r.find((c) => c.index === 6);
  near(sixth.position[0], 4.6, "x6");
  assert.deepEqual(sixth.direction, [1, 0]);
});

test("phaseMovesChevronsTowardTheGoal", () => {
  near(place([[0, 0], [10, 0]], 0.45).find((c) => c.index === 3).position[0], 7.75, "x3");
  assert.throws(() => place([[0, 0], [10, 0]], 0.9), RangeError);
  assert.throws(() => place([[0, 0], [10, 0]], -0.1), RangeError);
});

test("shortOrDegenerateRoutesGiveNoChevrons", () => {
  assert.deepEqual(place([[1, 1]]), []);
  assert.deepEqual(place([[0, 0], [0.3, 0]]), []);
  assert.deepEqual(place([[2, 2], [2, 2]]), []);
  assert.deepEqual(place(null), []);
});
