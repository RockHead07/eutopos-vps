import type { Vec3 } from "./frame.ts";

export type StairPath = { points: Vec3[]; at: number[]; totalM: number };

export type StairState = {
  s: number;
  farthestM: number;
  offsetZ: number;
  flat: { sinceMs: number; errors: number[] } | null;
  offSinceMs: number | null;
  broken: boolean;
};

export type StairStep = {
  state: StairState;
  event: null | "arrived" | "returned" | "confirm" | "lost";
  reason?: "height" | "off_path";
};

// Angka awal sesuai spec bagian 9.
const WINDOW_BACK_M = 1.0;
const WINDOW_FWD_M = 3.0;
const LANDING_DZ_MAX_M = 0.01;
const LANDING_MARGIN_M = 0.3;
const LANDING_MIN_MS = 500;
const MAX_HEIGHT_ERR_M = 1.0;
const OFF_PATH_M = 2.5;
const OFF_PATH_MS = 2000;
const END_M = 1.0;
const RETURN_MIN_PROGRESS_M = 2.0;
const RESUME_MAX_JUMP_M = 1.0;

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Bangun jalur tangga 3D dengan jarak kumulatif di setiap titik. */
export function stairPath(points: readonly Vec3[]): StairPath {
  const copy: Vec3[] = points.map(p => [p[0], p[1], p[2]]);
  const at: number[] = copy.length > 0 ? [0] : [];
  let total = 0;
  for (let i = 1; i < copy.length; i++) {
    total += dist3(copy[i - 1], copy[i]);
    at.push(total);
  }
  return { points: copy, at, totalM: total };
}

/** Tinggi Z pada garis tangga di kemajuan `s` (meter 3D dari awal). */
export function pathHeightAt(path: StairPath, s: number): number {
  const n = path.points.length;
  if (n === 0) return 0;
  if (n === 1) return path.points[0][2];
  const clamped = Math.max(0, Math.min(path.totalM, s));
  for (let i = 0; i < n - 1; i++) {
    const a = path.at[i];
    const b = path.at[i + 1];
    if (clamped <= b || i === n - 2) {
      const len = b - a;
      const t = len > 1e-12 ? (clamped - a) / len : 0;
      return path.points[i][2] + (path.points[i + 1][2] - path.points[i][2]) * t;
    }
  }
  return path.points[n - 1][2];
}

/** Keadaan awal saat mulai menyusuri tangga dengan panah. */
export function startStairs(): StairState {
  return {
    s: 0,
    farthestM: 0,
    offsetZ: 0,
    flat: null,
    offSinceMs: null,
    broken: false,
  };
}

/** Tandai pelacakan pernah putus dan ulang hitungan bordes serta keluar jalur. */
export function markStairsBroken(state: StairState): StairState {
  return {
    s: state.s,
    farthestM: state.farthestM,
    offsetZ: state.offsetZ,
    flat: null,
    offSinceMs: null,
    broken: true,
  };
}

/** Pelacakan pulih. null bila posisi berpindah lebih dari 1 m. Selain itu `broken` menjadi benar, hitungan bordes dan keluar jalur diulang. */
export function resumeStairs(state: StairState, beforeM: Vec3, afterM: Vec3): StairState | null {
  if (dist3(beforeM, afterM) > RESUME_MAX_JUMP_M) return null;
  return markStairsBroken(state);
}

function closestInWindow(path: StairPath, query: Vec3, currentS: number): { s: number; dist: number; seg: number } {
  const n = path.points.length;
  if (n === 0) return { s: 0, dist: 0, seg: -1 };
  if (n === 1) return { s: 0, dist: dist3(query, path.points[0]), seg: -1 };

  const lo = Math.max(0, currentS - WINDOW_BACK_M);
  const hi = Math.min(path.totalM, currentS + WINDOW_FWD_M);

  let bestS = Math.max(0, Math.min(path.totalM, currentS));
  let bestDist = Infinity;
  let bestSeg = 0;

  for (let i = 0; i < n - 1; i++) {
    const segStart = path.at[i];
    const segEnd = path.at[i + 1];
    const segLen = segEnd - segStart;
    if (segLen <= 1e-12) continue;

    const c0 = Math.max(segStart, lo);
    const c1 = Math.min(segEnd, hi);
    if (c1 < c0 - 1e-12) continue;

    const t0 = Math.max(0, Math.min(1, (c0 - segStart) / segLen));
    const t1 = Math.max(0, Math.min(1, (c1 - segStart) / segLen));

    const a = path.points[i];
    const b = path.points[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const lenSq = dx * dx + dy * dy + dz * dz;
    const tRaw = lenSq > 1e-12
      ? ((query[0] - a[0]) * dx + (query[1] - a[1]) * dy + (query[2] - a[2]) * dz) / lenSq
      : t0;
    const t = Math.max(t0, Math.min(t1, tRaw));
    const cx = a[0] + dx * t;
    const cy = a[1] + dy * t;
    const cz = a[2] + dz * t;
    const d = Math.hypot(query[0] - cx, query[1] - cy, query[2] - cz);
    if (d < bestDist - 1e-12) {
      bestDist = d;
      bestS = segStart + segLen * t;
      bestSeg = i;
    }
  }

  return { s: bestS, dist: bestDist, seg: bestSeg };
}

function insideLanding(path: StairPath, seg: number, s: number): boolean {
  if (seg < 0 || seg >= path.points.length - 1) return false;
  const isFlatSeg = (i: number): boolean =>
    Math.abs(path.points[i + 1][2] - path.points[i][2]) <= LANDING_DZ_MAX_M;
  if (!isFlatSeg(seg)) return false;

  let left = seg;
  while (left > 0 && isFlatSeg(left - 1)) left--;
  let right = seg;
  while (right < path.points.length - 2 && isFlatSeg(right + 1)) right++;

  const flatStart = path.at[left];
  const flatEnd = path.at[right + 1];
  return s >= flatStart + LANDING_MARGIN_M && s <= flatEnd - LANDING_MARGIN_M;
}

/** footM = posisi HP di M dikurangi tinggi HP, memakai penyelarasan saat naik dimulai, tanpa offsetZ. */
export function stepStairs(path: StairPath, state: StairState, footM: Vec3, nowMs: number): StairStep {
  const query: Vec3 = [footM[0], footM[1], footM[2] + state.offsetZ];
  const { s, dist, seg } = closestInWindow(path, query, state.s);
  const farthestM = Math.max(state.farthestM, s);

  if (dist > OFF_PATH_M) {
    const offSinceMs = state.offSinceMs ?? nowMs;
    const next: StairState = {
      s,
      farthestM,
      offsetZ: state.offsetZ,
      flat: null,
      offSinceMs,
      broken: state.broken,
    };
    if (nowMs - offSinceMs >= OFF_PATH_MS) {
      return { state: next, event: "lost", reason: "off_path" };
    }
    return { state: next, event: null };
  }

  const lineZ = pathHeightAt(path, s);
  let offsetZ = state.offsetZ;
  let flat: { sinceMs: number; errors: number[] } | null = null;

  if (insideLanding(path, seg, s)) {
    const err = footM[2] - lineZ;
    const sinceMs = state.flat ? state.flat.sinceMs : nowMs;
    const errors = state.flat ? [...state.flat.errors, err] : [err];
    flat = { sinceMs, errors };
    if (nowMs - sinceMs >= LANDING_MIN_MS) {
      const med = median(errors);
      if (Math.abs(med) > MAX_HEIGHT_ERR_M) {
        return {
          state: { s, farthestM, offsetZ, flat, offSinceMs: null, broken: state.broken },
          event: "lost",
          reason: "height",
        };
      }
      offsetZ = -med;
    }
  }

  const heightErr = Math.abs(footM[2] + offsetZ - lineZ);
  const atEnd = path.totalM - s <= END_M && heightErr <= MAX_HEIGHT_ERR_M;
  const atStart = farthestM > RETURN_MIN_PROGRESS_M && s <= END_M && heightErr <= MAX_HEIGHT_ERR_M;

  if (atEnd || atStart) {
    if (state.broken) {
      return {
        state: { s, farthestM, offsetZ, flat, offSinceMs: null, broken: true },
        event: "confirm",
      };
    }
    return {
      state: { s, farthestM, offsetZ: lineZ - footM[2], flat, offSinceMs: null, broken: false },
      event: atEnd ? "arrived" : "returned",
    };
  }

  return {
    state: { s, farthestM, offsetZ, flat, offSinceMs: null, broken: state.broken },
    event: null,
  };
}

/** Sisa garis tangga mulai dari kemajuan `s` sampai ujung akhir, untuk menggambar panah 3D. */
export function remainingStairPoints(path: StairPath, s: number): Vec3[] {
  const n = path.points.length;
  if (n === 0) return [];
  if (n === 1) return [[...path.points[0]]];
  const clamped = Math.max(0, Math.min(path.totalM, s));
  for (let i = 0; i < n - 1; i++) {
    const a = path.at[i];
    const b = path.at[i + 1];
    if (clamped <= b || i === n - 2) {
      const len = b - a;
      const t = len > 1e-12 ? (clamped - a) / len : 0;
      const p = path.points[i];
      const q = path.points[i + 1];
      const start: Vec3 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
      const tail = path.points.slice(i + 1).map((pt): Vec3 => [pt[0], pt[1], pt[2]]);
      if (tail.length > 0 && dist3(start, tail[0]) < 1e-3) return tail;
      return [start, ...tail];
    }
  }
  return [[...path.points[n - 1]]];
}

/** Sambungkan dua garis 3D tanpa menggandakan titik sambung. */
export function appendPath3(head: readonly Vec3[], tail: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = head.map((p): Vec3 => [p[0], p[1], p[2]]);
  for (const p of tail) {
    const last = out[out.length - 1];
    if (!last || dist3(last, p) >= 1e-3) out.push([p[0], p[1], p[2]]);
  }
  return out;
}
