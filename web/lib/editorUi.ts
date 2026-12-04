import { ApiError } from "./api.ts";
import type { TranslationKey } from "./i18n/en.ts";
import type { PresetKind } from "./navbake/editorLogic.ts";
import type { Vec3 } from "./navbake/types.ts";

export type ClickTool = { kind: "object"; preset: PresetKind } | { kind: "room" } | { kind: "route" } |
  { kind: "photo" } | null;

export function applyPickedPoint(
  tool: NonNullable<ClickTool>,
  current: { tool: ClickTool; onPlace(point: Vec3): void },
  point: Vec3,
) {
  if (current.tool === tool) current.onPlace(point);
}

type EditorFailure = "load" | "mesh" | "bake" | "check" | "route" | "save"
  | "preview" | "publish" | "photo" | "pick" | "viewport";

// ponytail: respons 409 lama hanya membawa detail teks. Pakai kode API stabil jika kontrak itu tersedia.
const publishConflictKeys = new Map<string, TranslationKey>([
  ["stale revision", "editor3d.failure.publishStale"],
  ["mesh changed: bake again", "editor3d.failure.publishStale"],
  ["add a room first", "editor3d.failure.publishNoRoom"],
  ["no walkable area to publish", "editor3d.failure.publishNoWalkable"],
  ["no route graph to publish: the scan path is empty", "editor3d.failure.publishNoGraph"],
]);

export function reportEditorError(operation: EditorFailure, error: unknown) {
  console.error(`[editor3d/${operation}]`, error);
  const key = `editor3d.failure.${operation}` as const;
  if (!(error instanceof ApiError) || error.status !== 409) return key;
  if (operation === "route" || operation === "publish") {
    if (error.message === "map version not aligned") return "editor3d.failure.notAligned";
  }
  if (operation === "route" && error.message === "bake is stale: bake again") return "editor3d.failure.routeStale";
  if (operation === "publish") return publishConflictKeys.get(error.message) ?? key;
  return key;
}

export type ScanPhoto = { url: string; heading: number | null };
export type PhotoFetch = { ok: true; url: string; heading: string | null } | { ok: false; status?: number; error?: unknown };

/** Isi panel foto setelah satu permintaan. Setiap kegagalan mengosongkan foto supaya foto titik lama tidak tampil. */
export function photoOutcome(fetched: PhotoFetch): { photo: ScanPhoto | null; error: TranslationKey | null } {
  if (fetched.ok) {
    const degrees = fetched.heading?.trim() ? Number(fetched.heading) : NaN;
    return { photo: { url: fetched.url, heading: Number.isFinite(degrees) ? degrees : null }, error: null };
  }
  if (fetched.status === 404) return { photo: null, error: "area.noScanPhotoYet" };
  return { photo: null, error: reportEditorError("photo", fetched.error ?? new Error(`HTTP ${fetched.status}`)) };
}

export const MIN_EDITOR_WIDTH = 1024;

export function fitsEditor(width: number): boolean {
  return width >= MIN_EDITOR_WIDTH;
}

export type GizmoMode = "move" | "rotate" | "scale";
export type TransformMode = "select" | GizmoMode;

export function gizmoMode(mode: TransformMode, isRoom: boolean): GizmoMode | null {
  if (mode === "select") return null;
  return isRoom ? "move" : mode;
}

export type TreeItem = { key: string; name: string; group: "layer" | "object" | "room" };

export function filterTree(items: TreeItem[], query: string): TreeItem[] {
  const term = query.trim().toLowerCase();
  if (!term) return items;
  return items.filter(({ name, group }) => group === "layer" || name.toLowerCase().includes(term));
}

export function dragAxis(start: number, dxPixels: number, kind: "position" | "rotation" | "size"): number {
  const value = start + dxPixels * (kind === "rotation" ? 0.5 : 0.01);
  const factor = kind === "rotation" ? 10 : 100;
  const rounded = Math.round(value * factor) / factor;
  return kind === "size" ? Math.max(0.05, rounded) : rounded;
}
