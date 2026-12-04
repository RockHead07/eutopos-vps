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
