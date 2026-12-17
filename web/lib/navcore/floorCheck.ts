import type { NavModel } from "./navModel.ts";

export const FLOOR_WINDOW = 3, FLOOR_HITS = 2;
export type FloorCheck = { comparing: boolean; denied: boolean; history: (string | null)[] };
export type FloorEvent =
  | { kind: "fix" }                             // fix diterima penjaga
  | { kind: "answer" }                          // server menjawab ok, belum tentu diterima
  | { kind: "other"; floorId: string | null }   // reason other_floor
  | { kind: "low_streak" }                      // inlier rendah LOW_LIGHT_STREAK kali
  | { kind: "deny" };                           // pengunjung menekan "Tidak"

export function startFloorCheck(): FloorCheck {
  return { comparing: true, denied: false, history: [] };
}

export function nextFloorCheck(check: FloorCheck, event: FloorEvent): FloorCheck {
  if (check.denied) return check;
  switch (event.kind) {
    case "deny": return { comparing: false, denied: true, history: [] };
    case "fix": return { comparing: false, denied: false, history: [] };
    case "low_streak": return { ...check, comparing: true };
    case "answer":
    case "other": {
      const floor = event.kind === "other" ? event.floorId : null;
      return { ...check, history: [...check.history, floor].slice(-FLOOR_WINDOW) };
    }
  }
}

export function suggestedFloor(check: FloorCheck): string | null {
  for (const id of check.history) {
    if (id !== null && check.history.filter(f => f === id).length >= FLOOR_HITS) return id;
  }
  return null;
}

export function floorFields(model: NavModel, floorId: string, check: FloorCheck): [string, string][] {
  if (model.version === 1 || model.floors.length < 2) return [];
  const active = model.floors.find(f => f.floorId === floorId);
  if (!active) return [];
  const fields = active.areaIds.map<[string, string]>(id => ["area_ids", id]);
  if (check.comparing) fields.push(["compare_floors", "true"]);
  return fields;
}
