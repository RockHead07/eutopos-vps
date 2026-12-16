import type { LinkEndpoint, MapSetGrid, NavLinkData } from "../api.ts";
import { cellOn, decodeBits } from "../walkable.ts";
import { applyPose, inversePose, type Pose4, type Vec3 } from "./pose.ts";

export const LINK_SNAP_M = 0.5;

export function onWalkable(
  grid: Pick<MapSetGrid, "cell_m" | "origin" | "width" | "height">,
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
  links: NavLinkData[], grids: ReadonlyMap<string, { grid: MapSetGrid; bits: Uint8Array } | null>,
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

export type FloorMemberRef = { area_id: string; floor_id: string | null; pose: Pose4 | null };
export type FloorGridRef = Pick<MapSetGrid, "cell_m" | "origin" | "width" | "height" | "bits">;
export type FloorGridState = { status: string; grid: FloorGridRef | null };
export type LinkProblem = { link_id: number; end: "a" | "b"; reason: "off_walkable" | "no_walkable" };

/** Periksa ujung penghubung di M terhadap grid lantai hasil bake; lantai belum siap tidak diperingatkan. */
export function floorLinkProblems(
  links: NavLinkData[],
  members: readonly FloorMemberRef[],
  floors: ReadonlyMap<string, FloorGridState>,
): LinkProblem[] {
  const byArea = new Map(members.map((m) => [m.area_id, m]));
  const decoded = new Map<string, Uint8Array>();
  return links.flatMap((link) => (["a", "b"] as const).flatMap<LinkProblem>((end) => {
    const member = byArea.get(link[end].area_id);
    if (!member || !member.floor_id || !member.pose) {
      return [{ link_id: link.id, end, reason: "no_walkable" }];
    }
    const floor = floors.get(member.floor_id);
    if (!floor || floor.status !== "ready") return [];
    if (!floor.grid) return [{ link_id: link.id, end, reason: "no_walkable" }];
    let bits = decoded.get(member.floor_id);
    if (!bits) {
      bits = decodeBits(floor.grid.bits);
      decoded.set(member.floor_id, bits);
    }
    const [mx, my] = endpointToM(link[end], member.pose);
    return onWalkable(floor.grid, bits, mx, my) ? [] : [{ link_id: link.id, end, reason: "off_walkable" }];
  }));
}
