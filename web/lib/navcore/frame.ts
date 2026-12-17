// Kerangka koordinat dan penyelarasan untuk navigasi WebXR. Port dari spike web/spike-webxr/lib.mjs (teruji lapangan
// 5 Des 2026). G = gedung (x, y, z naik); XR = sesi WebXR (y naik, kamera menghadap -Z); "gedung bersumbu XR" = G
// yang dinyatakan dengan sumbu XR lewat gToXr.

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
/** Memetakan ruang sesi XR ke gedung bersumbu XR: p = RotY(yawDeg) * p_XR + translation. */
export type Alignment = { yawDeg: number; translation: Vec3 };
export type Intrinsics = { fx: number; fy: number; cx: number; cy: number };

export function intrinsicsFromProjection(p: ArrayLike<number>, width: number, height: number): Intrinsics {
  return {
    fx: p[0] * width / 2,
    fy: p[5] * height / 2,
    cx: (1 - p[8]) * width / 2,
    cy: (1 + p[9]) * height / 2,
  };
}

export function gToXr([x, y, z]: Vec3): Vec3 {
  return [x, z, -y];
}

export function xrToG([x, y, z]: Vec3): Vec3 {
  return [x, -z, y];
}

// Rotasi building-from-camera membawa sumbu +Z COLMAP ke kerangka gedung.
export function colmapForwardG(q: Quat): Vec3 {
  const norm = Math.hypot(...q);
  const [x, y, z, w] = q.map((v) => v / norm);
  return [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
}

function rotateY([x, y, z]: Vec3, radians: number): Vec3 {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [cos * x + sin * z, y, cos * z - sin * x];
}

function usableForward(v: Vec3): boolean {
  const length = Math.hypot(...v);
  return Number.isFinite(length) && length > 0 && Math.hypot(v[0], v[2]) >= 0.3 * length;
}

export function wrapDeg(deg: number): number {
  return ((deg + 180) % 360 + 360) % 360 - 180;
}

export function yawDiffDeg(a: number, b: number): number {
  return Math.abs(wrapDeg(a - b));
}

// Hasilnya memetakan ruang sesi XR ke kerangka gedung yang dinyatakan dalam sumbu XR.
export function solveYawTranslation(camPosXr: Vec3, camFwdXr: Vec3, camPosG: Vec3, camFwdG: Vec3): Alignment | null {
  const targetForward = gToXr(camFwdG);
  if (!usableForward(camFwdXr) || !usableForward(targetForward)) return null;
  const [sx, , sz] = camFwdXr;
  const [tx, , tz] = targetForward;
  const radians = Math.atan2(sz * tx - sx * tz, sx * tx + sz * tz);
  const rotated = rotateY(camPosXr, radians);
  const g = gToXr(camPosG);
  const translation: Vec3 = [g[0] - rotated[0], g[1] - rotated[1], g[2] - rotated[2]];
  if (!translation.every(Number.isFinite)) return null;
  return { yawDeg: radians * 180 / Math.PI, translation };
}

export function applyAlignment({ yawDeg, translation }: Alignment, pointXr: Vec3): Vec3 {
  const r = rotateY(pointXr, yawDeg * Math.PI / 180);
  return [r[0] + translation[0], r[1] + translation[1], r[2] + translation[2]];
}

// Pose WebXR (tangan kanan, kamera menghadap -Z) ke kerangka sesi Unity yang diharapkan /localize-multi
// (tangan kiri, depan kamera = rotasi * +Z): balik sumbu Z, kuaternion dicerminkan terhadap bidang XY.
export function xrPoseToUnity([x, y, z]: Vec3, [qx, qy, qz, qw]: Quat): { ar_position: Vec3; ar_rotation: Quat } {
  return { ar_position: [x, y, -z], ar_rotation: [-qx, -qy, qz, qw] };
}

// Penyelarasan server (p_U = RotY(yaw) * p_B + t) ke bentuk klien (ruang sesi XR -> gedung bersumbu XR).
// Karena p_XR = cermin(p_U) dan gToXr(p_G) = cermin(p_B): gedung = RotY(yaw) * (p_XR - cermin(t)).
export function unityAlignmentToXr({ yaw_deg, translation: [tx, ty, tz] }: { yaw_deg: number; translation: Vec3 }): Alignment {
  const shift = rotateY([tx, ty, -tz], yaw_deg * Math.PI / 180);
  return { yawDeg: yaw_deg, translation: [-shift[0], -shift[1], -shift[2]] };
}

// Heading kamera di bidang lantai (derajat, +Z ke +X); null bila kamera terlalu tegak.
export function headingDeg(forward: Vec3): number | null {
  return usableForward(forward) ? Math.atan2(forward[0], forward[2]) * 180 / Math.PI : null;
}

// Arah depan kamera WebXR (rotasi * -Z).
export function xrForward([x, y, z, w]: Quat): Vec3 {
  return [-2 * (x * z + w * y), -2 * (y * z - w * x), -(1 - 2 * (x * x + y * y))];
}

// Penghalusan koreksi: yaw lewat busur terpendek, translasi linear, t dijepit ke [0, 1].
export function blendAlignment(from: Alignment, to: Alignment, t: number): Alignment {
  const k = Math.min(1, Math.max(0, t));
  const lerp = (i: number) => from.translation[i] + k * (to.translation[i] - from.translation[i]);
  return { yawDeg: wrapDeg(from.yawDeg + k * wrapDeg(to.yawDeg - from.yawDeg)), translation: [lerp(0), lerp(1), lerp(2)] };
}

/** Selisih horizontal posisi kamera (di gedung) di bawah dua penyelarasan. */
export function cameraGapM(a: Alignment, b: Alignment, camPosXr: Vec3): number {
  const p = applyAlignment(a, camPosXr), q = applyAlignment(b, camPosXr);
  return Math.hypot(p[0] - q[0], p[2] - q[2]);
}

// Dua penyelarasan sepakat bila posisi kamera yang dihasilkan berselisih <= maxM (horizontal) dan yaw <= maxYawDeg
// (ambang konsensus server: 0,5 m dan 5 derajat).
export function alignmentsAgree(a: Alignment, b: Alignment, camPosXr: Vec3, maxM = 0.5, maxYawDeg = 5): boolean {
  return cameraGapM(a, b, camPosXr) <= maxM && yawDiffDeg(a.yawDeg, b.yawDeg) <= maxYawDeg;
}

export function shiftAlignment(a: Alignment, deltaM: Vec3): Alignment {
  const [x, y, z] = gToXr(deltaM);
  return { yawDeg: a.yawDeg, translation: [a.translation[0] + x, a.translation[1] + y, a.translation[2] + z] };
}
