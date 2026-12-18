import { ApiError, type MapSetEntry, type Registration, type RegistrationFrame, type ServiceStatus, type Version } from "../api.ts";
import type { TranslationKey } from "../i18n/en.ts";

export type EntryStatus = { kind: "locked" | "saved" | "unsaved" | "stale"; reason: TranslationKey | null };

export function entryStatus(entry: Pick<MapSetEntry, "is_origin" | "freshness">, dirty: boolean): EntryStatus {
  if (entry.freshness !== "ok") return { kind: "stale", reason: `editor3d.mapset.freshness.${entry.freshness}` };
  return { kind: entry.is_origin ? "locked" : dirty ? "unsaved" : "saved", reason: null };
}

export function registrationMatchesProposal(
  entry: { registration: Pick<Registration, "id"> | null; proposed: { id: number } | null },
  job: Pick<Registration, "id" | "status" | "result_pose_id"> | null,
): boolean {
  return job?.status === "done" && job.id === entry.registration?.id &&
    entry.proposed !== null && job.result_pose_id === entry.proposed.id;
}

export function registrationMessage(error: string | null): TranslationKey | null {
  switch (error) {
    case null: return null;
    case "no_overlap":
    case "no_ready_target":
    case "no_same_floor_target":
    case "too_few_inliers":
    case "spread_too_small":
    case "residual_too_large":
    case "map_unavailable":
    case "no_alignment":
    case "interrupted":
      return `editor3d.mapset.registration.${error}`;
    default: return "editor3d.mapset.registration.unknown";
  }
}

export function residualClass(frame: RegistrationFrame): "good" | "fair" | "outlier" {
  if (!frame.inlier) return "outlier";
  return frame.residual_m !== null && frame.residual_m <= 0.1 ? "good" : "fair";
}

export function versionChoices(versions: Version[], areaId: string): Version[] {
  return versions.filter((v) => v.area_id === areaId && ["candidate", "ready", "retired"].includes(v.status))
    .sort((a, b) => b.version - a.version);
}

export function versionSwitch(publishedId: number | null, targetId: number, versions: Version[]): { from: number | null; to: number } | null {
  if (publishedId === targetId) return null;
  const target = versions.find((v) => v.id === targetId);
  return target ? { from: versions.find((v) => v.id === publishedId)?.version ?? null, to: target.version } : null;
}

export function readyAfterRemoval(versions: Version[], areaId: string): number[] {
  return versionChoices(versions, areaId).filter((v) => v.status === "ready").map((v) => v.version);
}

export function aloneOnFloor(entry: MapSetEntry, entries: MapSetEntry[]): boolean {
  return entry.floor_id != null && !entries.some(e => e.id !== entry.id && e.floor_id === entry.floor_id);
}

export function proposalFromOtherFloor(entry: MapSetEntry, entries: MapSetEntry[]): boolean {
  if (entry.proposed?.source === "stairs") return false;
  const reference = entry.proposed?.stats.reference_entry_id;
  const floor = entries.find(e => e.id === reference)?.floor_id;
  return entry.floor_id != null && floor != null && entry.floor_id !== floor;
}

export function canSavePose(entry: MapSetEntry, dirty: boolean, alone: boolean): boolean {
  const stale = entry.freshness === "alignment_changed" || entry.freshness === "reference_changed";
  return !entry.is_origin && (dirty || (alone && !!entry.applied && stale));
}

export function affectedEntries(entries: MapSetEntry[]): number[] {
  return entries.filter((entry) => !entry.is_origin && !aloneOnFloor(entry, entries) &&
    ["reference_changed", "alignment_changed", "version_changed"].includes(entry.freshness)).map((entry) => entry.id);
}

export function originNeedsAcknowledge(entry: MapSetEntry): boolean {
  return entry.is_origin && (entry.freshness === "version_changed" || entry.freshness === "alignment_changed");
}

export function isStaleRevision(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.message === "stale revision";
}

export function memberMeshState(settings: { mesh: { available: boolean } } | null): "ready" | "missing" {
  return settings?.mesh.available ? "ready" : "missing";
}

export function originReloadState(service: Pick<ServiceStatus, "reloading" | "reload_error">): "loading" | "failed" | "done" {
  return service.reloading ? "loading" : service.reload_error ? "failed" : "done";
}

export const MEMBER_COLORS: readonly string[] = ["#6cb8ff", "#f39e64", "#6bcba3", "#d19ced", "#d3ca73", "#f683a1"];

export function memberColor(index: number): string {
  return MEMBER_COLORS[index % MEMBER_COLORS.length];
}

/** Aturan sakelar panah di tangga: menyalakan butuh konfirmasi keselamatan, mematikan langsung. */
export function stairArrowsAction(current: "text" | "arrows", nextOn: boolean): "confirm" | "text" | null {
  if (nextOn && current !== "arrows") return "confirm";
  if (!nextOn && current === "arrows") return "text";
  return null;
}
