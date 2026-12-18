// Bangku replay log lapangan: memutar ulang fix yang tercatat lewat aturan kualitas dan penjaga yang sama dengan sesi
// /nav/ (qualityOf, rememberHeight, strongestFrameAgrees, evaluate/evaluateMulti), supaya parameter bisa disetel dan
// regresi terlihat tanpa HP. Menerima format log spike (web/spike-webxr) dan /nav/.
import { headingDeg, xrForward, type Alignment, type Quat, type Vec3 } from "./frame.ts";
import { createJumpGuard, exceedsDeadband, fixQuality, GUARD_DEFAULTS, QUALITY } from "./guard.ts";
import { createHeightRef } from "./heightRef.ts";

export type ReplayFix = {
  tMs: number; mode: "single" | "multi"; status: string; inliers: number | null; latencyMs: number | null;
  heightM: number | null; proposed: Alignment | null; camPosXr: Vec3; camYawDeg: number | null; ambiguous: boolean;
  outsidePrior: boolean; framesAgreeing: number; viewDiverse: boolean; strongestAgrees: boolean | null;
  loggedDecision: string | null; gated?: boolean;
};
export type ReplayEvent = ReplayFix | { tMs: number; mode: "reset" }
  | { tMs: number; mode: "pindah"; proposed: Alignment; pose: Pose };
export type ReplayMetrics = {
  fixes: number; accepted: number; held: number; rejected: number; firstPinS: number | null;
  confirmedJumps: number; anchorSwitches: number; contentMoves: number;
};

// Sama dengan sesi: pergantian lantai, tracking hilang, atau reset ruang referensi yang mengosongkan penjaga.
const RESETS = new Set(["tracking_hilang", "reset_ruang_referensi"]);
const JUMP_M = 3;

type Pose = { position: Vec3; rotation: Quat };
const obj = (v: unknown) => (v && typeof v === "object" ? v as Record<string, unknown> : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function normalizeLog(entries: readonly Record<string, unknown>[]): ReplayEvent[] {
  const events: ReplayEvent[] = [];
  for (const e of entries) {
    const tMs = Date.parse(String(e.time));
    if (!Number.isFinite(tMs)) continue;
    if (e.mode === "pindah") {
      const proposed = obj(e.proposed) as Alignment | null, pose = obj(e.pose) as Pose | null;
      events.push(proposed && pose?.position && pose.rotation
        ? { tMs, mode: "pindah", proposed, pose } : { tMs, mode: "reset" });
      continue;
    }
    if (e.mode === "lantai" || (e.mode === "tracking" && RESETS.has(String(e.status)))) {
      events.push({ tMs, mode: "reset" });
      continue;
    }
    if (e.mode !== "single" && e.mode !== "multi") continue;
    const poses = Array.isArray(e.poses) ? e.poses as Pose[] : null;
    const pose = e.mode === "multi" && poses?.length ? poses[poses.length - 1] : obj(e.pose) as Pose | null;
    if (!pose?.position || !pose.rotation) continue;
    events.push({
      tMs, mode: e.mode, gated: typeof e.gate === "string", status: String(e.status ?? ""), inliers: num(e.inliers), latencyMs: num(e.latencyMs),
      heightM: num(obj(e.quality)?.heightM), proposed: (obj(e.proposed) as Alignment | null) ?? null,
      camPosXr: pose.position, camYawDeg: headingDeg(xrForward(pose.rotation)),
      ambiguous: e.ambiguous === true, outsidePrior: e.outsidePrior === true,
      framesAgreeing: num(e.framesAgreeing) ?? 0, viewDiverse: e.viewDiverse === true,
      strongestAgrees: typeof e.strongestAgrees === "boolean" ? e.strongestAgrees : null,
      loggedDecision: (obj(e.guard)?.decision as string | undefined) ?? null,
    });
  }
  return events;
}

/** decisions sejajar dengan fix (reset tidak dihitung); null = tidak sampai ke penjaga (gagal, kualitas, konsensus). */
export function replaySession(
  events: readonly ReplayEvent[],
  options: { guard?: Partial<typeof GUARD_DEFAULTS>; quality?: Partial<typeof QUALITY> } = {},
): { metrics: ReplayMetrics; decisions: (string | null)[] } {
  const quality = { ...QUALITY, ...options.quality };
  let guard = createJumpGuard(options.guard);
  const heights = createHeightRef();
  let shown: Alignment | null = null;
  const decisions: (string | null)[] = [];
  const m: ReplayMetrics = {
    fixes: 0, accepted: 0, held: 0, rejected: 0, firstPinS: null, confirmedJumps: 0, anchorSwitches: 0, contentMoves: 0,
  };
  const firstMs = events.find((e) => e.mode === "single" || e.mode === "multi")?.tMs ?? 0;
  for (const e of events) {
    if (e.mode === "reset") {
      guard = createJumpGuard(options.guard);
      heights.reset();
      shown = null;
      continue;
    }
    if (e.mode === "pindah") {
      guard.reset();
      heights.reset();
      guard.evaluate({ proposed: e.proposed, camPosXr: e.pose.position,
        camYawDeg: headingDeg(xrForward(e.pose.rotation)), inliers: 1 });
      shown = e.proposed;
      continue;
    }
    m.fixes++;
    const reference = heights.reference();
    const q = fixQuality({ inliers: e.inliers, cameraHeightM: e.heightM ?? 1.5, referenceHeightM: e.heightM === null ? null : reference }, quality);
    if (!e.gated && e.status === "ok" && e.proposed && q.reason === "tinggi_menyimpang" && e.heightM !== null) {
      heights.deviated(e.heightM);
    }
    if (e.gated || e.status !== "ok" || !e.proposed || !q.ok || (e.mode === "multi" && e.strongestAgrees === false)) {
      decisions.push(null);
      m.rejected++;
      continue;
    }
    const input = { proposed: e.proposed, camPosXr: e.camPosXr, camYawDeg: e.camYawDeg, inliers: e.inliers ?? 0 };
    const g = e.mode === "multi"
      ? guard.evaluateMulti({ ...input, framesAgreeing: e.framesAgreeing, viewDiverse: e.viewDiverse })
      : guard.evaluate({ ...input, ambiguous: e.ambiguous, outsidePrior: e.outsidePrior });
    decisions.push(g.decision);
    const accepted = g.decision === "accepted" || g.decision === "confirmed";
    if (!accepted) {
      if (g.decision === "candidate") m.held++; else m.rejected++;
      continue;
    }
    m.accepted++;
    if (e.heightM !== null) heights.accept(e.heightM);
    if (m.firstPinS === null) m.firstPinS = (e.tMs + (e.latencyMs ?? 0) - firstMs) / 1000;
    if (g.decision === "confirmed") {
      m.anchorSwitches++;
      if (g.jumpM > JUMP_M) m.confirmedJumps++;
    }
    if (g.applied && (!shown || exceedsDeadband(shown, g.applied, e.camPosXr))) {
      if (shown) m.contentMoves++;
      shown = g.applied;
    }
  }
  return { metrics: m, decisions };
}
