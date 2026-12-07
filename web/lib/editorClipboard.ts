import type { LinkEndpoint, NavLinkData, NavObjectInput } from "./api.ts";
import type { Pose4 } from "./mapset/pose.ts";
import { validObject, validRoomName } from "./navbake/editorLogic.ts";
import type { Vec3 } from "./navbake/types.ts";

export type ClipboardItem = { v: 1; cut?: boolean } & (
  | { kind: "nav-object"; area_id: string; floor_z: number | null; object: NavObjectInput }
  | { kind: "room"; area_id: string; room: { name: string; x: number; y: number } }
  | { kind: "link"; map_set_id: number; link: Omit<NavLinkData, "id"> }
  | { kind: "pose"; map_set_id: number; entry_id: number; pose: Pose4 }
);

export const CLIPBOARD_KEY = "eutopos.editor.clipboard";
export const PASTE_OFFSET_M = 0.5;

export const clipboardStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
};

const fields = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const id = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const vector = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

function endpoint(value: unknown): value is LinkEndpoint {
  const p = fields(value);
  return !!p && text(p.area_id) && [p.x, p.y, p.z].every(Number.isFinite);
}

function validItem(value: unknown): value is ClipboardItem {
  const item = fields(value);
  if (!item || item.v !== 1 || (item.cut !== undefined && typeof item.cut !== "boolean")) return false;
  switch (item.kind) {
    case "nav-object": {
      const object = fields(item.object);
      return text(item.area_id) && (item.floor_z === null || Number.isFinite(item.floor_z)) &&
        !!object && text(object.name) && vector(object.center) && vector(object.size) &&
        validObject(object as NavObjectInput);
    }
    case "room": {
      const room = fields(item.room);
      return text(item.area_id) && !!room && text(room.name) && validRoomName(room.name) &&
        [room.x, room.y].every(Number.isFinite);
    }
    case "link": {
      const link = fields(item.link);
      return id(item.map_set_id) && !!link && text(link.name) && [...link.name.trim()].length <= 100 &&
        (link.kind === "stairs" || link.kind === "elevator") &&
        endpoint(link.a) && endpoint(link.b) && link.a.area_id !== link.b.area_id &&
        typeof link.bidirectional === "boolean" && typeof link.cost_factor === "number" &&
        Number.isFinite(link.cost_factor) && link.cost_factor > 0;
    }
    case "pose": {
      const pose = fields(item.pose);
      return id(item.map_set_id) && id(item.entry_id) && !!pose &&
        [pose.tx, pose.ty, pose.tz, pose.yaw_deg].every(Number.isFinite);
    }
    default: return false;
  }
}

export function writeClipboard(storage: Pick<Storage, "setItem">, item: ClipboardItem): boolean {
  try {
    if (!validItem(item)) return false;
    storage.setItem(CLIPBOARD_KEY, JSON.stringify(item));
    return true;
  } catch {
    return false;
  }
}

export function readClipboard(storage: Pick<Storage, "getItem">): ClipboardItem | null {
  try {
    const raw = storage.getItem(CLIPBOARD_KEY);
    const item: unknown = raw === null ? null : JSON.parse(raw);
    return validItem(item) ? item : null;
  } catch {
    return null;
  }
}

export function afterPaste(item: ClipboardItem): ClipboardItem {
  return { ...item, cut: false };
}

export function replaceClipboard(storage: Pick<Storage, "getItem" | "setItem">,
  previous: ClipboardItem, item: ClipboardItem): boolean {
  // Operasi server bisa selesai setelah papan salin diganti di tab lain.
  return JSON.stringify(readClipboard(storage)) === JSON.stringify(previous) && writeClipboard(storage, item);
}

function numberedCopyName(name: string, taken: readonly string[], maxLength: number): string {
  const trimmed = name.trim();
  const match = / (\d+)$/.exec(trimmed);
  const previous = match ? BigInt(match[1]) : 0n;
  const base = previous > 0n && match ? trimmed.slice(0, match.index).trimEnd() : trimmed;
  const chars = [...base];
  const existing = new Set(taken.map((value) => value.trim()));
  for (let n = previous > 0n ? previous + 1n : 2n; ; n++) {
    const suffix = ` ${n}`;
    const candidate = chars.slice(0, maxLength - suffix.length).join("") + suffix;
    if (!existing.has(candidate)) return candidate;
  }
}

export function copyName(name: string, taken: readonly string[]): string {
  return numberedCopyName(name, taken, 80);
}

export function pasteObject(item: Extract<ClipboardItem, { kind: "nav-object" }>, targetAreaId: string,
  targetFloorZ: number | null, takenNames: readonly string[]): NavObjectInput {
  const { name, shape, role, occluder, center: [x, y, z], size, yaw_deg } = item.object;
  const sameArea = targetAreaId === item.area_id;
  const copyInArea = sameArea && !item.cut;
  const center: Vec3 = [x + (copyInArea ? PASTE_OFFSET_M : 0), y, z];
  if (!sameArea && targetFloorZ !== null) {
    if (shape === "plane") center[2] = targetFloorZ;
    else if (item.floor_z !== null) center[2] = z - item.floor_z + targetFloorZ;
  }
  return {
    name: copyInArea || takenNames.includes(name) ? copyName(name, takenNames) : name,
    shape, role, occluder, center, size: [...size], yaw_deg,
  };
}

export function pasteRoom(item: Extract<ClipboardItem, { kind: "room" }>, targetAreaId: string,
  takenNames: readonly string[]): { name: string; x: number; y: number } {
  const { name, x, y } = item.room;
  const copyInArea = targetAreaId === item.area_id && !item.cut;
  return {
    name: copyInArea || takenNames.includes(name) ? copyName(name, takenNames) : name,
    x: x + (copyInArea ? PASTE_OFFSET_M : 0), y,
  };
}

export function withRecentLink(links: NavLinkData[], recent: NavLinkData | null): NavLinkData[] {
  return recent && !links.some((link) => link.id === recent.id) ? [...links, recent] : links;
}

export function pasteLink(item: Extract<ClipboardItem, { kind: "link" }>, mapSetId: number,
  memberAreaIds: readonly string[], takenNames: readonly string[]):
  { ok: true; body: Omit<NavLinkData, "id"> } | { ok: false; reason: "other_map_set" | "not_members" } {
  if (item.map_set_id !== mapSetId) return { ok: false, reason: "other_map_set" };
  const { name, kind, a, b, bidirectional, cost_factor } = item.link;
  if (!memberAreaIds.includes(a.area_id) || !memberAreaIds.includes(b.area_id)) {
    return { ok: false, reason: "not_members" };
  }
  const offset = ({ area_id, x, y, z }: LinkEndpoint): LinkEndpoint =>
    ({ area_id, x: x + (item.cut ? 0 : PASTE_OFFSET_M), y, z });
  const nextName = item.cut && !takenNames.includes(name) ? name : numberedCopyName(name, takenNames, 100);
  return { ok: true, body: { name: nextName, kind,
    a: offset(a), b: offset(b), bidirectional, cost_factor } };
}
