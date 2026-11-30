import type { NavObjectInput } from "./commands.ts";
import type { NavObjectData, Vec3 } from "./types.ts";
import type { NavCheck, NavGrid, Room, RoomIssue, XY } from "../api.ts";
import { cellOn, decodeBits } from "../walkable.ts";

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

export function roomKey(roomId: number): string {
  return `room:${roomId}`;
}

/** Nama POI valid seperti `Name` di server: dipangkas, 1 sampai 80 code point. */
export function validRoomName(name: string): boolean {
  const length = [...name.trim()].length;
  return length >= 1 && length <= 80;
}

/** Nama sudah dipakai POI lain di area (server membandingkan persis, setelah dipangkas). */
export function roomNameTaken(rooms: Room[], name: string, exceptId?: number): boolean {
  const trimmed = name.trim();
  return rooms.some((room) => room.id !== exceptId && room.name === trimmed);
}

/** Titik (kerangka G) berada di atas jejak mesh; klik di luar jejak tidak boleh menaruh apa pun. */
export function withinFootprint([x, y]: readonly number[], bounds: { min: Vec3; max: Vec3 }): boolean {
  return x >= bounds.min[0] && x <= bounds.max[0] && y >= bounds.min[1] && y <= bounds.max[1];
}

/** Tujuan uji rute yang masih ada; POI yang dihapus atau dibuat ulang dengan id baru tidak lagi dipilih. */
export function routeTargetId(rooms: Room[], id: number | null): number | null {
  return id !== null && rooms.some((room) => room.id === id) ? id : null;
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

export function publishSummary(
  prev: Pick<NavGrid, "width" | "height" | "cell_m" | "origin" | "bits"> | null,
  next: NavGrid,
): { kind: "first" } | { kind: "geometry_changed" } | { kind: "diff"; added: number; removed: number } {
  if (!prev) return { kind: "first" };
  if (prev.width !== next.width || prev.height !== next.height || prev.cell_m !== next.cell_m ||
      prev.origin[0] !== next.origin[0] || prev.origin[1] !== next.origin[1]) {
    return { kind: "geometry_changed" };
  }
  const before = decodeBits(prev.bits);
  const after = decodeBits(next.bits);
  let added = 0;
  let removed = 0;
  for (let i = 0; i < next.width * next.height; i++) {
    const change = cellOn(after, i) - cellOn(before, i);
    if (change === 1) added++;
    if (change === -1) removed++;
  }
  return { kind: "diff", added, removed };
}

export const HIDE_ISLAND_M2 = 0.25;

export type Problem = {
  key: string;
  kind: RoomIssue["kind"] | "island";
  roomId?: number;
  center: XY | null;
  areaM2?: number;
};

export function problemList(
  check: Pick<NavCheck, "room_issues" | "islands">, hideBelowM2 = HIDE_ISLAND_M2,
): Problem[] {
  const problems: Problem[] = check.room_issues.map((issue, index) => ({
    key: `room-${issue.room_id}-${issue.kind}-${index}`,
    kind: issue.kind,
    ...(issue.room_id === null ? {} : { roomId: issue.room_id }),
    center: null,
  }));
  const largest = check.islands.reduce((best, island, index, islands) =>
    best < 0 || island.area_m2 > islands[best].area_m2 ? index : best, -1);
  check.islands.forEach((island, index) => {
    if (index !== largest && island.area_m2 >= hideBelowM2) {
      problems.push({ key: `island-${index}`, kind: "island", center: island.center, areaM2: island.area_m2 });
    }
  });
  return problems;
}
