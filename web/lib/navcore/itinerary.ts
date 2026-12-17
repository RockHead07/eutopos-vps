import type { Vec2, Vec3 } from "./frame.ts";
import type { NavConnector } from "./navModel.ts";
import { planRoute, type WalkGrid } from "./route.ts";

export const ELEVATOR_COST_M = 15;
export type Place = { floorId: string; point: Vec2 };
export type RouteFloor = { floorId: string; grid: WalkGrid | null };
export type WalkLeg = { kind: "walk"; floorId: string; points: Vec2[]; lengthM: number };
export type RideLeg = {
  kind: "ride"; connector: NavConnector; fromFloorId: string; toFloorId: string; path: Vec3[]; lengthM: number; up: boolean;
};
export type Itinerary = { legs: (WalkLeg | RideLeg)[]; lengthM: number };

export function floorsConnected(connectors: readonly NavConnector[], from: string, to: string): boolean {
  const reached = new Set([from]);
  for (const id of reached) {
    if (id === to) return true;
    for (const c of connectors) {
      if (!c.points.some(p => p.floorId === id)) continue;
      for (const p of c.points) if (p.floorId !== null) reached.add(p.floorId);
    }
  }
  return false;
}

type Stop = Place & { connector: NavConnector; index: number };

function ride(from: Stop, to: Stop): RideLeg {
  const { connector } = from;
  const points = connector.points;
  const stops = connector.kind === "elevator" ? [points[from.index], points[to.index]]
    : from.index === 0 ? points : [...points].reverse();
  const path = stops.map(({ x, y, z }): Vec3 => [x, y, z]);
  let lengthM = 0;
  if (connector.kind === "stairs") {
    for (let i = 1; i < path.length; i++) {
      const [x, y, z] = path[i - 1];
      lengthM += Math.hypot(path[i][0] - x, path[i][1] - y, path[i][2] - z);
    }
  }
  return { kind: "ride", connector, fromFloorId: from.floorId, toFloorId: to.floorId,
    path, lengthM, up: path[path.length - 1][2] > path[0][2] };
}

export function planItinerary(
  floors: readonly RouteFloor[], connectors: readonly NavConnector[], start: Place, goal: Place,
): Itinerary | null {
  const grids = new Map(floors.map(f => [f.floorId, f.grid]));
  const cache = new Map<string, WalkLeg | null>();
  function walk(a: Place, b: Place): WalkLeg | null {
    const grid = grids.get(a.floorId);
    if (!grid || a.floorId !== b.floorId) return null;
    const key = JSON.stringify([a.floorId, a.point, b.point]);
    if (!cache.has(key)) {
      const route = planRoute(grid, a.point, b.point);
      const leg: WalkLeg | null = route && { kind: "walk", floorId: a.floorId, ...route };
      cache.set(key, leg);
      cache.set(JSON.stringify([a.floorId, b.point, a.point]), leg && { ...leg, points: [...leg.points].reverse() });
    }
    return cache.get(key)!;
  }

  const direct = walk(start, goal);
  if (direct) return { legs: [direct], lengthM: direct.lengthM };
  const stops: Stop[] = [];
  for (const connector of connectors) {
    connector.points.forEach(({ floorId, x, y }, index) => {
      if (floorId !== null && grids.get(floorId)) stops.push({ connector, index, floorId, point: [x, y] });
    });
  }

  // Dijkstra: dari awal atau titik turun, jalan ke tujuan atau ke titik naik berikutnya.
  // Pisahkan biaya lift dari panjang yang ditampilkan kepada pengunjung.
  const pending = new Set<Place>([start, ...stops, goal]);
  const costs = new Map<Place, number>([[start, 0]]);
  const previous = new Map<Place, { from: Place; legs: Itinerary["legs"] }>();
  while (pending.size) {
    let current: Place | undefined, best = Infinity;
    for (const node of pending) {
      const cost = costs.get(node) ?? Infinity;
      if (cost < best) { current = node; best = cost; }
    }
    if (!current) return null;
    if (current === goal) {
      const legs: Itinerary["legs"] = [];
      let node = goal;
      while (node !== start) {
        const edge = previous.get(node)!;
        legs.unshift(...edge.legs);
        node = edge.from;
      }
      return { legs, lengthM: legs.reduce((sum, leg) => sum + leg.lengthM, 0) };
    }
    pending.delete(current);
    const from = current;
    const relax = (to: Place, cost: number, ...legs: Itinerary["legs"]) => {
      if (best + cost >= (costs.get(to) ?? Infinity)) return;
      costs.set(to, best + cost);
      previous.set(to, { from, legs });
    };
    const last = walk(from, goal);
    if (last) relax(goal, last.lengthM, last);
    for (const entry of stops) {
      const first = walk(from, entry);
      if (!first) continue;
      for (const exit of stops) {
        if (exit.connector !== entry.connector || exit === entry || !pending.has(exit)) continue;
        const next = ride(entry, exit);
        relax(exit, first.lengthM + (entry.connector.kind === "elevator" ? ELEVATOR_COST_M : next.lengthM), first, next);
      }
    }
  }
  return null;
}
