import type { Connector } from "./connector.ts";
import type { NavObjectData } from "../navbake/types";

export type Floor = { id: string; name: string; order_index: number; floor_z: number | null };
export type Poi = {
  id: string; floor_id: string; name: string; category: string; aliases: string[]; x: number; y: number;
  featured?: boolean;
};
export type SetObject = Omit<NavObjectData, "id"> & { id: string; floor_id: string };
export type Content = { revision: number; floors: Floor[]; pois: Poi[]; objects: SetObject[]; connectors: Connector[] };
type Row = Floor | Poi | SetObject | Connector;
type Kind = "floor" | "poi" | "object" | "connector";
export type Op = { op: "put"; kind: Kind; id: string; value: Record<string, unknown> }
  | { op: "delete"; kind: Kind; id: string };

// Urutan lama hanya dibutuhkan undo lokal, tidak ikut ke JSON.
const index = Symbol("index");
type Restore = Op & { [index]?: number };

export function duplicatePoi(source: Poi, id: string, floorId: string, name: string, delta: number): Poi {
  return {
    ...source,
    id,
    floor_id: floorId,
    name,
    aliases: [...source.aliases],
    x: source.x + delta,
    y: source.y + delta,
    featured: false,
  };
}

export function put(kind: Kind, { id, ...value }: Row): Op {
  return { op: "put", kind, id, value };
}

export function applyOps(content: Content, ops: Op[]): Content {
  const next = { ...content };
  for (const op of ops as Restore[]) {
    const key = `${op.kind}s` as const;
    const rows: (Row)[] = next[key].slice();
    const i = rows.findIndex(row => row.id === op.id);
    if (op.op === "delete") {
      if (i >= 0) rows.splice(i, 1);
    } else {
      rows.splice(i >= 0 ? i : op[index] ?? rows.length, i >= 0 ? 1 : 0,
        { ...op.value, id: op.id } as Row);
    }
    Object.assign(next, { [key]: rows });
  }
  return next;
}

export function inverseOps(before: Content, ops: Op[]): Op[] {
  const inverse: Restore[] = [];
  for (const op of ops) {
    const rows = before[`${op.kind}s`];
    const i = rows.findIndex(row => row.id === op.id);
    if (i >= 0) inverse.push({ ...put(op.kind, rows[i]), [index]: i });
    else if (op.op === "put") inverse.push({ op: "delete", kind: op.kind, id: op.id });
    before = applyOps(before, [op]);
  }
  return inverse.reverse();
}
