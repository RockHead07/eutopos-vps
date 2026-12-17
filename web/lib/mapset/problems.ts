import type { MapSetEntry, MapSetNav } from "../api.ts";
import type { TranslationKey } from "../i18n/en.ts";
import type { NavModel } from "../navcore/navModel.ts";
import type { Vec3 } from "./pose.ts";

export type MapSetProblem = {
  key: string;
  level: "error" | "warning";
  text: TranslationKey;
  vars: Record<string, string | number>;
  focus: Vec3 | null;
  entryIds: number[];
};

export function mapSetProblems(nav: MapSetNav, model: NavModel, entries: MapSetEntry[]): MapSetProblem[] {
  const byArea = new Map(entries.map(entry => [entry.area_id, entry]));
  const ids = (areas: string[]) => areas.flatMap(area => {
    const entry = byArea.get(area);
    return entry ? [entry.id] : [];
  });
  const rows: MapSetProblem[] = nav.skipped.map(({ area_id, label, reason }) => ({
    key: `skip:${area_id}`, level: "warning", text: "editor3d.mapset.issueSkipped",
    vars: { label, reason }, focus: null, entryIds: ids([area_id]),
  }));
  for (const issue of model.issues) {
    const floor = model.floors.find(f => f.floorId === issue.floor_id);
    const areaIds = Array.isArray(issue.area_ids) ? issue.area_ids : typeof issue.area_id === "string" ? [issue.area_id] : [];
    const label = areaIds.map(area => byArea.get(area)?.label ?? area).join(", ") || floor?.label || "";
    const row: MapSetProblem = {
      key: `nav:${rows.length}`, level: "warning", text: "editor3d.mapset.issueUnknown",
      vars: { kind: String(issue.kind), label }, focus: null, entryIds: ids(areaIds),
    };
    switch (issue.kind) {
      case "island":
        row.text = "editor3d.mapset.issueIsland";
        row.vars.area = Number(issue.area_m2);
        if (floor?.floorZ != null) row.focus = [Number(issue.x), Number(issue.y), floor.floorZ];
        break;
      case "target_disconnected":
      case "target_far": {
        const target = floor?.targets.find(t => t.id === issue.target_id && t.name === issue.name);
        row.level = issue.kind === "target_disconnected" ? "error" : "warning";
        row.text = issue.kind === "target_disconnected" ? "editor3d.mapset.issueDisconnected" : "editor3d.mapset.issueFar";
        row.vars.name = target?.label ?? String(issue.name);
        row.vars.distance = Number(issue.distance_m);
        if (target && floor) {
          if (floor.floorZ !== null) row.focus = [target.x, target.y, floor.floorZ];
          row.entryIds = ids(floor.areaIds.filter(area => target.key === `${floor.floorId}/${area}/${target.id ?? target.name}`));
        }
        break;
      }
      case "no_walkable": row.text = "editor3d.mapset.issueNoGrid"; break;
      case "invalid_walkable": row.text = "editor3d.mapset.issueInvalid"; break;
      case "no_floor_z": row.text = "editor3d.mapset.issueNoFloor"; break;
      case "grid_too_large":
        row.text = "editor3d.mapset.issueLarge";
        row.entryIds = ids(floor?.areaIds ?? []);
        break;
    }
    rows.push(row);
  }
  return rows;
}

import type { ContentData, ContentIssue, FloorInput, NavGrid } from "../api.ts";
import type { Poi } from "./content.ts";
import type { FloorBake } from "./floorBake.ts";
import { cellOn, countCells, decodeBits } from "../walkable.ts";

export function floorInputs(data: ContentData, all: Record<string, { status: string; result: FloorBake | null }>): FloorInput[] | null {
  const floors: FloorInput[] = [];
  for (const f of data.floors) {
    const state = all[f.id];
    if (state?.status !== "ready") return null;
    const bake = state.result;
    const members = [];
    for (const m of data.members) {
      if (m.floor_id !== f.id || !m.usable) continue;
      const height = bake?.members.find(h => h.entryId === m.entry_id);
      if (!height) return null;
      const { entry_id, version_id, pose_id, mesh_sha256 } = m;
      members.push({ entry_id, version_id, pose_id, mesh_sha256, floor_z: height.floorZ });
    }
    floors.push({ floor_id: f.id, floor_z: bake?.floorZ ?? null, grid: bake?.grid ?? null, members });
  }
  return floors;
}

export function issuePoint(data: ContentData, issue: ContentIssue, floors: FloorInput[]): Vec3 | null {
  const p = data.pois.find(row => row.id === issue.target_id);
  const x = p?.x ?? issue.x, y = p?.y ?? issue.y;
  const z = floors.find(f => f.floor_id === issue.floor_id)?.floor_z ?? 0;
  if (x != null && y != null) return [x, y, z];
  const member = data.members.find(m => m.area_id === issue.area_id);
  return member?.pose ? [member.pose.tx, member.pose.ty, z] : null;
}

type Published = NavGrid & { targets: Poi[] };

// Bandingkan irisan persegi sel secara metrik meski ukuran atau titik asal kisi berubah.
function areaChange(prev: NavGrid | null, next: NavGrid | null) {
  const area = (g: NavGrid | null) => g ? countCells(decodeBits(g.bits), g.width * g.height) * g.cell_m ** 2 : 0;
  let shared = 0;
  if (prev && next) {
    const a = prev.cell_m < next.cell_m ? prev : next;
    const b = a === prev ? next : prev;
    const bits = decodeBits(a.bits), old = decodeBits(b.bits);
    for (let i = 0; i < a.width * a.height; i++) {
      if (!cellOn(bits, i)) continue;
      const x = Math.floor((a.origin[0] - b.origin[0] + (i % a.width + 0.5) * a.cell_m) / b.cell_m);
      const y = Math.floor((a.origin[1] - b.origin[1] + (Math.floor(i / a.width) + 0.5) * a.cell_m) / b.cell_m);
      if (x >= 0 && x < b.width && y >= 0 && y < b.height && cellOn(old, y * b.width + x)) shared++;
    }
    shared *= a.cell_m ** 2;
  }
  return { added: Math.max(0, area(next) - shared), removed: Math.max(0, area(prev) - shared) };
}

export function publicationDiff(data: ContentData, inputs: FloorInput[], nav: MapSetNav | null) {
  const previous = (nav?.floors ?? []) as { floor_id: string; label: string; walkable: Published | null }[];
  const floors = new Map(data.floors.map(f => [f.id, f.name]));
  for (const f of previous) if (!floors.has(f.floor_id)) floors.set(f.floor_id, f.label);
  return [...floors].map(([id, name]) => {
    const prev = previous.find(f => f.floor_id === id)?.walkable ?? null;
    const next = inputs.find(f => f.floor_id === id)?.grid ?? null;
    const old = new Map(prev?.targets?.map(p => [p.id, p]));
    const now = data.pois.filter(p => p.floor_id === id);
    let added = 0, changed = 0;
    for (const p of now) {
      const q = old.get(p.id);
      if (!q) added++;
      else if (p.name !== q.name || p.x !== q.x || p.y !== q.y || p.category !== q.category ||
        JSON.stringify(p.aliases) !== JSON.stringify(q.aliases)) changed++;
      old.delete(p.id);
    }
    return { id, name, area: areaChange(prev, next), pois: { added, changed, removed: old.size } };
  });
}

export function differsFromPublication(
  data: ContentData,
  inputs: FloorInput[] | null,
  nav: MapSetNav | null,
): boolean {
  const active = data.publications.find(p => p.active);
  if (!active || active.content_revision !== data.revision || !inputs || !nav) return true;
  return publicationDiff(data, inputs, nav).some(
    row => row.area.added > 1e-6 || row.area.removed > 1e-6
      || row.pois.added > 0 || row.pois.changed > 0 || row.pois.removed > 0,
  );
}

export function connectorChanges(data: Pick<ContentData, "connectors">, nav: Pick<MapSetNav, "connectors"> | null) {
  const old = new Map(nav?.connectors?.map(c => [c.id, c]));
  let added = 0, changed = 0;
  for (const c of data.connectors) {
    const prev = old.get(c.id);
    if (!prev) added++;
    else if (prev.name !== c.name || prev.kind !== c.kind || prev.points.length !== c.points.length ||
      c.points.some((p, i) => {
        const q = prev.points[i];
        return p.floor_id !== q.floor_id || p.x !== q.x || p.y !== q.y || (p.floor_id === null && p.z !== q.z);
      })) changed++;
    old.delete(c.id);
  }
  return { added, changed, removed: old.size };
}
