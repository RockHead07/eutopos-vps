import type { LinkEndpoint, NavLinkData, WalkableData } from "../api.ts";
import { cellOn } from "../walkable.ts";
import { applyPose, inversePose, type Pose4, type Vec3 } from "./pose.ts";

export const LINK_SNAP_M = 0.5;

export function onWalkable(
  grid: Pick<WalkableData, "cell_m" | "origin" | "width" | "height">,
  bits: Uint8Array, x: number, y: number, tolerance = LINK_SNAP_M,
): boolean {
  const { origin: [ox, oy], cell_m: cell, width, height } = grid;
  if (!(cell > 0) || tolerance < 0 || ![x, y, tolerance].every(Number.isFinite)) return false;
  const minCol = Math.max(0, Math.ceil((x - tolerance - ox) / cell) - 1);
  const maxCol = Math.min(width - 1, Math.floor((x + tolerance - ox) / cell));
  const minRow = Math.max(0, Math.ceil((y - tolerance - oy) / cell) - 1);
  const maxRow = Math.min(height - 1, Math.floor((y + tolerance - oy) / cell));
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      if (!cellOn(bits, row * width + col)) continue;
      const left = ox + col * cell, bottom = oy + row * cell;
      const dx = Math.max(left - x, x - (left + cell), 0);
      const dy = Math.max(bottom - y, y - (bottom + cell), 0);
      if (Math.hypot(dx, dy) <= tolerance) return true;
    }
  }
  return false;
}

export function linkProblems(
  links: NavLinkData[], grids: ReadonlyMap<string, { grid: WalkableData; bits: Uint8Array } | null>,
): { link_id: number; end: "a" | "b"; reason: "off_walkable" | "no_walkable" }[] {
  return links.flatMap((link) => (["a", "b"] as const).flatMap((end) => {
    const { area_id, x, y } = link[end];
    const state = grids.get(area_id);
    const reason = !state ? "no_walkable" : onWalkable(state.grid, state.bits, x, y) ? null : "off_walkable";
    return reason ? [{ link_id: link.id, end, reason }] : [];
  }));
}

export function endpointToM(end: LinkEndpoint, pose: Pose4): Vec3 {
  return applyPose(pose, [end.x, end.y, end.z]);
}

export function endpointFromM(pointM: Vec3, areaId: string, pose: Pose4): LinkEndpoint {
  const [x, y, z] = applyPose(inversePose(pose), pointM);
  return { area_id: areaId, x, y, z };
}
