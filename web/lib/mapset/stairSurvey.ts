import type { MapSetEntry, StairScan, StairScanResult, StairScanSide, StairSummary, StairSurvey } from "../api.ts";
import type { TranslationKey } from "../i18n/en.ts";
import type { Connector, ConnectorPoint, Heights } from "./connector.ts";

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

export function surveyErrorKey(error: string | null): TranslationKey | null {
  switch (error) {
    case null: return null;
    case "no_reference_floor":
    case "no_usable_scan":
    case "scans_disagree":
    case "map_unavailable":
    case "interrupted":
    case "error":
      return `editor3d.mapset.survey.error.${error}`;
    default:
      return "editor3d.mapset.survey.error.unknown";
  }
}

export function surveyScanKey(status: StairScanResult["status"]): TranslationKey | null {
  switch (status) {
    case "ok": return null;
    case "no_level_change":
    case "floor_not_recognized":
    case "tracking_lost":
    case "no_crossing":
      return `editor3d.mapset.survey.scan.${status}`;
  }
}

export function surveyWarningKey(warning: string): TranslationKey | null {
  switch (warning) {
    case "single_scan":
    case "no_landing":
    case "tracking_gap":
      return `editor3d.mapset.survey.warning.${warning}`;
    default:
      return null;
  }
}

/** Tinggi lantai untuk pratinjau tangga usulan sebelum pose lantai lain diterapkan. */
export function surveyPreviewHeights(survey: StairSurvey, heights: Heights): Heights {
  const map = new Map(heights);
  const rise = survey.summary?.rise_m;
  if (typeof rise === "number" && Number.isFinite(rise)) {
    const upper = map.get(survey.upper_floor_id);
    const lower = map.get(survey.lower_floor_id);
    if (upper === undefined && lower !== undefined) map.set(survey.upper_floor_id, lower + rise);
    else if (lower === undefined && upper !== undefined) map.set(survey.lower_floor_id, upper - rise);
  }
  return map;
}

/** Selisih antar dua pemindaian dari deviasi masing-masing terhadap pose gabungan. */
export function surveySpread(scans: readonly StairScanResult[]): [number, number, number] | null {
  const offsets = scans.filter(s => s.status === "ok" && s.offset !== null).map(s => s.offset!);
  if (offsets.length !== 2) return null;
  const [a, b] = offsets;
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

/** Kosongkan pilihan lantai bila lantainya sudah dihapus dari draf. */
export function validFloorChoice(floorId: string, floors: readonly { id: string }[]): string {
  return floors.some(f => f.id === floorId) ? floorId : "";
}

/** Pantau cepat tiap 2 detik hanya saat perhitungan aktif atau hasil antrean baru belum terbaca. */
export function shouldPollSurveyFast(survey: StairSurvey | null, pendingId: number | null): boolean {
  const active = survey?.status === "queued" || survey?.status === "running";
  return active || (pendingId !== null && survey?.id !== pendingId);
}

/** Muat ulang MapSet saat perhitungan baru selesai atau statusnya berpindah ke selesai. */
export function surveyJustFinished(
  prev: { id: number; status: StairSurvey["status"] } | null, next: StairSurvey | null,
): boolean {
  return !!prev && !!next && next.status === "done" && (prev.id !== next.id || prev.status !== "done");
}
