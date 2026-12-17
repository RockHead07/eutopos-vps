import type { MapSetEntry, StairScan, StairScanResult, StairScanSide, StairSummary, StairSurvey } from "../api.ts";
import type { Connector, ConnectorPoint } from "./connector.ts";

export type { StairScan, StairScanResult, StairScanSide, StairSummary, StairSurvey };

const MATCH_RADIUS_M = 3;

function sameStop(a: ConnectorPoint, b: ConnectorPoint): boolean {
  return a.floor_id !== null && a.floor_id === b.floor_id && Math.hypot(a.x - b.x, a.y - b.y) <= MATCH_RADIUS_M;
}

/** Penghubung yang sama lantainya dan kedua mulutnya dalam 3 m, untuk "Ganti bentuk". */
export function matchingConnector(points: ConnectorPoint[], connectors: Connector[]): Connector | null {
  if (points.length < 2) return null;
  const start = points[0];
  const end = points[points.length - 1];
  for (const c of connectors) {
    if (c.kind !== "stairs" || c.points.length < 2) continue;
    const first = c.points[0];
    const last = c.points[c.points.length - 1];
    if ((sameStop(start, first) && sameStop(end, last)) || (sameStop(start, last) && sameStop(end, first))) {
      return c;
    }
  }
  return null;
}

/** Draf penghubung: id dan nama lama bila mengganti, selain itu baru. */
export function surveyConnector(
  points: ConnectorPoint[], existing: Connector | null, fresh: { id: string; name: string },
): Connector {
  return {
    id: existing ? existing.id : fresh.id,
    name: existing ? existing.name : fresh.name,
    kind: "stairs",
    points: points.map(p => ({ ...p })),
  };
}

/** Boleh dihitung: kedua lantai dipilih dan berbeda, 1 sampai 5 pemindaian. */
export function canSurvey(upper: string, lower: string, jobIds: number[]): boolean {
  return !!upper && !!lower && upper !== lower &&
    jobIds.length >= 1 && jobIds.length <= 5 && new Set(jobIds).size === jobIds.length;
}

export function surveyActions(survey: StairSurvey, entries: MapSetEntry[]): { pose: boolean; shape: boolean } {
  if (survey.status !== "done") return { pose: false, shape: false };
  const entry = survey.summary?.entry_id != null
    ? entries.find(e => e.id === survey.summary.entry_id)
    : entries.find(e => e.proposed?.id === survey.result_pose_id);
  const pose = survey.result_pose_id !== null && entry?.proposed?.id === survey.result_pose_id;
  const hasPosed = (floorId: string) => entries.some(e => e.floor_id === floorId && e.applied !== null);
  const shape = Array.isArray(survey.summary?.connector) && survey.summary.connector.length >= 2 &&
    hasPosed(survey.upper_floor_id) && hasPosed(survey.lower_floor_id);
  return { pose, shape };
}
