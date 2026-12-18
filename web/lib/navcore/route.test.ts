// Port tes spike WebXR (web/spike-webxr/route.test.mjs), nama tes sama.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeWalkable, flowChevrons, flowChevrons3, gridFromRows, placeChevrons, planRoute, type Vec2, type Vec3 } from "./route.ts";

type WalkCase = {
  name: string; cell_m: number; origin: Vec2; rows: string[]; from: Vec2; to: Vec2;
  expect: { unreachable?: boolean; points?: Vec2[]; length_m?: number };
};
type BitsCase = { rows: string[]; cell_m: number; origin: Vec2; b64: string };

// Fixture bersama dengan server/walkable.py dan WalkableGrid.cs (aturan A* dan pelurusan harus identik).
const fixture = JSON.parse(readFileSync(new URL("../../../tests/fixtures/walkable_cases.json", import.meta.url), "utf8")) as {
  cases: WalkCase[]; bits: BitsCase[];
};

for (const c of fixture.cases) {
  test(`planRouteMatchesServerCase_${c.name}`, () => {
    const route = planRoute(gridFromRows(c.rows, c.cell_m, c.origin), c.from, c.to);
    if (c.expect.unreachable) {
      assert.equal(route, null);
      return;
    }
    assert.ok(route);
    const expected = c.expect.points ?? [];
    assert.equal(route.points.length, expected.length);
    route.points.forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - expected[i][k]) < 1e-6, `${c.name} titik ${i}`)));
    assert.ok(Math.abs(route.lengthM - (c.expect.length_m ?? Number.NaN)) < 1e-5);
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

test("decodeWalkableKeepsOnlyTargetsWithFinitePositions", () => {
  const grid = decodeWalkable({
    frame: "building", units: "m", cell_m: 1, origin: [0, 0], width: 8, height: 1, bits: "AQ==",
    targets: [{ id: "a", name: "Lift", x: 1, y: 2 }, { id: "b", name: "Rusak", x: null, y: 2 }],
  });
  assert.deepEqual(grid.targets.map((t) => t.name), ["Lift"]);
});

// Port ChevronPlacerTests native: spasi 0,9 m, maksimal 8 m di depan, memudar 2 m.
const place = (points: Vec2[] | null, phase = 0) => placeChevrons(points, 0.9, phase, 8, 2);
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 1e-4, `${msg}: ${a} vs ${b}`);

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
  for (const cb of common) near(cb.position[0], a.find((ca) => ca.index === cb.index)!.position[0], "x tetap");
});

test("chevronsFollowABendWithTheLocalDirection", () => {
  const r = place([[0, 0], [5, 0], [5, 5]]);
  const third = r.find((c) => c.index === 3)!;
  near(third.position[0], 5, "x3");
  near(third.position[1], 2.3, "y3");
  assert.deepEqual(third.direction, [0, 1]);
  const sixth = r.find((c) => c.index === 6)!;
  near(sixth.position[0], 4.6, "x6");
  assert.deepEqual(sixth.direction, [1, 0]);
});

test("phaseMovesChevronsTowardTheGoal", () => {
  near(place([[0, 0], [10, 0]], 0.45).find((c) => c.index === 3)!.position[0], 7.75, "x3");
  assert.throws(() => place([[0, 0], [10, 0]], 0.9), RangeError);
  assert.throws(() => place([[0, 0], [10, 0]], -0.1), RangeError);
});

test("shortOrDegenerateRoutesGiveNoChevrons", () => {
  assert.deepEqual(place([[1, 1]]), []);
  assert.deepEqual(place([[0, 0], [0.3, 0]]), []);
  assert.deepEqual(place([[2, 2], [2, 2]]), []);
  assert.deepEqual(place(null), []);
});

// Aliran kontinu: tiap chevron punya identitas tetap selama berjalan ke tujuan (tidak bertukar slot saat fase
// berputar), memudar masuk di dekat kaki, memudar keluar di ujung pandang dan di tujuan.
const flow = (points: Vec2[], flowM: number) => flowChevrons(points, {
  spacingM: 0.9, flowM, maxAheadM: 8, fadeFarM: 2, fadeNearM: 1, fadeGoalM: 0.6, minAheadM: 0.5,
});

test("flowChevronsKeepTheirIdentityAcrossACycle", () => {
  const path: Vec2[] = [[0, 0], [20, 0]];
  for (const [a, b] of [[0.85, 0.95], [1.79, 1.81], [10.0, 10.3]]) {
    const before = flow(path, a), after = flow(path, b);
    const common = after.filter((c) => before.some((d) => d.id === c.id));
    assert.ok(common.length >= 7, `flow ${a} -> ${b}`);
    for (const c of common) {
      // Bergerak maju ke tujuan sejauh selisih aliran, tidak pernah mundur atau melompat satu spasi.
      near(c.position[0] - before.find((d) => d.id === c.id)!.position[0], b - a, `id ${c.id}`);
    }
  }
});

test("flowChevronsFadeInNearTheUserAndOutAtTheFarEnd", () => {
  const r = flow([[0, 0], [20, 0]], 0.3);
  for (const c of r) {
    assert.ok(c.position[0] >= 0.5 - 1e-9 && c.position[0] <= 8 + 1e-9, `di luar jangkauan ${c.position[0]}`);
    const s = c.position[0];
    const expected = Math.min(1, (s - 0.5) / 1, (8 - s) / 2);
    near(c.alpha, Math.max(0, expected), `alfa di ${s.toFixed(2)}`);
  }
  assert.ok(r.some((c) => c.position[0] < 1.5 && c.alpha < 1), "memudar masuk dekat kaki");
  assert.ok(r.some((c) => c.alpha === 1), "penuh di tengah");
  assert.ok(r.some((c) => c.position[0] > 6 && c.alpha < 1), "memudar keluar di ujung");
});

test("flowChevronsFadeOutAsTheyReachTheGoal", () => {
  const r = flow([[0, 0], [3, 0]], 0.2);
  for (const c of r) {
    const toGoal = 3 - c.position[0];
    assert.ok(toGoal >= 0);
    if (toGoal < 0.6) assert.ok(c.alpha <= toGoal / 0.6 + 1e-9, `dekat tujuan ${toGoal}`);
  }
});

test("flowChevronsOnShortOrEmptyRoutesGiveNothing", () => {
  assert.deepEqual(flow([[0, 0], [0.3, 0]], 0), []);
  assert.deepEqual(flowChevrons(null, { spacingM: 0.9, flowM: 0, maxAheadM: 8, fadeFarM: 2, fadeNearM: 1, fadeGoalM: 0.6, minAheadM: 0.5 }), []);
});

const flow3 = (points: Vec3[] | null, flowM: number) => flowChevrons3(points, {
  spacingM: 0.9, flowM, maxAheadM: 8, fadeFarM: 2, fadeNearM: 1, fadeGoalM: 0.6, minAheadM: 0.5,
});

test("flat 3d flow equals the 2d flow", () => {
  const path2: Vec2[] = [[0, 0], [5, 0], [5, 5]];
  const z = 2.5;
  const path3: Vec3[] = path2.map(([x, y]) => [x, y, z]);
  for (const m of [0, 0.35, 1.85]) {
    const a = flow(path2, m);
    const b = flow3(path3, m);
    assert.equal(b.length, a.length);
    for (let i = 0; i < a.length; i++) {
      assert.equal(b[i].id, a[i].id);
      near(b[i].alpha, a[i].alpha, `alpha ${i}`);
      near(b[i].position[0], a[i].position[0], `x ${i}`);
      near(b[i].position[1], a[i].position[1], `y ${i}`);
      near(b[i].position[2], z, `z ${i}`);
      near(b[i].direction[0], a[i].direction[0], `dx ${i}`);
      near(b[i].direction[1], a[i].direction[1], `dy ${i}`);
      near(b[i].direction[2], 0, `dz ${i}`);
    }
  }
  assert.deepEqual(flow3(null, 0), []);
});

test("chevrons climb with the stairs", () => {
  const stairs: Vec3[] = [[0, 0, 0], [0, 4, 3], [2, 4, 3], [2, 0, 6]];
  const r = flow3(stairs, 0.25);
  assert.ok(r.length >= 4);
  for (const c of r) {
    const len = Math.hypot(c.direction[0], c.direction[1], c.direction[2]);
    near(len, 1, "arah bersatuan 1");
  }
  // Jarak antar panah diukur sepanjang garis 3D, bukan 2D mendatar.
  const firstFlight = r.filter((c) => c.position[0] < 0.01 && c.position[2] > 0.1 && c.position[2] < 2.9);
  assert.ok(firstFlight.length >= 2);
  for (const c of firstFlight) {
    assert.ok(c.direction[2] > 0.5, `naik di ruas miring: ${c.direction[2]}`);
  }
  const d3 = Math.hypot(
    firstFlight[0].position[0] - firstFlight[1].position[0],
    firstFlight[0].position[1] - firstFlight[1].position[1],
    firstFlight[0].position[2] - firstFlight[1].position[2],
  );
  near(d3, 0.9, "spasi 3D");
});
