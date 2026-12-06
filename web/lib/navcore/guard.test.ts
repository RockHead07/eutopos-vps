// Port tes spike WebXR (web/spike-webxr/lib.test.mjs), nama tes sama.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { headingDeg, xrForward, yawDiffDeg, type Alignment, type Quat, type Vec3 } from "./frame.ts";
import {
  correctionIntervalMs, createJumpGuard, exceedsDeadband, fixQuality, median, strongestFrameAgrees,
} from "./guard.ts";

function close(actual: readonly number[], expected: readonly number[]) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${value} ≈ ${expected[i]}`));
}

const fix = (yawDeg: number, translation: Vec3): Alignment => ({ yawDeg, translation });
const at = (x: number, yawDeg: number) => ({ camPosXr: [x, 0, 0] as Vec3, camYawDeg: yawDeg });

test("guardAcceptsTheFirstFixAsProvisionalWithoutPrior", () => {
  const guard = createJumpGuard();
  const r = guard.evaluate({ proposed: fix(10, [1, 0, 2]), ...at(0, 0), inliers: 300 });
  assert.equal(r.decision, "accepted");
  assert.equal(r.trust, "provisional");
  close([r.applied!.yawDeg, ...r.applied!.translation], [10, 1, 0, 2]);
  assert.equal(guard.prior([0, 0, 0]), null);
});

test("guardRejectsAnAmbiguousFirstFix", () => {
  const guard = createJumpGuard();
  const r = guard.evaluate({ proposed: fix(10, [1, 0, 2]), ...at(0, 0), inliers: 300, ambiguous: true });
  assert.equal(r.decision, "rejected");
  assert.equal(r.reason, "ambiguous");
  assert.equal(r.applied, null);
});

test("guardAveragesAgreeingFixesFromSeparatedViewsAndThenOffersAPrior", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(10, [0, 0, 0]), ...at(0, 0), inliers: 100 });
  const r = guard.evaluate({ proposed: fix(12, [0.2, 0, 0]), ...at(0, 45), inliers: 100 });
  assert.equal(r.decision, "accepted");
  assert.equal(r.trust, "corroborated");
  // Bobot lama meluruh 0,5: rata-rata (0,5*10 + 12)/1,5 dan (0,5*0 + 0,2)/1,5.
  assert.ok(Math.abs(r.applied!.yawDeg - 34 / 3) < 0.01, String(r.applied!.yawDeg));
  close(r.applied!.translation, [0.2 / 1.5, 0, 0]);
  const prior = guard.prior([0, 0, 0]);
  assert.equal(prior!.radiusM, 20);
  close([prior!.x, prior!.y], [0.2 / 1.5, 0]);
});

test("guardKeepsTheAnchorWhenALiftAliasJumpsFourMetres", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 });
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 60), inliers: 300 });
  const alias = guard.evaluate({ proposed: fix(0, [3.8, 0, 0]), ...at(0, 0), inliers: 250 });
  assert.equal(alias.decision, "candidate");
  close(alias.applied!.translation, [0, 0, 0]);
  assert.ok(Math.abs(alias.jumpM - 3.8) < 1e-9);
  // Alias yang sama dari sudut pandang yang sama tidak menambah dukungan.
  assert.equal(guard.evaluate({ proposed: fix(0, [3.8, 0, 0]), ...at(0, 0), inliers: 250 }).decision, "candidate");
});

test("guardSwitchesAnchorOnlyAfterEnoughSeparatedChallengerSupport", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 });
  assert.equal(guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 0), inliers: 300 }).decision, "candidate");
  const r = guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(2, 0), inliers: 300 });
  assert.equal(r.decision, "confirmed");
  close(r.applied!.translation, [5, 0, 0]);
});

test("guardTrustsAViewDiverseMultiFrameConsensusImmediately", () => {
  const guard = createJumpGuard();
  const r = guard.evaluateMulti({ proposed: fix(3, [1, 0, 1]), ...at(0, 0), inliers: 400, framesAgreeing: 3, viewDiverse: true });
  assert.equal(r.decision, "accepted");
  assert.equal(r.trust, "trusted");
  assert.ok(guard.prior([0, 0, 0]));
  const narrow = createJumpGuard().evaluateMulti({ proposed: fix(3, [1, 0, 1]), ...at(0, 0), inliers: 400, framesAgreeing: 2, viewDiverse: false });
  assert.equal(narrow.trust, "provisional");
});

test("fixQualityRejectsWeakFixesAndImplausibleCameraHeight", () => {
  assert.deepEqual(fixQuality({ inliers: 350, cameraHeightM: 1.55 }), { ok: true, reason: null });
  assert.equal(fixQuality({ inliers: 150, cameraHeightM: 1.55 }).ok, true);
  assert.equal(fixQuality({ inliers: 90, cameraHeightM: 1.55 }).reason, "inlier_rendah");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 0.75 }).reason, "tinggi_tidak_wajar");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 2.3 }).reason, "tinggi_tidak_wajar");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 1.2, referenceHeightM: 1.55 }).reason, "tinggi_menyimpang");
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: 1.4, referenceHeightM: 1.55 }).ok, true);
  assert.equal(fixQuality({ inliers: 350, cameraHeightM: Number.NaN }).reason, "tinggi_tidak_wajar");
});

test("medianOfAcceptedHeights", () => {
  assert.equal(median([]), null);
  assert.equal(median([1.6, 1.5, 1.55]), 1.55);
  assert.equal(median([1.4, 1.6]), 1.5);
});

test("strongestFrameMustAgreeWithTheMultiConsensus", () => {
  const consensus: Alignment = { yawDeg: 0, translation: [0, 0, 0] };
  const frame = (inliers: number, x: number | null) =>
    ({ inliers, alignment: x === null ? null : { yawDeg: 0, translation: [x, 0, 0] as Vec3 }, camPosXr: [0, 0, 0] as Vec3 });
  assert.equal(strongestFrameAgrees([frame(212, 0), frame(246, 0.2), frame(355, 6)], consensus), false);
  assert.equal(strongestFrameAgrees([frame(392, 0), frame(332, 0.1), frame(104, 6)], consensus), true);
  assert.equal(strongestFrameAgrees([frame(500, null), frame(300, 0)], consensus), true);
});

test("guardCapsRequiredChallengerSupportAtThree", () => {
  const guard = createJumpGuard();
  for (let i = 0; i < 6; i++) guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(2 * i, 0), inliers: 300 });
  const first = guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 90), inliers: 300 });
  assert.equal(first.support, 6);
  assert.equal(first.required, 3);
  assert.equal(first.decision, "candidate");
});

// Spec native penyelarasan stabil 4.2: sepakat tetapi dari sudut yang sama tetap kandidat (alasan same_view).
// Menggantikan jalan pintas "3 fix berturut-turut" yang meloloskan lompatan salah 3,9 m di pilar dekat Lift.
test("guardHoldsAChallengerSeenOnlyFromOneView", () => {
  const guard = createJumpGuard();
  guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 });
  assert.equal(guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 0), inliers: 300 }).decision, "candidate");
  for (let i = 0; i < 2; i++) {
    const r = guard.evaluate({ proposed: fix(0, [5, 0, 0]), ...at(0, 0), inliers: 300 });
    assert.equal(r.decision, "candidate");
    assert.equal(r.reason, "same_view");
    close(r.applied!.translation, [0, 0, 0]);
  }
});

type FieldFix = {
  time: string; mode: "single" | "multi"; proposed: Alignment; camPosXr: Vec3; rotation: Quat; inliers: number;
  ambiguous?: boolean; outsidePrior?: boolean; framesAgreeing?: number; viewDiverse?: boolean; loggedDecision: string;
};

test("fieldReplay2237KeepsTheStrongAnchorAtTheLiftPillar", () => {
  const { fixes } = JSON.parse(readFileSync(new URL("./fixtures/field-2026-12-05-2237.json", import.meta.url), "utf8")) as
    { fixes: FieldFix[] };
  const guard = createJumpGuard();
  const results = fixes.map((f) => {
    const input = { proposed: f.proposed, camPosXr: f.camPosXr, camYawDeg: headingDeg(xrForward(f.rotation)), inliers: f.inliers };
    return f.mode === "multi"
      ? guard.evaluateMulti({ ...input, framesAgreeing: f.framesAgreeing, viewDiverse: f.viewDiverse })
      : guard.evaluate({ ...input, ambiguous: f.ambiguous, outsidePrior: f.outsidePrior });
  });
  assert.ok(results.every((r) => r.decision !== "confirmed"), results.map((r) => r.decision).join(","));
  assert.ok(results.some((r) => r.reason === "same_view"));
  const first = results[0].applied!;
  const last = results[results.length - 1].applied!;
  assert.ok(yawDiffDeg(last.yawDeg, first.yawDeg) <= 2);
  assert.ok(Math.abs(last.translation[0] - first.translation[0]) <= 0.3);
  assert.ok(Math.abs(last.translation[2] - first.translation[2]) <= 0.3);
});

test("guardCountsAgreeingFixesEvenFromTheSameView", () => {
  const guard = createJumpGuard();
  assert.equal(guard.evaluate({ proposed: fix(0, [0, 0, 0]), ...at(0, 0), inliers: 300 }).fixes, 1);
  const r = guard.evaluate({ proposed: fix(1, [0.2, 0, 0]), ...at(0, 0), inliers: 300 });
  assert.equal(r.trust, "provisional");
  assert.equal(r.fixes, 2);
});

test("guardCountsEveryAgreeingFrameOfANarrowMultiBatch", () => {
  const r = createJumpGuard().evaluateMulti({ proposed: fix(3, [1, 0, 1]), ...at(0, 0), inliers: 400, framesAgreeing: 3, viewDiverse: false });
  assert.equal(r.trust, "provisional");
  assert.equal(r.fixes, 3);
});

test("deadbandIgnoresCorrectionsUnderTenCentimetresAndOneDegree", () => {
  const shown: Alignment = { yawDeg: 10, translation: [0, 0, 0] };
  assert.equal(exceedsDeadband(shown, { yawDeg: 10.5, translation: [0.05, 0, 0.05] }, [0, 0, 0]), false);
  assert.equal(exceedsDeadband(shown, { yawDeg: 10, translation: [0.12, 0, 0] }, [0, 0, 0]), true);
  assert.equal(exceedsDeadband(shown, { yawDeg: 11.5, translation: [0, 0, 0] }, [0, 0, 0]), true);
  // Yaw kecil di kamera yang jauh dari asal sesi tetap terasa sebagai geseran posisi.
  assert.equal(exceedsDeadband(shown, { yawDeg: 10.9, translation: [0, 0, 0] }, [10, 0, 0]), true);
});

test("correctionIntervalSlowsDownOnlyOnceTheAnchorIsStable", () => {
  assert.equal(correctionIntervalMs(null), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 2 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 3 }), 15000);
  assert.equal(correctionIntervalMs({ decision: "confirmed", fixes: 5 }), 15000);
  assert.equal(correctionIntervalMs({ decision: "candidate", fixes: 9 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "rejected", fixes: 9 }), 3000);
});

test("correctionIntervalStaysFastAfterABigCorrection", () => {
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.84 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.31 }), 3000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.3 }), 15000);
  assert.equal(correctionIntervalMs({ decision: "accepted", fixes: 4, jumpM: 0.13 }), 15000);
});
