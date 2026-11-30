import type { NavObjectInput } from "./commands.ts";
import type { NavObjectData, Vec3 } from "./types.ts";

const labels = {
  patch: "Tambal lantai",
  obstacle: "Penghalang",
  no_walk: "Zona larangan",
  ignore: "Abaikan serpihan",
  occluder: "Penutup oklusi",
};

export type PresetKind = keyof typeof labels;

export function presetObject(kind: PresetKind, point: Vec3, floorZ: number, n: number): NavObjectInput {
  const [x, y, z] = point;
  const name = `${labels[kind]} ${n}`;
  switch (kind) {
    case "patch":
      return { name, shape: "plane", role: "walkable", center: [x, y, floorZ], size: [1, 1, 0], yaw_deg: 0, occluder: false };
    case "obstacle":
      return { name, shape: "box", role: kind, center: [x, y, floorZ + 1], size: [1, 1, 2], yaw_deg: 0, occluder: false };
    case "no_walk":
      return { name, shape: "box", role: kind, center: [x, y, floorZ + 1], size: [2, 2, 2], yaw_deg: 0, occluder: false };
    case "ignore":
      return { name, shape: "box", role: kind, center: [x, y, z], size: [1, 1, 1], yaw_deg: 0, occluder: false };
    case "occluder":
      return { name, shape: "box", role: "none", center: [x, y, floorZ + 1], size: [1, 1, 2], yaw_deg: 0, occluder: true };
  }
}

export function allowedRoles(shape: NavObjectData["shape"]): NavObjectData["role"][] {
  return shape === "plane" ? ["walkable", "none"] : ["obstacle", "no_walk", "ignore", "none"];
}

export function nextPresetNumber(objects: NavObjectData[], kind: PresetKind): number {
  return 1 + objects.filter((object) => object.name.startsWith(labels[kind])).length;
}

export function objectKey(serverId: number): string {
  return `s${serverId}`;
}

export function clampYaw(deg: number): number {
  return Math.max(-180, Math.min(180, deg));
}

export function validObject(object: NavObjectInput): boolean {
  const { name, center, size, role, shape, yaw_deg, occluder } = object;
  const [x, y, z] = size;
  const length = Array.from(name.trim()).length;
  return length >= 1 && length <= 80 &&
    (shape === "plane" || shape === "box") &&
    allowedRoles(shape).includes(role) &&
    typeof occluder === "boolean" &&
    center.length === 3 && center.every(Number.isFinite) &&
    size.length === 3 && size.every(Number.isFinite) &&
    x > 0 && x <= 100 && y > 0 && y <= 100 &&
    (shape === "plane" ? z === 0 : z > 0 && z <= 20) &&
    Number.isFinite(yaw_deg) && Math.abs(yaw_deg) <= 360;
}
