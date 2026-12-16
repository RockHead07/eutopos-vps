import type { NavGrid } from "../api";
import { bakeWalkable } from "../navbake/bake.ts";
import { estimateFloorZ } from "../navbake/floor.ts";
import type { GridGeom, NavParams, Vec3 } from "../navbake/types.ts";
import { cellOn, decodeBits, encodeBits } from "../walkable.ts";
import { applyPose, type Pose4 } from "./pose.ts";
import type { SetObject } from "./content.ts";

export type BakeMember = {
  entryId: number; positionsG: Float32Array; indices: Uint32Array;
  pose: Pose4; floorZ: number | null; cameraZ: number | null;
};
type Bounds = { min: readonly number[]; max: readonly number[] };
export type FloorBake = {
  grid: NavGrid; floorZ: number; members: { entryId: number; floorZ: number }[];
  skipped: { entryId: number; reason: string }[]; ms: number;
};

export function floorGrid(bounds: Bounds[]): GridGeom | null {
  if (!bounds.length) return null;
  for (const scale of [10, 5]) {
    const lo = (i: number) => Math.floor(Math.min(...bounds.map(b => b.min[i])) * scale) - 1;
    const hi = (i: number) => Math.ceil(Math.max(...bounds.map(b => b.max[i])) * scale) + 1;
    const width = hi(0) - lo(0), height = hi(1) - lo(1);
    if (width * height <= 1_000_000) {
      return { width, height, origin: [lo(0) / scale, lo(1) / scale], cell_m: 1 / scale };
    }
  }
  return null;
}

function inBuilding({ positionsG, pose }: BakeMember) {
  const points = new Float32Array(positionsG.length);
  for (let i = 0; i < points.length; i += 3) {
    const [x, y, z] = applyPose(pose, [positionsG[i], positionsG[i + 1], positionsG[i + 2]]);
    points[i] = x;
    points[i + 1] = y;
    points[i + 2] = z;
  }
  return points;
}

function band(points: Float32Array, z: number) {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 3) {
    if (points[i + 2] < z - 0.5 || points[i + 2] > z + 2.5) continue;
    for (let j = 0; j < 3; j++) {
      min[j] = Math.min(min[j], points[i + j]);
      max[j] = Math.max(max[j], points[i + j]);
    }
  }
  return Number.isFinite(min[0]) ? { min, max } : null;
}

export async function bakeFloor(members: BakeMember[], objects: SetObject[], params: NavParams): Promise<FloorBake | null> {
  const start = performance.now();
  const skipped: FloorBake["skipped"] = [];
  const meshes = [];
  for (const member of members) {
    const { entryId, indices, cameraZ } = member;
    if (indices.length < 3) {
      skipped.push({ entryId, reason: "no triangles" });
      continue;
    }
    const points = inBuilding(member);
    const floorZ = member.floorZ ?? estimateFloorZ(points, indices, cameraZ === null ? [] : [cameraZ], params.max_slope_deg);
    const bounds = floorZ === null ? null : band(points, floorZ);
    if (floorZ === null || !bounds) {
      skipped.push({ entryId, reason: "floor not found" });
      continue;
    }
    meshes.push({ entryId, indices, points, floorZ, bounds });
  }
  if (!meshes.length) return null;
  const grid = floorGrid(meshes.map(m => m.bounds));
  if (!grid) throw Error("grid too large");
  const cells = new Uint8Array(grid.width * grid.height);
  const shared = objects.map((o, id) => ({ ...o, id }));
  // Terapkan penghalang ke tiap mesh sebelum menggabungkan sel.
  for (const { points, indices, floorZ } of meshes) {
    const result = await bakeWalkable({
      positionsG: points, indices, floorZ, grid, objects: shared, params, cameraZ: [],
    });
    const bits = decodeBits(result.grid.bits);
    for (let i = 0; i < cells.length; i++) cells[i] |= cellOn(bits, i);
  }
  return {
    grid: { ...grid, bits: encodeBits(cells), frame: "building", units: "m" },
    floorZ: meshes[0].floorZ, members: meshes.map(({ entryId, floorZ }) => ({ entryId, floorZ })),
    skipped, ms: performance.now() - start,
  };
}

export function currentBake<T>(key: string, response?: { key: string; result: T }) {
  return response?.key === key ? response.result : null;
}

/** Tinggi lantai anggota dalam G untuk potong plafon; mundur ke hasil bake lantai dikurangi pose.tz. */
export function memberCutFloorZ(
  metadataFloorZ: number | null | undefined,
  entryId: number,
  floorId: string | null | undefined,
  poseTz: number,
  all: Record<string, { result: FloorBake | null }>,
): number | null {
  if (metadataFloorZ != null) return metadataFloorZ;
  if (!floorId) return null;
  const baked = all[floorId]?.result?.members.find(m => m.entryId === entryId)?.floorZ;
  return baked == null ? null : baked - poseTz;
}
