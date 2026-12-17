import type { Vec3 } from "./frame.ts";

export const STOP_REACHED_M = 1.5, LEAVE_M = 3, LEAVE_HEIGHT_M = 0.7, KEEP_M = 2, DEFAULT_EYE_M = 1.5;

function horizontal(user: Vec3, stop: Vec3): number {
  return Math.hypot(user[0] - stop[0], user[1] - stop[1]);
}

export function reachedStop(user: Vec3, stop: Vec3): boolean {
  return horizontal(user, stop) <= STOP_REACHED_M;
}

export function leftStop(user: Vec3, stop: Vec3, eyeM: number): boolean {
  return horizontal(user, stop) > LEAVE_M && Math.abs(user[2] - (stop[2] + eyeM)) <= LEAVE_HEIGHT_M + 1e-9;
}

export type Placement = { kind: "keep" | "snap"; shiftM: Vec3 } | { kind: "reset" };
export function placeOnFloor(input: {
  user: Vec3; stop: Vec3; eyeM: number; tracked: boolean; ride: "stairs" | "elevator";
}): Placement {
  const { user, stop, eyeM, tracked, ride } = input;
  if (!tracked || ride === "elevator") return { kind: "reset" };
  const dz = stop[2] + eyeM - user[2];
  if (horizontal(user, stop) <= KEEP_M) return { kind: "keep", shiftM: [0, 0, dz] };
  return { kind: "snap", shiftM: [stop[0] - user[0], stop[1] - user[1], dz] };
}
