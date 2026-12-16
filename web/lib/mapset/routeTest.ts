import type { XY } from "../api.ts";
import type { NavFloor, NavModel } from "../navcore/navModel.ts";
import { planRoute } from "../navcore/route.ts";
import type { Vec3 } from "./pose.ts";

export type RouteTest = { status: "ok"; points: XY[]; lengthM: number; floorZ: number }
  | { status: "unreachable" | "no_floor" | "other_floor" | "unsaved_pose" };

export function routeFloor(model: NavModel, areaId: string): NavFloor | null {
  return model.floors.find(f => f.areaIds.includes(areaId)) ?? null;
}

export function testRoute(model: NavModel, start: { areaId: string; point: Vec3 }, targetKey: string, hasDrafts: boolean): RouteTest {
  if (hasDrafts) return { status: "unsaved_pose" };
  const floor = routeFloor(model, start.areaId);
  if (!floor?.grid || floor.floorZ === null) return { status: "no_floor" };
  const target = floor.targets.find(t => t.key === targetKey);
  if (!target) return { status: "other_floor" };
  const route = planRoute(floor.grid, [start.point[0], start.point[1]], [target.x, target.y]);
  return route ? { status: "ok", ...route, floorZ: floor.floorZ } : { status: "unreachable" };
}

// Gunakan grid hasil pekerja saat ini, termasuk ketika klik awal berada di tambalan.
export function draftRoute(grid: NonNullable<NavFloor["grid"]> | null, floorZ: number, floorId: string,
  start: XY, goal: { floor_id: string; x: number; y: number }): RouteTest {
  if (goal.floor_id !== floorId) return { status: "other_floor" };
  if (!grid) return { status: "no_floor" };
  const route = planRoute(grid, start, [goal.x, goal.y]);
  return route ? { status: "ok", ...route, floorZ } : { status: "unreachable" };
}
