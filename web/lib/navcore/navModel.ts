import { categories } from "../mapset/poiFilter.ts";
import { gToXr, type Alignment } from "./frame.ts";
import { decodeWalkable, type WalkGrid, type WalkTarget } from "./route.ts";

const knownCategories = new Set<string>(categories);

export type MemberPose = { tx: number; ty: number; tz: number; yawDeg: number };
export type NavTarget = WalkTarget & {
  key: string; label: string; floorId: string;
  category?: string; aliases?: string[]; featured?: boolean;
};
export type NavMember = {
  areaId: string | null; label: string; mapVersion: number | null; floorId: string | null; floorZ: number | null;
  pose: MemberPose; occluderUrl: string | null;
};
export type NavFloor = {
  floorId: string; label: string; floorZ: number | null; areaIds: string[]; grid: WalkGrid | null; targets: NavTarget[];
};
export type NavConnector = {
  id: string; name: string; kind: "stairs" | "elevator"; points: { floorId: string | null; x: number; y: number; z: number }[];
};
type RawConnector = Omit<NavConnector, "points"> & {
  points: { floor_id: string | null; x: number; y: number; z: number }[];
};
type Issue = Record<string, unknown>;
export type NavModel = {
  connectors: NavConnector[]; stairGuidance: "text" | "arrows";
  version: 1 | 2; mapSetRevision: string | null; floors: NavFloor[]; members: NavMember[]; issues: Issue[];
};

type RawFloor = {
  floor_id: string; label: string; floor_z: number | null; area_ids: string[];
  walkable?: Parameters<typeof decodeWalkable>[0] | null; issues?: Issue[];
};
type RawMember = {
  area_id: string; label: string; map_version: number; floor_id: string | null; floor_z: number | null;
  pose: { tx: number; ty: number; tz: number; yaw_deg: number }; occluder: boolean;
};

// Tujuan tetap tersedia untuk pin walau bit grid rusak.
function readFloor(raw: RawFloor, members: NavMember[]): NavFloor {
  const { floor_id: floorId, walkable } = raw;
  let grid: WalkGrid | null = null;
  try {
    if (walkable) grid = decodeWalkable(walkable);
  } catch {
    grid = null;
  }
  const points: (WalkTarget & {
    area_id?: string; category?: unknown; aliases?: unknown; featured?: unknown;
  })[] = Array.isArray(walkable?.targets)
    ? walkable.targets.filter(t => typeof t?.name === "string" && t.name.length > 0 && Number.isFinite(t.x) && Number.isFinite(t.y))
    : [];
  const names = new Map<string, number>();
  for (const t of points) names.set(t.name, (names.get(t.name) ?? 0) + 1);
  const targets = points.map(({ id, name, x, y, area_id, category, aliases, featured }) => {
    const areaId = area_id ?? raw.area_ids[0] ?? "";
    const member = members.find(m => m.areaId === areaId);
    const label = names.get(name)! > 1 && member?.label ? `${name} (${member.label})` : name;
    const target: NavTarget = { key: `${floorId}/${areaId}/${id ?? name}`, id, name, label, x, y, floorId };
    if (typeof category === "string" && knownCategories.has(category)) target.category = category;
    if (Array.isArray(aliases)) {
      const unique = new Map<string, string>();
      for (const item of aliases) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim();
        const lower = trimmed.toLowerCase();
        if (trimmed && !unique.has(lower)) unique.set(lower, trimmed);
      }
      if (unique.size > 0) target.aliases = [...unique.values()];
    }
    if (featured === true) target.featured = true;
    return target;
  }).sort((a, b) => a.label.localeCompare(b.label, "id") || a.key.localeCompare(b.key, "id"));
  return { floorId, label: raw.label, floorZ: raw.floor_z, areaIds: raw.area_ids, grid, targets };
}

export function modelFromNavgraph(raw: unknown): NavModel {
  const graph = raw as { area_id?: string | null; map_version?: number | null; floor_z?: number | null; walkable?: RawFloor["walkable"] };
  const member: NavMember = {
    areaId: graph.area_id ?? null, label: "", mapVersion: graph.map_version ?? null, floorId: "v1", floorZ: graph.floor_z ?? null,
    pose: { tx: 0, ty: 0, tz: 0, yawDeg: 0 }, occluderUrl: "/occluder.bin",
  };
  const floor = readFloor({
    floor_id: "v1", label: "", floor_z: member.floorZ, area_ids: member.areaId ? [member.areaId] : [], walkable: graph.walkable,
  }, [member]);
  return { version: 1, connectors: [], stairGuidance: "text", mapSetRevision: null, floors: [floor], members: [member], issues: [] };
}

export function modelFromNavV2(raw: unknown): NavModel {
  const data = raw as { connectors?: RawConnector[]; stair_guidance?: string;
    contract_version: number; map_set_revision: string; floors: RawFloor[]; members: RawMember[]; issues?: Issue[] };
  if (data?.contract_version !== 2 || !Array.isArray(data.floors) || !Array.isArray(data.members)) {
    throw new Error("Kontrak navigasi MapSet tidak sah");
  }
  const members = data.members.map(m => ({
    areaId: m.area_id, label: m.label, mapVersion: m.map_version, floorId: m.floor_id, floorZ: m.floor_z,
    pose: { tx: m.pose.tx, ty: m.pose.ty, tz: m.pose.tz, yawDeg: m.pose.yaw_deg },
    occluderUrl: m.occluder === true ? `/v2/occluder.bin?area_id=${encodeURIComponent(m.area_id)}` : null,
  }));
  const floors = data.floors.filter(f => f.area_ids.length > 0).map(f => readFloor(f, members));
  const issues = [...(data.issues ?? []), ...data.floors.flatMap(f =>
    (f.issues ?? []).map(issue => ({ ...issue, floor_id: f.floor_id })))];
  const visible = new Set(floors.map(f => f.floorId));
  const connectors: NavConnector[] = [];
  for (const c of data.connectors ?? []) {
    const points = c.points.filter(p => p.floor_id === null || visible.has(p.floor_id))
      .map(({ floor_id, x, y, z }) => ({ floorId: floor_id, x, y, z }));
    if (points.length < 2 || (c.kind === "stairs" && points.length !== c.points.length)) continue;
    connectors.push({ id: c.id, name: c.name, kind: c.kind, points });
  }
  const stairGuidance = data.stair_guidance === "arrows" ? "arrows" : "text";
  return { version: 2, mapSetRevision: data.map_set_revision, floors, members, issues, connectors, stairGuidance };
}

export async function loadNavModel(get: (url: string) => Promise<Response>, forceV1 = false): Promise<NavModel> {
  if (!forceV1) {
    const response = await get("/v2/nav");
    if (response.ok) return modelFromNavV2(await response.json());
    if (response.status !== 404) throw new Error(`http_${response.status}`);
  }
  const response = await get("/navgraph");
  if (!response.ok) throw new Error(`http_${response.status}`);
  return modelFromNavgraph(await response.json());
}

export function memberPoseToXr({ tx, ty, tz, yawDeg }: MemberPose): Alignment {
  return { yawDeg, translation: gToXr([tx, ty, tz]) };
}
