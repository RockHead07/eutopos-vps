// Oklusi kedalaman kamera untuk /nav/: status seperti OcclusionPolicy.cs native dan bias kedalaman panah seperti
// EutoposRouteArrow.shader native (cabang feat/oklusi-kedalaman, ab3d532).
import type { Vec3 } from "./frame.ts";

export type DepthInfo = { supported: boolean; available: boolean; format: string | null } | null;
export type OcclusionStatus = "memeriksa" | "aktif" | "tidak didukung" | "dimatikan";

/** Bias minimum panah ke arah kamera (native _DepthBiasMinM), supaya panah di lantai tidak tertelan kedalaman lantai. */
export const DEPTH_BIAS_M = 0.2;
/** Kedalaman minimum titik terbias: near kamera 0,05 m + 0,01 m (native _ProjectionParams.y + 0.01). */
export const MIN_DEPTH_M = 0.06;
/** Ruang vertikal di atas lantai yang dijaga bias panah, dan batas atas bias (spec native penyelarasan stabil 4.4). */
export const FLOOR_CLEARANCE_M = 0.15;
export const DEPTH_BIAS_MAX_M = 1.5;

/**
 * Bias kedalaman panah yang membesar saat sudut pandang landai, supaya panah jauh tetap punya ruang vertikal sekitar
 * 0,15 m di atas lantai berisik: clamp(0,15 / max(sin landai, 0,05), 0,20, 1,50). Sumbu y ke atas.
 */
export function grazingBiasM(point: Vec3, camera: Vec3): number {
  const dx = point[0] - camera[0], dy = point[1] - camera[1], dz = point[2] - camera[2];
  const length = Math.hypot(dx, dy, dz);
  if (length < 1e-4) return DEPTH_BIAS_M;
  const sinGraze = Math.abs(dy) / length;
  return Math.min(Math.max(FLOOR_CLEARANCE_M / Math.max(sinGraze, 0.05), DEPTH_BIAS_M), DEPTH_BIAS_MAX_M);
}

/** Format yang bisa dibaca sampler2D pass kedalaman; R16U ("unsigned-short") butuh usampler. */
export function isReadableDepthFormat(format: string | null): boolean {
  return format === "float32" || format === "luminance-alpha";
}

/**
 * Kedalaman tidak boleh mengorbankan kamera: bila kedalaman diminta lalu sesi gagal dimulai atau tidak memberi
 * camera-access (dibutuhkan VPS), sesi diulang sekali tanpa kedalaman.
 */
export function shouldRetryWithoutDepth(requestedDepth: boolean, startFailed: boolean, cameraGranted: boolean): boolean {
  return requestedDepth && (startFailed || !cameraGranted);
}

/** requested = false: sesi sengaja tanpa kedalaman (?depth=off), dilaporkan "dimatikan", bukan "tidak didukung". */
export function occlusionStatus(info: DepthInfo, userEnabled: boolean, requested = true): OcclusionStatus {
  if (info === null) return "memeriksa";
  if (!requested) return "dimatikan";
  if (!info.supported || !info.available || !isReadableDepthFormat(info.format)) return "tidak didukung";
  return userEnabled ? "aktif" : "dimatikan";
}

/**
 * Faktor k untuk menggeser titik ke arah kamera sejauh biasM: posisi = kamera + (titik - kamera) * k. Bila ukuran
 * objek juga dikali k, proyeksinya di layar tetap sama dan hanya kedalamannya yang maju.
 * ponytail: bias per entitas (posisi dan skala), bukan per verteks seperti shader native. Cukup untuk chevron
 * 0,5 m; objek panjang yang melintasi banyak kedalaman butuh bias di shader verteks.
 */
export function depthBiasScale(point: Vec3, camera: Vec3, biasM = DEPTH_BIAS_M, minDepthM = MIN_DEPTH_M): number {
  const dist = Math.hypot(point[0] - camera[0], point[1] - camera[1], point[2] - camera[2]);
  if (dist < 1e-4) return 1;
  return Math.max(dist - biasM, minDepthM) / dist;
}
