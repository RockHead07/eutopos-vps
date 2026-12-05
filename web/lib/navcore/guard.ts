// Penjaga lompatan, saringan kualitas fix, dan aturan kelancaran untuk navigasi WebXR. Port dari spike
// web/spike-webxr/lib.mjs (teruji lapangan 5 Des 2026, v7).
import { alignmentsAgree, applyAlignment, cameraGapM, xrToG, yawDiffDeg, type Alignment, type Vec3 } from "./frame.ts";

export type Decision = "accepted" | "confirmed" | "candidate" | "rejected";
export type Trust = "none" | "provisional" | "corroborated" | "trusted";
export type GuardResult = {
  decision: Decision;
  applied: Alignment | null;
  trust: Trust;
  support: number;
  fixes: number;
  jumpM: number;
  yawDiffDeg: number;
  challengerSupport: number;
  required: number;
  reason: string | null;
};
export type Prior = { x: number; y: number; radiusM: number };

type View = { pos: Vec3; yawDeg: number | null };
type Cluster = {
  views: View[]; extra: number; forceTrusted: boolean; w: number; t: Vec3; sin: number; cos: number;
  streak: number; fixes: number; alignment: Alignment;
};

// Port JumpGuard native (eutopos-mobile feat/markerless-fase2b): anchor dua sumbu (lompatan horizontal dan yaw),
// fix yang setuju dirata-rata tertimbang inlier dengan peluruhan 0,5, fix yang menyimpang menjadi penantang
// yang baru menggantikan anchor setelah cukup dukungan dari sudut pandang yang terpisah.
// Beda dari native (uji 5 Des): dukungan yang diminta dibatasi maxRequiredSupports (native tumbuh tanpa batas, jadi
// loncatan tracking besar di sesi panjang tidak bisa pulih), dan penantang juga menang lewat consecutiveToSwitch fix
// berturut-turut yang saling setuju walau dari sudut pandang yang sama.
export const GUARD_DEFAULTS = {
  jumpM: 3, yawDeg: 15, minChallengerSupports: 2, maxRequiredSupports: 3, consecutiveToSwitch: 3,
  separatedDistM: 1, separatedYawDeg: 30, priorRadiusM: 20, recencyDecay: 0.5,
};

export type JumpGuard = ReturnType<typeof createJumpGuard>;

export function createJumpGuard(options: Partial<typeof GUARD_DEFAULTS> = {}) {
  const o = { ...GUARD_DEFAULTS, ...options };
  let anchor: Cluster | null = null;
  let challengers: Cluster[] = [];
  let lastChallenger: Cluster | null = null;

  const support = (c: Cluster) => c.views.length + c.extra;
  const trustOf = (c: Cluster | null): Trust =>
    !c ? "none" : c.forceTrusted || support(c) >= 3 ? "trusted" : support(c) === 2 ? "corroborated" : "provisional";
  const required = () =>
    Math.min(o.maxRequiredSupports, Math.max(o.minChallengerSupports, anchor ? support(anchor) + 1 : 0));

  function accumulate(c: Cluster, proposed: Alignment, inliers: number) {
    const d = o.recencyDecay;
    const w = Math.max(1, inliers);
    const rad = proposed.yawDeg * Math.PI / 180;
    c.w = c.w * d + w;
    c.t = [0, 1, 2].map((i) => c.t[i] * d + w * proposed.translation[i]) as Vec3;
    c.sin = c.sin * d + w * Math.sin(rad);
    c.cos = c.cos * d + w * Math.cos(rad);
    c.alignment = {
      yawDeg: Math.atan2(c.sin, c.cos) * 180 / Math.PI,
      translation: [c.t[0] / c.w, c.t[1] / c.w, c.t[2] / c.w],
    };
  }

  function cluster(proposed: Alignment, view: View, inliers: number, supportCount = 1, forceTrusted = false): Cluster {
    const c: Cluster = {
      views: [view], extra: Math.max(0, supportCount - 1), forceTrusted, w: 0, t: [0, 0, 0], sin: 0, cos: 0, streak: 0,
      fixes: supportCount, alignment: proposed,
    };
    accumulate(c, proposed, inliers);
    return c;
  }

  function separated(c: Cluster, view: View) {
    return c.views.every((v) => Math.hypot(v.pos[0] - view.pos[0], v.pos[2] - view.pos[2]) >= o.separatedDistM ||
      v.yawDeg === null || view.yawDeg === null || yawDiffDeg(v.yawDeg, view.yawDeg) >= o.separatedYawDeg);
  }

  function add(c: Cluster, proposed: Alignment, view: View, inliers: number, gain = 1, multi = false) {
    accumulate(c, proposed, inliers);
    c.fixes += gain;
    if (multi) c.forceTrusted = true;
    if (separated(c, view)) {
      c.views.push(view);
      c.extra += gain - 1;
    } else if (multi) {
      c.extra += gain;
    }
  }

  function result(decision: Decision, extra: Partial<GuardResult> = {}): GuardResult {
    return {
      decision, applied: anchor ? anchor.alignment : null, trust: trustOf(anchor), support: anchor ? support(anchor) : 0,
      fixes: anchor ? anchor.fixes : 0,
      jumpM: 0, yawDiffDeg: 0, challengerSupport: 0, required: anchor ? required() : o.minChallengerSupports,
      reason: null, ...extra,
    };
  }

  type Metrics = { jumpM: number; yawDiffDeg: number };

  function challenge(
    proposed: Alignment, view: View, inliers: number, camPosXr: Vec3, metrics: Metrics, gain: number, multi: boolean,
  ): GuardResult {
    let matched = challengers.find((c) => cameraGapM(c.alignment, proposed, camPosXr) <= o.jumpM &&
      yawDiffDeg(c.alignment.yawDeg, proposed.yawDeg) <= o.yawDeg);
    if (!matched) {
      matched = cluster(proposed, view, inliers, gain, multi);
      challengers.push(matched);
    } else {
      add(matched, proposed, view, inliers, gain, multi);
    }
    matched.streak = matched === lastChallenger ? matched.streak + 1 : 1;
    lastChallenger = matched;
    const need = required();
    if (support(matched) >= need || matched.streak >= o.consecutiveToSwitch) {
      anchor = matched;
      challengers = [];
      lastChallenger = null;
      return result("confirmed", { ...metrics, challengerSupport: support(anchor), required: need });
    }
    return result("candidate", { ...metrics, challengerSupport: support(matched), required: need });
  }

  function measure(current: Cluster, proposed: Alignment, camPosXr: Vec3) {
    const jumpM = cameraGapM(current.alignment, proposed, camPosXr);
    const yawDiff = yawDiffDeg(current.alignment.yawDeg, proposed.yawDeg);
    return { metrics: { jumpM, yawDiffDeg: yawDiff }, agrees: jumpM <= o.jumpM && yawDiff <= o.yawDeg };
  }

  type FixInput = { proposed: Alignment; camPosXr: Vec3; camYawDeg?: number | null; inliers?: number };

  const guard = {
    get trust(): Trust { return trustOf(anchor); },
    reset() { anchor = null; challengers = []; lastChallenger = null; },

    // count = jumlah fix sepakat yang diwakili (frame sepakat batch multi sempit); tidak menambah dukungan sudut pandang.
    evaluate({
      proposed, camPosXr, camYawDeg = null, inliers = 100, ambiguous = false, outsidePrior = false, count = 1,
    }: FixInput & { ambiguous?: boolean; outsidePrior?: boolean; count?: number }): GuardResult {
      const reason = ambiguous && outsidePrior ? "ambiguous_and_outside_prior"
        : ambiguous ? "ambiguous" : outsidePrior ? "outside_prior" : null;
      const view: View = { pos: camPosXr, yawDeg: camYawDeg };
      if (!anchor) {
        if (reason) return result("rejected", { reason });
        anchor = cluster(proposed, view, inliers);
        anchor.fixes = count;
        challengers = [];
        return result("accepted");
      }
      const { agrees, metrics } = measure(anchor, proposed, camPosXr);
      if (agrees) {
        challengers = [];
        lastChallenger = null;
        add(anchor, proposed, view, inliers);
        anchor.fixes += count - 1;
        return result("accepted", metrics);
      }
      if (reason) return result("rejected", { ...metrics, reason });
      return challenge(proposed, view, inliers, camPosXr, metrics, 1, false);
    },

    evaluateMulti({
      proposed, camPosXr, camYawDeg = null, inliers = 100, framesAgreeing = 0, viewDiverse = false,
    }: FixInput & { framesAgreeing?: number; viewDiverse?: boolean }): GuardResult {
      if (!viewDiverse || framesAgreeing < 2) {
        return guard.evaluate({ proposed, camPosXr, camYawDeg, inliers, count: Math.max(1, framesAgreeing) });
      }
      const view: View = { pos: camPosXr, yawDeg: camYawDeg };
      if (!anchor) {
        anchor = cluster(proposed, view, inliers, framesAgreeing, true);
        challengers = [];
        return result("accepted");
      }
      const { agrees, metrics } = measure(anchor, proposed, camPosXr);
      if (trustOf(anchor) !== "trusted") {
        anchor = cluster(proposed, view, inliers, framesAgreeing, true);
        challengers = [];
        return result(agrees ? "accepted" : "confirmed", metrics);
      }
      if (agrees) {
        challengers = [];
        add(anchor, proposed, view, inliers, framesAgreeing, true);
        return result("accepted", metrics);
      }
      return challenge(proposed, view, inliers, camPosXr, metrics, framesAgreeing, true);
    },

    // Petunjuk posisi untuk /localize: posisi kamera di kerangka gedung G, hanya setelah anchor didukung.
    prior(camPosXr: Vec3): Prior | null {
      if (!anchor || !["corroborated", "trusted"].includes(trustOf(anchor))) return null;
      const [x, y] = xrToG(applyAlignment(anchor.alignment, camPosXr));
      return { x, y, radiusM: o.priorRadiusM };
    },
  };
  return guard;
}

// ---- Penyaring kualitas fix (diagnosis drift 5 Des, log uji-v4-1222). ----
// Fix yang salah 3 sampai 5 m semuanya berinlier rendah (51 sampai 175) dan tinggi kamera VPS-nya 0,75 sampai 1,24 m,
// sedangkan fix benar 1,46 sampai 1,65 m di atas lantai.
// Ambang inlier 100 (server dan native: 50). Uji v5 menunjukkan fix 100 sampai 200 inlier umumnya benar; fix salah di
// rentang itu tertangkap cek tinggi kamera atau penjaga lompatan, jadi ambang 200 hanya memperlambat.
export const QUALITY = { minInliers: 100, minHeightM: 1.0, maxHeightM: 2.0, maxHeightDeviationM: 0.25 };

export type Quality = { ok: boolean; reason: "inlier_rendah" | "tinggi_tidak_wajar" | "tinggi_menyimpang" | null };

export function fixQuality(
  { inliers, cameraHeightM, referenceHeightM = null }: { inliers: number | null; cameraHeightM: number; referenceHeightM?: number | null },
  q = QUALITY,
): Quality {
  if (!(inliers !== null && inliers >= q.minInliers)) return { ok: false, reason: "inlier_rendah" };
  if (!(cameraHeightM >= q.minHeightM && cameraHeightM <= q.maxHeightM)) return { ok: false, reason: "tinggi_tidak_wajar" };
  if (referenceHeightM !== null && Math.abs(cameraHeightM - referenceHeightM) > q.maxHeightDeviationM) {
    return { ok: false, reason: "tinggi_menyimpang" };
  }
  return { ok: true, reason: null };
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export type FrameAlignment = { inliers: number; alignment: Alignment | null; camPosXr: Vec3 };

// Hasil multi hanya dipercaya bila frame terkuat (yang punya pose) ikut sepakat dengan konsensus server.
export function strongestFrameAgrees(frames: readonly FrameAlignment[], consensus: Alignment): boolean {
  const usable = frames.filter((f): f is FrameAlignment & { alignment: Alignment } => f.alignment !== null);
  if (!usable.length) return false;
  const best = usable.reduce((a, b) => (b.inliers > a.inliers ? b : a));
  return alignmentsAgree(best.alignment, consensus, best.camPosXr);
}

// ---- Kelancaran ala MultiSet: konten hanya digerakkan tracking HP; koreksi VPS kecil tidak menggeser konten, dan
// setelah anchor stabil koreksi dijarangkan (MultiSet: lokalisasi berkala bawaan mati, bila nyala tiap 30 s). ----
export const DEADBAND = { posM: 0.1, yawDeg: 1 };
export const FAST_INTERVAL_MS = 3000;
export const STABLE_INTERVAL_MS = 15000;
export const STABLE_FIXES = 3;

// True bila koreksi cukup besar untuk menggeser konten: posisi kamera di gedung berubah > posM atau yaw > yawDeg.
export function exceedsDeadband(shown: Alignment, target: Alignment, camPosXr: Vec3, d = DEADBAND): boolean {
  return cameraGapM(shown, target, camPosXr) > d.posM || yawDiffDeg(shown.yawDeg, target.yawDeg) > d.yawDeg;
}

// Jeda ke koreksi berikutnya: cepat sampai anchor punya STABLE_FIXES fix sepakat, lambat sesudahnya, dan kembali
// cepat begitu ada penantang, penolakan, atau fix gagal (g null).
export function correctionIntervalMs(g: Pick<GuardResult, "decision" | "fixes"> | null): number {
  return g && (g.decision === "accepted" || g.decision === "confirmed") && g.fixes >= STABLE_FIXES
    ? STABLE_INTERVAL_MS : FAST_INTERVAL_MS;
}
