import { ApiError, type MapSetAssets, type Room, type WalkableData, type XY } from "../api.ts";
import type { TranslationKey } from "../i18n/en.ts";
import { applyPose, inversePose, type Pose4 } from "./pose.ts";

export type RoomChange = { added: number; changed: number; removed: number };

export function roomToM(room: Pick<Room, "x" | "y">, pose: Pose4): XY {
  const [x, y] = applyPose(pose, [room.x, room.y, 0]);
  return [x, y];
}

export function roomToG(pointM: XY, pose: Pose4): XY {
  const [x, y] = applyPose(inversePose(pose), [...pointM, 0]);
  return [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
}

export function roomChange(rooms: Room[], published: MapSetAssets["walkable"]): RoomChange {
  const targets = new Map(published?.targets?.map(target => [target.id, target]));
  let added = 0, changed = 0;
  for (const room of rooms) {
    const key = `R${room.id}`;
    const target = targets.get(key);
    if (!target) added++;
    else if (target.name !== room.name || target.x !== room.x || target.y !== room.y) changed++;
    targets.delete(key);
  }
  return { added, changed, removed: targets.size };
}

export function hasChange({ added, changed, removed }: RoomChange): boolean {
  return added + changed + removed > 0;
}

export function publishBlock(state: Pick<WalkableData, "source" | "bake_state">): TranslationKey | null {
  if (state.source === "scan") return "editor3d.mapset.roomsScan";
  return state.bake_state === "fresh" ? null : "editor3d.mapset.roomsNeedBake";
}

export function publishFailure(error: unknown): TranslationKey {
  if (error instanceof ApiError && error.status === 409) {
    if (error.message === "bake is stale: bake again") return "editor3d.mapset.roomsNeedBake";
    if (error.message === "add a room first") return "editor3d.failure.publishNoRoom";
  }
  return "editor3d.failure.publish";
}

export function settleRooms(local: Room[], incoming: Room[], generationAtRequest: number, generation: number): Room[] {
  return generationAtRequest === generation ? incoming : local;
}
