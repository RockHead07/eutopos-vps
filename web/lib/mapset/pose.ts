export type Vec3 = [number, number, number];
export type Pose4 = { tx: number; ty: number; tz: number; yaw_deg: number };

export const IDENTITY: Pose4 = { tx: 0, ty: 0, tz: 0, yaw_deg: 0 };

export function wrapYaw(deg: number): number {
  const wrapped = ((deg % 360 + 540) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

export function applyPose(pose: Pose4, [x, y, z]: Vec3): Vec3 {
  const radians = pose.yaw_deg * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  return [cos * x - sin * y + pose.tx, sin * x + cos * y + pose.ty, z + pose.tz];
}

export function rotateAboutPivot(pose: Pose4, pivotG: Vec3, yawDeg: number): Pose4 {
  const yaw_deg = wrapYaw(yawDeg);
  const [x, y] = applyPose(pose, pivotG);
  const [rotatedX, rotatedY] = applyPose({ ...IDENTITY, yaw_deg }, pivotG);
  return { tx: x - rotatedX, ty: y - rotatedY, tz: pose.tz, yaw_deg };
}

export function meshPivot(positionsG: Float32Array): Vec3 | null {
  if (positionsG.length === 0) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < positionsG.length; i += 3) {
    const x = positionsG[i], y = positionsG[i + 1], z = positionsG[i + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2, minZ];
}

export function inversePose(pose: Pose4): Pose4 {
  const yaw_deg = wrapYaw(-pose.yaw_deg);
  const [tx, ty, tz] = applyPose({ ...IDENTITY, yaw_deg }, [-pose.tx, -pose.ty, -pose.tz]);
  return { tx, ty, tz, yaw_deg };
}

export function composePose(a: Pose4, b: Pose4): Pose4 {
  const [tx, ty, tz] = applyPose(a, [b.tx, b.ty, b.tz]);
  return { tx, ty, tz, yaw_deg: wrapYaw(a.yaw_deg + b.yaw_deg) };
}

export function poseToPlayCanvas(pose: Pose4): { position: Vec3; eulerY: number } {
  return { position: [pose.tx, pose.tz, -pose.ty], eulerY: wrapYaw(pose.yaw_deg) };
}

export function poseFromPlayCanvas([tx, tz, z]: Vec3, [qx, qy, qz, qw]: [number, number, number, number]): Pose4 {
  const yaw = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qz * qz));
  return { tx, ty: -z, tz, yaw_deg: wrapYaw(yaw * 180 / Math.PI) };
}

export function roundPose(pose: Pose4): Pose4 {
  const round = (value: number) => Math.round(value * 10000) / 10000;
  return { tx: round(pose.tx), ty: round(pose.ty), tz: round(pose.tz), yaw_deg: wrapYaw(round(pose.yaw_deg)) };
}

export type PoseDraft = { pose: Pose4; revision: number };

export function stagePoseDraft(pose: Pose4, previous: PoseDraft | undefined, revisionAtStart: number): PoseDraft {
  return { pose: roundPose(pose), revision: previous?.revision ?? revisionAtStart };
}

export function dragReleased(
  pointerId: number | null, releaseId: number | null, disposed: boolean, interrupted = false,
): boolean {
  return !disposed && !interrupted && pointerId !== null && pointerId === releaseId;
}

export function samePose(a: Pose4, b: Pose4, eps = 1e-6): boolean {
  return Math.max(Math.abs(a.tx - b.tx), Math.abs(a.ty - b.ty), Math.abs(a.tz - b.tz),
    Math.abs(wrapYaw(a.yaw_deg - b.yaw_deg))) <= eps;
}
