// Frame kamera dan gerak HP untuk navigasi WebXR. Port dari spike web/spike-webxr/lib.mjs (teruji lapangan 5 Des 2026).
import type { Intrinsics, Quat, Vec3 } from "./frame.ts";

export type PoseSample = { timeMs: number; position: Vec3; rotation: Quat };
export type Speeds = { linearMps: number; angularDps: number };

// Ketajaman gambar abu-abu: variansi respons Laplacian 4 tetangga (makin besar makin tajam).
export function laplacianVariance(gray: ArrayLike<number>, width: number, height: number): number {
  let sum = 0, sumSq = 0, n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const value = gray[i - 1] + gray[i + 1] + gray[i - width] + gray[i + width] - 4 * gray[i];
      sum += value; sumSq += value * value; n++;
    }
  }
  return n ? sumSq / n - (sum / n) ** 2 : 0;
}

// Readback di luar ukuran tekstur sumber menghasilkan alfa 0. Pojok yang tidak opak berarti frame terpotong.
export function isFullyCovered(rgba: ArrayLike<number>, width: number, height: number): boolean {
  const alpha = (x: number, y: number) => rgba[(y * width + x) * 4 + 3];
  return [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]].every(([x, y]) => alpha(x, y) === 255);
}

// Server memperkecil frame ke sisi terpanjang 1024 px sebelum ekstraksi fitur. Memperkecil di HP memberi inlier
// setara (uji kirim ulang 5 Des: median 306 vs 294) dengan unggahan sekitar 3,4 kali lebih kecil.
export const MAX_CAPTURE_SIDE = 1024;

export function captureSize(width: number, height: number, maxSide = MAX_CAPTURE_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
}

// Intrinsik dari intrinsicsFromProjection memakai koordinat kontinu (cx = lebar/2), jadi cukup dikali skala.
export function scaleIntrinsics({ fx, fy, cx, cy }: Intrinsics, scale: number): Intrinsics {
  return { fx: fx * scale, fy: fy * scale, cx: cx * scale, cy: cy * scale };
}

// Gerbang gerak (port FrameSelector native): frame saat HP berputar atau berpindah cepat cenderung buram.
export const MAX_ANGULAR_DPS = 30;
export const MAX_LINEAR_MPS = 0.8;

export function motionSpeeds(prev: PoseSample, curr: PoseSample): Speeds | null {
  const dt = (curr.timeMs - prev.timeMs) / 1000;
  if (!(dt > 1e-6)) return null;
  const linearMps = Math.hypot(...curr.position.map((v, i) => v - prev.position[i])) / dt;
  const norm = (q: Quat) => Math.hypot(...q);
  const dot = Math.min(1, Math.abs(prev.rotation.reduce((sum, v, i) => sum + v * curr.rotation[i], 0)) /
    (norm(prev.rotation) * norm(curr.rotation)));
  return { linearMps, angularDps: 2 * Math.acos(dot) * 180 / Math.PI / dt };
}

export function motionAllowsCapture(speeds: Speeds | null): boolean {
  return !!speeds && speeds.angularDps <= MAX_ANGULAR_DPS && speeds.linearMps <= MAX_LINEAR_MPS;
}

// Loncatan pose antar frame yang mustahil untuk tangan manusia (lebih dari 3 m/s atau 300 derajat/s) berarti
// tracking WebXR mengoreksi dirinya. Jeda frame panjang (di atas 200 ms) diabaikan.
export function isTrackingJump(
  prev: PoseSample | null, curr: PoseSample | null, { maxLinearMps = 3, maxAngularDps = 300, maxGapMs = 200 } = {},
): boolean {
  if (!prev || !curr || curr.timeMs - prev.timeMs > maxGapMs) return false;
  const speeds = motionSpeeds(prev, curr);
  return !!speeds && (speeds.linearMps > maxLinearMps || speeds.angularDps > maxAngularDps);
}
