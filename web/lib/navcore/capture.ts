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

export const TRACKING_JUMP_MIN_GAP_MS = 1000;

// Majukan jadwal bila bisa, dengan jarak minimum dari upaya pengambilan terakhir.
export function nextCaptureAfterTrackingJump(
  nextCaptureMs: number, nowMs: number, lastCaptureMs: number | null, minGapMs = TRACKING_JUMP_MIN_GAP_MS,
): number {
  return Math.min(nextCaptureMs, Math.max(nowMs, (lastCaptureMs ?? -Infinity) + minGapMs));
}

// Respons lokalisasi bisa mengganti jadwal normal saat capture sibuk. Pertahankan jadwal dari loncatan.
export function finishCapture(run: { busy: boolean; nextCapture: number; pendingJumpCaptureMs: number | null }): void {
  run.nextCapture = Math.min(run.nextCapture, run.pendingJumpCaptureMs ?? Infinity);
  run.pendingJumpCaptureMs = null;
  run.busy = false;
}

/**
 * Rasio piksel kanvas dan framebuffer XR. Uji 6 Des: rasio 2 terlihat lebih tajam daripada resolusi CSS di HP DPR 3.
 * Bawaan dan ?fb=native dibatasi 2. ?fb=css memakai resolusi CSS, ?fb=full dibatasi 3.
 * Angka 1 sampai 3 dengan maksimal dua desimal bisa dipakai untuk uji titik tengah.
 */
export function framebufferPixelRatio(mode: string | null, devicePixelRatio: number): number {
  const ratio = mode !== null && /^\d(\.\d{1,2})?$/.test(mode) ? Number(mode) : NaN;
  if (ratio >= 1 && ratio <= 3) return Math.min(devicePixelRatio, ratio);
  return Math.min(devicePixelRatio, mode === "css" ? 1 : mode === "full" ? 3 : 2);
}

/** Entri log layar ditulis begitu ukuran gambar kamera diketahui, paling lambat di frame ke-maxWaitFrames. */
export function screenLogDue(frameIndex: number, cameraKnown: boolean, maxWaitFrames = 30): boolean {
  return cameraKnown || frameIndex >= maxWaitFrames;
}

/** Rata-rata abu-abu 0 sampai 255. Dicatat per frame untuk kajian cahaya (6 Des: belum cukup bukti untuk gerbang). */
export function meanLuma(gray: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < gray.length; i++) sum += gray[i];
  return gray.length ? sum / gray.length : 0;
}

/**
 * Hitungan fix beruntun dengan inlier di bawah ambang. Hanya fix yang dijawab server (status ok atau failed dengan
 * inlier) yang dihitung; galat jaringan, basi, atau sesi berakhir tidak mengubah hitungan supaya pesan galatnya
 * tidak tertutup petunjuk arah kamera.
 */
export function nextLowInlierStreak(streak: number, status: string, inliers: number | null, minInliers = 100): number {
  if ((status !== "ok" && status !== "failed") || inliers === null) return streak;
  return inliers < minInliers ? streak + 1 : 0;
}

/**
 * Batas waktu permintaan lokalisasi. Uji 5 Des 22.01: upload macet 3 sampai 23 s di jaringan padahal server < 0,7 s;
 * bolak-balik normal paling lama 1,1 s. Lebih ketat dari native (15 s / 30 s) supaya HP cepat mengirim frame segar.
 * ponytail: nilai tetap, bukan adaptif terhadap latensi terukur.
 */
export const LOCALIZE_TIMEOUT_MS = { single: 6000, multi: 10000 } as const;

/** Status entri log saat permintaan lokalisasi gagal; sesi yang diakhiri pengguna lebih diutamakan. */
export function requestFailureStatus(sessionEnded: boolean, timedOut: boolean): "sesi_berakhir" | "batas_waktu" | "galat_permintaan" {
  return sessionEnded ? "sesi_berakhir" : timedOut ? "batas_waktu" : "galat_permintaan";
}
