import type { Vec3 } from "./pose.ts";

export type ConnectorPoint = { floor_id: string | null; x: number; y: number; z: number | null };
export type Connector = { id: string; name: string; kind: "stairs" | "elevator"; points: ConnectorPoint[] };
export type Heights = ReadonlyMap<string, number>;               // tinggi lantai M per floor_id
export type Segment = { from: number; riseM: number; runM: number; lengthM: number; slopeDeg: number };

export const flat = (riseM: number) => Math.abs(riseM) <= 0.01 + 1e-12;

export function newConnector(
  id: string, name: string, kind: Connector["kind"], a: ConnectorPoint, b: ConnectorPoint, heights: Heights,
): Connector {
  if (kind === "elevator") return { id, name, kind, points: [a, b] };
  const z = ((heights.get(a.floor_id!) ?? 0) + (heights.get(b.floor_id!) ?? 0)) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  const stacked = Math.hypot(dx, dy) < 1;
  const landing = (t: number, offset: number) => ({
    floor_id: null, z,
    x: stacked ? (a.x + b.x) / 2 + offset : a.x + t * dx,
    y: stacked ? (a.y + b.y) / 2 : a.y + t * dy,
  });
  return { id, name, kind, points: [a, landing(0.35, -0.5), landing(0.65, 0.5), b] };
}

export function resolvePoints(c: Connector, heights: Heights): Vec3[] | null {
  const points: Vec3[] = [];
  for (const p of c.points) {
    const z = p.floor_id === null ? p.z : heights.get(p.floor_id);
    if (z == null) return null;
    points.push([p.x, p.y, z]);
  }
  return points;
}

export function segments(c: Connector, heights: Heights): Segment[] {
  const points = resolvePoints(c, heights);
  if (!points) return [];
  return points.slice(1).map(([x, y, z], from) => {
    const a = points[from];
    const runM = Math.hypot(x - a[0], y - a[1]), riseM = z - a[2];
    return { from, riseM, runM, lengthM: Math.hypot(riseM, runM),
      slopeDeg: Math.atan2(Math.abs(riseM), runM) * 180 / Math.PI };
  });
}

export function movePoint(c: Connector, index: number, [x, y, z]: Vec3): Connector {
  const p = c.points[index];
  if (!p) return c;
  const points = c.points.slice();
  points[index] = { ...p, x, y, z: p.floor_id === null ? z : null };
  // Rangkaian titik pada bordes yang sama tetap datar saat tingginya diubah.
  if (p.z !== null && p.z !== z) {
    for (const step of [-1, 1]) {
      for (let i = index + step; i >= 0 && i < points.length; i += step) {
        const q = c.points[i];
        if (q.z === null || !flat(q.z - c.points[i - step].z!)) break;
        points[i] = { ...q, z };
      }
    }
  }
  return { ...c, points };
}

export function addPoint(c: Connector, after: number, heights: Heights): Connector {
  if (c.kind !== "stairs" || c.points.length >= 20) return c;
  const resolved = resolvePoints(c, heights);
  if (!resolved?.[after] || !resolved[after + 1]) return c;
  const [x, y, z] = resolved[after], b = resolved[after + 1];
  const points = c.points.slice();
  points.splice(after + 1, 0, { floor_id: null, x: (x + b[0]) / 2, y: (y + b[1]) / 2, z: (z + b[2]) / 2 });
  return { ...c, points };
}

export function removePoint(c: Connector, index: number): Connector | null {
  if (!c.points[index] || c.points.length <= 2 || (c.kind === "stairs" && c.points[index].floor_id !== null)) return null;
  return { ...c, points: c.points.filter((_, i) => i !== index) };
}

export function setKind(c: Connector, kind: Connector["kind"], heights: Heights): Connector {
  return kind === c.kind ? c : newConnector(c.id, c.name, kind, c.points[0], c.points[c.points.length - 1], heights);
}

export function addStop(c: Connector, floorId: string): Connector {
  if (c.kind !== "elevator" || c.points.length >= 20 || touches(c, floorId)) return c;
  return { ...c, points: [...c.points, { ...c.points[0], floor_id: floorId }] };
}

export function touches(c: Connector, floorId: string): boolean {
  return c.points.some(p => p.floor_id === floorId);
}
