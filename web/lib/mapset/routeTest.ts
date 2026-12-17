import type { XY } from "../api.ts";
import { floorsConnected, planItinerary, type Itinerary, type RouteFloor, type WalkLeg } from "../navcore/itinerary.ts";
import type { NavConnector, NavFloor, NavModel } from "../navcore/navModel.ts";
import { planRoute } from "../navcore/route.ts";
import { resolvePoints, type Connector, type Heights } from "./connector.ts";
import type { Vec3 } from "./pose.ts";

export type RouteTest = { status: "ok"; points: XY[]; lengthM: number; floorZ: number; legs?: Itinerary["legs"] }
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

// Ubah penghubung draf menjadi NavConnector dengan tinggi terisi; lewati bila ada tinggi lantai yang belum diketahui.
export function draftConnectors(connectors: readonly Connector[], heights: Heights): NavConnector[] {
  const out: NavConnector[] = [];
  for (const connector of connectors) {
    const resolved = resolvePoints(connector, heights);
    if (!resolved) continue;
    out.push({
      id: connector.id,
      name: connector.name,
      kind: connector.kind,
      points: connector.points.map((point, index) => ({
        floorId: point.floor_id,
        x: resolved[index][0],
        y: resolved[index][1],
        z: resolved[index][2],
      })),
    });
  }
  return out;
}

// Gunakan grid hasil pekerja saat ini di semua lantai, lewat perencana lintas lantai yang sama dengan /nav/.
export function draftRoute(
  floors: readonly RouteFloor[],
  connectors: readonly NavConnector[],
  floorZ: number,
  floorId: string,
  start: XY,
  goal: { floor_id: string; x: number; y: number },
): RouteTest {
  const across = goal.floor_id !== floorId;
  if (across && !floorsConnected(connectors, floorId, goal.floor_id)) return { status: "other_floor" };
  const startGrid = floors.find(f => f.floorId === floorId)?.grid ?? null;
  const goalGrid = floors.find(f => f.floorId === goal.floor_id)?.grid ?? null;
  if (!startGrid || !goalGrid) return { status: "no_floor" };
  const trip = planItinerary(
    floors,
    connectors,
    { floorId, point: start },
    { floorId: goal.floor_id, point: [goal.x, goal.y] },
  );
  if (!trip) {
    if (across && floors.some(f => f.grid === null && floorsConnected(connectors, floorId, f.floorId))) {
      return { status: "no_floor" };
    }
    return { status: across ? "other_floor" : "unreachable" };
  }
  const activeWalk = trip.legs.find((leg): leg is WalkLeg => leg.kind === "walk" && leg.floorId === floorId);
  return { status: "ok", points: activeWalk?.points ?? [], lengthM: trip.lengthM, floorZ, legs: trip.legs };
}
