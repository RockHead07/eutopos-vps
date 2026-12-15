import type { MapSetAssets, MapSetEntry, MapSetGrid, NavGrid, Room } from "../api.ts";
import type { ClipboardItem } from "../editorClipboard.ts";
import { publishSummary } from "../navbake/editorLogic.ts";
import type { NavObjectData } from "../navbake/types.ts";
import { cellOn } from "../walkable.ts";
import { applyPose, composePose, inversePose, wrapYaw, type Pose4 } from "./pose.ts";

export const SAME_FLOOR_M = 1.0;
export const LEAK_MIN_M2 = 0.1;

export function relativePose(active: Pose4, other: Pose4): Pose4 {
  return composePose(inversePose(active), other);
}

export function poseUsable(entry: Pick<MapSetEntry, "applied" | "freshness">): boolean {
  return !!entry.applied && (entry.freshness === "ok" || entry.freshness === "reference_changed");
}

export function sameFloor(activeFloorZ: number | null, otherFloorZ: number | null, toActive: Pose4): boolean {
  return activeFloorZ !== null && otherFloorZ !== null &&
    Math.abs(otherFloorZ + toActive.tz - activeFloorZ) <= SAME_FLOOR_M;
}

export function carryItem(item: ClipboardItem, toActive: Pose4): ClipboardItem {
  if (item.kind === "room") {
    const [x, y] = applyPose(toActive, [item.room.x, item.room.y, 0]);
    return { ...item, room: { ...item.room, x, y } };
  }
  if (item.kind !== "nav-object") return item;
  const { center, yaw_deg } = item.object;
  const [x, y] = applyPose(toActive, center);
  // pasteObject menyesuaikan tinggi terhadap lantai tujuan.
  return { ...item, object: { ...item.object, center: [x, y, center[2]], yaw_deg: wrapYaw(yaw_deg + toActive.yaw_deg) } };
}

export type PublishedGrid = { grid: MapSetGrid; bits: Uint8Array };

function openArea(object: NavObjectData, toActive: Pose4, { grid, bits }: PublishedGrid) {
  const [w, h] = object.size;
  const [tx, ty, tz] = object.center;
  const toOther = composePose(inversePose(toActive), { tx, ty, tz, yaw_deg: object.yaw_deg });
  const { cell_m: step, width, height, origin } = grid;
  if (!(step > 0)) return 0;
  // Sampel di tengah tiap potongan tapak. Potongan tepi bisa lebih kecil dari satu sel.
  let area = 0;
  for (let u = 0; u < w; u += step) {
    const du = Math.min(step, w - u);
    for (let v = 0; v < h; v += step) {
      const dv = Math.min(step, h - v);
      const [x, y] = applyPose(toOther, [u + (du - w) / 2, v + (dv - h) / 2, 0]);
      const col = Math.floor((x - origin[0]) / step), row = Math.floor((y - origin[1]) / step);
      if (col >= 0 && col < width && row >= 0 && row < height && cellOn(bits, row * width + col)) area += du * dv;
    }
  }
  return area;
}

export function leakyObstacles(objects: ReadonlyMap<string, NavObjectData>, floorZ: number, agentHeightM: number,
  others: { label: string; toActive: Pose4; walkable: PublishedGrid }[]) {
  const rows: { key: string; name: string; label: string; areaM2: number }[] = [];
  for (const [key, object] of objects) {
    if (object.role !== "obstacle" && object.role !== "no_walk") continue;
    const half = object.size[2] / 2;
    if (object.center[2] - half > floorZ + agentHeightM || object.center[2] + half < floorZ) continue;
    for (const { label, toActive, walkable } of others) {
      const areaM2 = openArea(object, toActive, walkable);
      if (areaM2 + 1e-9 >= LEAK_MIN_M2) rows.push({ key, name: object.name, label, areaM2 });
    }
  }
  return rows;
}

export function unpublished(grid: NavGrid, rooms: Room[], published: MapSetAssets["walkable"]): boolean {
  const summary = publishSummary(published, grid);
  if (summary.kind !== "diff" || summary.added || summary.removed) return true;
  const targets = new Map(published?.targets?.map(target => [target.id, target]));
  return targets.size !== rooms.length || rooms.some(room => {
    const target = targets.get(`R${room.id}`);
    return !target || target.name !== room.name || target.x !== room.x || target.y !== room.y;
  });
}
