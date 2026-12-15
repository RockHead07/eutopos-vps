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
