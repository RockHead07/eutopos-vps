// Bangku replay: memutar ulang log lapangan lewat aturan kualitas dan penjaga yang sama dengan sesi /nav/.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { headingDeg, xrForward, type Alignment, type Quat, type Vec3 } from "./frame.ts";
import { normalizeLog, replaySession, type ReplayEvent, type ReplayFix } from "./replay.ts";

const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
test("fieldFixturesStartAtTheAnonymousEpoch", () => {
  const firstTimes = [
    load("field-2026-12-05-2201.json").entries[0].time,
    load("field-2026-12-05-2237.json").fixes[0].time,
  ];
  const epoch = "2000-01-01T00:00:00.000Z";
  assert.deepEqual(firstTimes, [epoch, epoch]);
});

const rot: Quat = [0, 0, 0, 1];
const nav = (over: Record<string, unknown>) => ({
  time: "2000-01-01T00:00:00.000Z", mode: "single", status: "ok", inliers: 300, latencyMs: 500,
  proposed: { yawDeg: 0, translation: [0, 0, 0] }, pose: { position: [0, 0, 0], rotation: rot },
  quality: { heightM: 1.5 }, ...over,
});

test("normalizesNavAndSpikeEntries", () => {
  const events = normalizeLog([
    nav({}),
    nav({ mode: "multi", pose: undefined, poses: [{ position: [9, 9, 9], rotation: rot }, { position: [1, 0, 2], rotation: rot }],
      framesAgreeing: 3, viewDiverse: true, strongestAgrees: true }),
    { time: "2000-01-01T00:00:02.000Z", mode: "tracking", status: "tracking_hilang" },
    { time: "2000-01-01T00:00:03.000Z", mode: "tracking", status: "loncatan_pose_dicatat" },
  ]);
  assert.equal(events.length, 3);
  const single = events[0] as ReplayFix;
  assert.equal(single.mode, "single");
  assert.equal(single.camYawDeg, headingDeg(xrForward(rot)));
  assert.equal(single.heightM, 1.5);
  const multi = events[1] as ReplayFix;
  assert.deepEqual(multi.camPosXr, [1, 0, 2]);
  assert.equal(multi.framesAgreeing, 3);
  assert.equal(events[2].mode, "reset");
});

test("normalizesSpikeEntriesWithoutQuality", () => {
  const [fix] = normalizeLog([nav({ quality: undefined })]) as ReplayFix[];
  assert.equal(fix.heightM, null);
});

test("replayReproducesLoggedDecisionsOf2201", () => {
  const events = normalizeLog(load("field-2026-12-05-2201.json").entries);
  const { decisions } = replaySession(events);
  const fixes = events.filter((e): e is ReplayFix => e.mode !== "reset");
  const logged = fixes.map((f) => f.loggedDecision);
  assert.ok(logged.filter(Boolean).length >= 3);
  fixes.forEach((f, i) => {
    if (f.loggedDecision) assert.equal(decisions[i], f.loggedDecision, `${i} ${f.mode}`);
    // Fix yang di sesi berhenti sebelum penjaga (gagal, kualitas) juga tidak boleh sampai ke penjaga di replay.
    else assert.equal(decisions[i], null, `${i} ${f.mode} ${f.status} ${f.inliers}`);
  });
});

test("replayRejectsAMultiWhoseStrongestFrameDisagrees", () => {
  const { decisions } = replaySession(normalizeLog([
    nav({ mode: "multi", pose: undefined, poses: [{ position: [0, 0, 0], rotation: rot }], framesAgreeing: 3,
      viewDiverse: true, strongestAgrees: false }),
  ]));
  assert.deepEqual(decisions, [null]);
});

test("replayRejectsAHeightFarFromTheAcceptedMedian", () => {
  const at = (s: number, heightM: number) => nav({
    time: `2000-01-01T00:00:0${s}.000Z`, pose: { position: [s * 2, 0, 0], rotation: rot }, quality: { heightM },
  });
  const { decisions } = replaySession(normalizeLog([at(0, 1.5), at(1, 1.5), at(2, 1.5), at(3, 1.9)]));
  assert.equal(decisions[2], "accepted");
  assert.equal(decisions[3], null);
});

type FieldFix = {
  time: string; mode: "single" | "multi"; proposed: Alignment; camPosXr: Vec3; rotation: Quat; inliers: number;
  ambiguous?: boolean; outsidePrior?: boolean; framesAgreeing?: number; viewDiverse?: boolean;
};

test("replayOf2237HasNoConfirmedJump", () => {
  const fixes = (load("field-2026-12-05-2237.json").fixes as FieldFix[]).map((f): ReplayFix => ({
    tMs: Date.parse(f.time), mode: f.mode, status: "ok", inliers: f.inliers, latencyMs: 0, heightM: null,
    proposed: f.proposed, camPosXr: f.camPosXr, camYawDeg: headingDeg(xrForward(f.rotation)),
    ambiguous: !!f.ambiguous, outsidePrior: !!f.outsidePrior, framesAgreeing: f.framesAgreeing ?? 0,
    viewDiverse: !!f.viewDiverse, strongestAgrees: null, loggedDecision: null,
  }));
  const { metrics } = replaySession(fixes);
  assert.equal(metrics.confirmedJumps, 0);
  assert.equal(metrics.anchorSwitches, 0);
});

test("resetClearsTheAnchor", () => {
  const events: ReplayEvent[] = normalizeLog([
    nav({ time: "2000-01-01T00:00:00.000Z" }),
    nav({ time: "2000-01-01T00:00:03.000Z", pose: { position: [2, 0, 0], rotation: rot } }),
    { time: "2000-01-01T00:00:04.000Z", mode: "tracking", status: "reset_ruang_referensi" },
    nav({ time: "2000-01-01T00:00:06.000Z", proposed: { yawDeg: 0, translation: [5, 0, 0] } }),
  ]);
  const { decisions, metrics } = replaySession(events);
  assert.equal(decisions[decisions.length - 1], "accepted");
  assert.equal(metrics.fixes, 3);
  assert.ok(Math.abs(metrics.firstPinS! - 0.5) < 1e-9);
});

test("replay rejects gated fixes before the guard", () => {
  const result = replaySession(normalizeLog([nav({ gate: "lantai_lain" })]));
  assert.deepEqual(result.decisions, [null]);
  assert.equal(result.metrics.rejected, 1);
});

test("floor changes reset the replay guard", () => {
  const events = normalizeLog([nav({}), nav({ mode: "lantai" }), nav({ proposed: { yawDeg: 0, translation: [20, 0, 0] } })]);
  assert.equal(events[1].mode, "reset");
  assert.deepEqual(replaySession(events).decisions, ["accepted", "accepted"]);
});

test("replay treats a transfer as a new anchor", () => {
  const transfer = nav({ mode: "pindah", proposed: { yawDeg: 0, translation: [10, 4, 0] } });
  const after = replaySession(normalizeLog([nav({}), transfer, nav({})]));
  assert.deepEqual(after.decisions, ["accepted", "candidate"]);
  assert.equal(after.metrics.fixes, 2);
  assert.deepEqual(replaySession(normalizeLog([transfer, nav({ mode: "pindah", proposed: null }), nav({})])).decisions, ["accepted"]);
});

const heightsAt = (hs: number[], start = 0) => hs.map((h, i) => nav({
  time: `2000-01-01T00:00:${String(start + i).padStart(2, "0")}.000Z`,
  pose: { position: [(start + i) * 2, 0, 0], rotation: rot },
  quality: { heightM: h },
}));

test("replay does not carry the height reference across a transfer", () => {
  const transfer = nav({ time: "2000-01-01T00:00:10.000Z", mode: "pindah", proposed: { yawDeg: 0, translation: [0, 0, 0] } });
  const { decisions } = replaySession(normalizeLog([...heightsAt([1.14, 1.13, 1.15]), transfer, ...heightsAt([1.5, 1.52, 1.51], 11)]));
  assert.deepEqual(decisions.slice(0, 3), ["accepted", "accepted", "accepted"]);
  assert.ok(decisions.slice(3).every((d) => d !== null));
});

test("replay reseeds the reference after three consistent deviations", () => {
  const { decisions } = replaySession(normalizeLog(heightsAt([1.14, 1.13, 1.15, 1.5, 1.52, 1.51, 1.5, 1.52])));
  assert.deepEqual(decisions.slice(3, 6), [null, null, null]);
  assert.equal(decisions[6], "accepted");
  assert.equal(decisions[7], "accepted");
});

test("a reseeded reference does not bypass the jump guard", () => {
  const jump = nav({ time: "2000-01-01T00:00:07.000Z", pose: { position: [14, 0, 0], rotation: rot },
    quality: { heightM: 1.5 }, proposed: { yawDeg: 0, translation: [20, 0, 0] } });
  const { decisions } = replaySession(normalizeLog([...heightsAt([1.14, 1.13, 1.15, 1.5, 1.52, 1.51, 1.5]), jump]));
  assert.notEqual(decisions[7], "accepted");
});

test("replay never reseeds from implausible heights", () => {
  const { decisions } = replaySession(normalizeLog(heightsAt([1.5, 1.5, 1.5, 0.8, 0.8, 0.8, 0.8, 1.5])));
  assert.deepEqual(decisions.slice(3, 7), [null, null, null, null]);
  assert.equal(decisions[7], "accepted");
});
