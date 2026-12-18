import assert from "node:assert/strict";
import { test } from "node:test";
import type { Vec3 } from "./frame.ts";
import { appendPath3, markStairsBroken, pathHeightAt, remainingStairPoints, resumeStairs, stairPath, startStairs, stepStairs, type StairPath, type StairState, type StairStep } from "./stairs.ts";

// Tangga buatan berbentuk U dengan kedua ruas berjarak 2 m.
const U_STAIRS: Vec3[] = [[0, 0, 0], [0, 4, 2], [2, 4, 2], [2, 0, 4]];

function pointAlong(path: StairPath, s: number): Vec3 {
  const clamped = Math.max(0, Math.min(path.totalM, s));
  for (let i = 0; i < path.points.length - 1; i++) {
    const a = path.at[i], b = path.at[i + 1];
    if (clamped <= b || i === path.points.length - 2) {
      const len = b - a;
      const t = len > 1e-12 ? (clamped - a) / len : 0;
      const p = path.points[i], q = path.points[i + 1];
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
    }
  }
  return [...path.points[0]];
}

// Pembantu menyusuri garis: 10 langkah per detik, kecepatan 0,5 m/s.
function walk(
  path: StairPath,
  opts: { fromS?: number; toS?: number; zDriftEndM?: number; startMs?: number; state?: StairState } = {},
): { steps: StairStep[]; state: StairState; lastMs: number; lastFoot: Vec3 } {
  const fromS = opts.fromS ?? 0;
  const toS = opts.toS ?? path.totalM;
  const dir = toS >= fromS ? 1 : -1;
  const total = Math.abs(toS - fromS);
  const ds = 0.05; // 0,5 m/s * 0,1 s
  const count = Math.max(1, Math.round(total / ds));
  let state = opts.state ?? startStairs();
  let now = opts.startMs ?? 0;
  let lastFoot: Vec3 = pointAlong(path, fromS);
  const steps: StairStep[] = [];
  for (let i = 0; i <= count; i++) {
    const frac = i / count;
    const s = fromS + dir * total * frac;
    const base = pointAlong(path, s);
    const drift = (opts.zDriftEndM ?? 0) * frac;
    lastFoot = [base[0], base[1], base[2] + drift];
    const step = stepStairs(path, state, lastFoot, now);
    steps.push(step);
    state = step.state;
    if (step.event) break;
    now += 100;
  }
  return { steps, state, lastMs: now, lastFoot };
}

test("walking up arrives at the top", () => {
  const path = stairPath(U_STAIRS);
  const { steps, state } = walk(path);
  const arrived = steps.filter(s => s.event === "arrived");
  assert.equal(arrived.length, 1);
  assert.ok(path.totalM - state.s <= 1 + 1e-9);
  assert.ok(path.totalM - state.s >= 0.9);
});

test("the neighbouring flight never captures progress", () => {
  const path = stairPath(U_STAIRS);
  let state = startStairs();
  state = stepStairs(path, state, pointAlong(path, 1), 100).state;
  assert.ok(Math.abs(state.s - 1) < 1e-6);
  const jump = stepStairs(path, state, pointAlong(path, 9), 200);
  assert.ok(jump.state.s <= 4 + 1e-9);
});

test("a landing corrects the height", () => {
  const path = stairPath(U_STAIRS);
  const startLanding = path.at[1];
  const midStart = startLanding + 0.35;
  let state = startStairs();
  let t = 0;
  // Jalan sampai sebelum bordes tanpa galat, lalu masuk bordes dengan galat +0,3 m.
  for (let s = 0; s < startLanding; s += 0.25) {
    state = stepStairs(path, state, pointAlong(path, s), t).state;
    t += 200;
  }
  const atMid = pointAlong(path, midStart);
  const errFoot: Vec3 = [atMid[0], atMid[1], atMid[2] + 0.3];
  const before = stepStairs(path, state, errFoot, t);
  assert.equal(before.state.offsetZ, 0);
  state = before.state;
  for (let dt = 100; dt <= 400; dt += 100) {
    const mid = stepStairs(path, state, errFoot, t + dt);
    assert.equal(mid.state.offsetZ, 0);
    state = mid.state;
  }
  const after = stepStairs(path, state, errFoot, t + 500);
  assert.equal(after.event, null);
  assert.ok(Math.abs(after.state.offsetZ - (-0.3)) <= 0.02);
});

test("an offset above one metre is lost", () => {
  const path = stairPath(U_STAIRS);
  const mid = pointAlong(path, path.at[1] + 0.5);
  let state = startStairs();
  let t = 0;
  for (let s = 0; s <= path.at[1]; s += 0.5) {
    state = stepStairs(path, state, pointAlong(path, s), t).state;
    t += 100;
  }
  const bad: Vec3 = [mid[0], mid[1], mid[2] + 1.1];
  let step: StairStep = { state, event: null };
  for (let dt = 0; dt <= 600; dt += 100) {
    step = stepStairs(path, step.state, bad, t + dt);
    if (step.event) break;
  }
  assert.equal(step.event, "lost");
  assert.equal(step.reason, "height");
});

test("leaving the stairs is lost after two seconds", () => {
  const path = stairPath(U_STAIRS);
  let state = stepStairs(path, startStairs(), pointAlong(path, 1), 0).state;
  const near = pointAlong(path, 1);
  const far: Vec3 = [near[0] - 2.6, near[1], near[2]];
  // Keluar 1,5 s lalu kembali ke garis mengulang hitungan.
  state = stepStairs(path, state, far, 100).state;
  state = stepStairs(path, state, far, 1600).state;
  state = stepStairs(path, state, near, 1700).state;
  assert.equal(state.offSinceMs, null);

  // Keluar 1,9 s: belum hilang.
  let step = stepStairs(path, state, far, 2000);
  assert.equal(step.event, null);
  step = stepStairs(path, step.state, far, 3900);
  assert.equal(step.event, null);
  // Setelah 2,0 s: hilang off_path.
  step = stepStairs(path, step.state, far, 4000);
  assert.equal(step.event, "lost");
  assert.equal(step.reason, "off_path");
});

test("turning back restores the first floor", () => {
  const path = stairPath(U_STAIRS);
  // Berdiri di awal tanpa pernah maju lebih dari 2 m: tidak ada peristiwa.
  const stay = walk(path, { fromS: 0, toS: 1.5 });
  assert.equal(stay.steps.some(s => s.event !== null), false);
  const backEarly = walk(path, { fromS: 1.5, toS: 0, state: stay.state, startMs: stay.lastMs + 100 });
  assert.equal(backEarly.steps.some(s => s.event !== null), false);

  // Maju 3 m lalu mundur ke awal: tepat satu returned.
  const forward = walk(path, { fromS: 0, toS: 3 });
  assert.equal(forward.steps.some(s => s.event !== null), false);
  const back = walk(path, { fromS: 3, toS: 0, state: forward.state, startMs: forward.lastMs + 100 });
  const returned = back.steps.filter(s => s.event === "returned");
  assert.equal(returned.length, 1);
});

test("arrival settles on the line, not on the floor", () => {
  const path = stairPath(U_STAIRS);
  const { steps, state, lastFoot } = walk(path, { zDriftEndM: 0.4 });
  const last = steps[steps.length - 1];
  assert.equal(last.event, "arrived");
  const expectedZ = pathHeightAt(path, state.s);
  assert.ok(Math.abs(lastFoot[2] + state.offsetZ - expectedZ) < 1e-6);
  assert.ok(Math.abs(expectedZ - 4) > 0.2);
});

test("stairs without a landing still arrive", () => {
  const straight = stairPath([[0, 0, 0], [0, 6, 3]]);
  const { steps } = walk(straight);
  assert.equal(steps[steps.length - 1].event, "arrived");
});

test("a short break resumes, a long jump does not", () => {
  const path = stairPath(U_STAIRS);
  let state = stepStairs(path, startStairs(), pointAlong(path, 2), 0).state;
  const landing = pointAlong(path, path.at[1] + 0.5);
  state = stepStairs(path, state, pointAlong(path, path.at[1]), 100).state;
  state = stepStairs(path, state, landing, 200).state;
  const resumed = resumeStairs(state, [0, 0, 0], [0.9, 0, 0]);
  assert.ok(resumed);
  assert.equal(resumed.s, state.s);
  assert.equal(resumed.broken, true);
  assert.equal(resumed.flat, null);
  assert.equal(resumed.offSinceMs, null);

  assert.equal(resumeStairs(state, [0, 0, 0], [1.1, 0, 0]), null);
});

test("after a break the floor never changes by itself", () => {
  const path = stairPath(U_STAIRS);
  const half = walk(path, { fromS: 0, toS: 3 });
  const resumed = resumeStairs(half.state, half.lastFoot, [half.lastFoot[0] + 0.2, half.lastFoot[1], half.lastFoot[2]]);
  assert.ok(resumed);

  const up = walk(path, { fromS: 3, toS: path.totalM, state: resumed, startMs: half.lastMs + 100 });
  assert.equal(up.steps[up.steps.length - 1].event, "confirm");

  const down = walk(path, { fromS: 3, toS: 0, state: resumed, startMs: half.lastMs + 100 });
  assert.equal(down.steps[down.steps.length - 1].event, "confirm");
});

test("a break on the landing restarts the half second", () => {
  const path = stairPath(U_STAIRS);
  let state = startStairs();
  let t = 0;
  for (let s = 0; s <= path.at[1]; s += 0.5) {
    state = stepStairs(path, state, pointAlong(path, s), t).state;
    t += 100;
  }
  const mid = pointAlong(path, path.at[1] + 0.5);
  const foot: Vec3 = [mid[0], mid[1], mid[2] + 0.3];
  state = stepStairs(path, state, foot, t).state;
  state = stepStairs(path, state, foot, t + 300).state;
  assert.equal(state.offsetZ, 0);

  const resumed = resumeStairs(state, foot, [foot[0] + 0.1, foot[1], foot[2]]);
  assert.ok(resumed);
  // 300 ms setelah pulih belum 0,5 s baru, jadi offsetZ masih 0.
  const s1 = stepStairs(path, resumed, foot, t + 400);
  const s2 = stepStairs(path, s1.state, foot, t + 700);
  assert.equal(s2.state.offsetZ, 0);
  // 500 ms setelah pulih baru mengoreksi.
  const s3 = stepStairs(path, s2.state, foot, t + 900);
  assert.ok(Math.abs(s3.state.offsetZ - (-0.3)) <= 0.02);
});

test("state is never mutated", () => {
  const path = stairPath(U_STAIRS);
  const initial = Object.freeze(startStairs());
  const step1 = stepStairs(path, initial, pointAlong(path, 0.5), 0);
  assert.notEqual(step1.state, initial);

  const landing = pointAlong(path, path.at[1] + 0.5);
  let state = startStairs();
  for (let s = 0; s <= path.at[1]; s += 0.5) state = stepStairs(path, state, pointAlong(path, s), s * 100).state;
  const sFlat = stepStairs(path, state, landing, 5000).state;
  if (sFlat.flat) {
    Object.freeze(sFlat.flat.errors);
    Object.freeze(sFlat.flat);
  }
  Object.freeze(sFlat);
  const next = stepStairs(path, sFlat, landing, 5100);
  assert.ok(next.state.flat);
  const resumed = resumeStairs(sFlat, landing, landing);
  assert.ok(resumed);
});

test("remainingStairPoints slices from current progress and joins next walk", () => {
  const path = stairPath(U_STAIRS);
  const rem = remainingStairPoints(path, path.at[1] + 1);
  assert.equal(rem.length, 3);
  assert.ok(Math.abs(rem[0][0] - 1) < 1e-6 && Math.abs(rem[0][1] - 4) < 1e-6 && Math.abs(rem[0][2] - 2) < 1e-6);
  assert.deepEqual(rem[1], [2, 4, 2]);
  assert.deepEqual(rem[2], [2, 0, 4]);

  const joined = appendPath3(rem, [[2, 0, 4], [5, 0, 4]]);
  assert.equal(joined.length, 4);
  assert.deepEqual(joined[3], [5, 0, 4]);
});

test("a break before climbing prevents automatic floor switch", () => {
  const path = stairPath(U_STAIRS);
  const frozen = Object.freeze(startStairs());
  const broken = markStairsBroken(frozen);
  assert.equal(broken.broken, true);
  assert.equal(broken.flat, null);
  assert.equal(broken.offSinceMs, null);
  const up = walk(path, { state: broken });
  assert.equal(up.steps[up.steps.length - 1].event, "confirm");
});
