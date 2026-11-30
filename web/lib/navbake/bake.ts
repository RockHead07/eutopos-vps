import {
  FloatArray,
  IntArray,
  Recast,
  RecastBuildContext,
  UnsignedCharArray,
  allocCompactHeightfield,
  allocHeightfield,
  buildCompactHeightfield,
  createHeightfield,
  erodeWalkableArea,
  filterLedgeSpans,
  filterLowHangingWalkableObstacles,
  filterWalkableLowHeightSpans,
  freeCompactHeightfield,
  freeHeightfield,
  init,
  markConvexPolyArea,
  markWalkableTriangles,
  rasterizeTriangles,
} from "@recast-navigation/core";
import type { GridGeom, NavObjectData, NavParams } from "./types.ts";
import {
  boxCornersXY,
  cellToRowCol,
  dropIgnored,
  gToRecast,
  planeTriangles,
  recastBounds,
} from "./geometry.ts";
import { estimateFloorZ } from "./floor.ts";
import { encodeBits } from "../walkable.ts";

export const RECAST_VERSION = "0.44.0";

export type BakeInput = {
  positionsG: Float32Array;
  indices: Uint32Array;
  objects: NavObjectData[];
  grid: GridGeom;
  params: NavParams;
  floorZ: number | null;
  cameraZ: number[];
};

export type BakeOutput = {
  grid: {
    frame: "building";
    units: "m";
    cell_m: number;
    origin: [number, number];
    width: number;
    height: number;
    bits: string;
  };
  floorZ: number;
  ms: number;
  recastVersion: string;
};

let initPromise: Promise<void> | null = null;

function ensureRecast(): Promise<void> {
  if (!initPromise) initPromise = init();
  return initPromise;
}

/** Bake grid walkable dari mesh dan objek navigasi memakai pipeline compact heightfield Recast. */
export async function bakeWalkable(input: BakeInput): Promise<BakeOutput> {
  const t0 = performance.now();
  await ensureRecast();

  const { positionsG, indices, objects, grid, params, cameraZ } = input;
  const ignores = objects.filter((o) => o.shape === "box" && o.role === "ignore");
  const planes = objects.filter((o) => o.shape === "plane" && o.role === "walkable");
  const blockers = objects.filter(
    (o) => o.shape === "box" && (o.role === "obstacle" || o.role === "no_walk"),
  );

  // 1. Buang segitiga mesh di dalam kotak ignore sebelum menaksir floor_z dan rasterisasi.
  const keptIndices = dropIgnored(positionsG, indices, ignores);

  // 2. Tentukan elevasi lantai dari mesh (atau pakai override dari pengaturan area).
  const floorZ =
    input.floorZ ?? estimateFloorZ(positionsG, keptIndices, cameraZ, params.max_slope_deg);
  if (floorZ === null) {
    throw new Error("floor not found");
  }

  // 3. Gabung segitiga mesh (dikonversi ke Recast) dengan segitiga Plane (role walkable).
  const meshVertsCount = positionsG.length / 3;
  const totalVerts = meshVertsCount + planes.length * 4;
  const totalIndices = keptIndices.length + planes.length * 6;
  const vertsRecast = new Float32Array(totalVerts * 3);
  const trisInt = new Int32Array(totalIndices);

  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < meshVertsCount; i++) {
    const o = i * 3;
    const [rx, ry, rz] = gToRecast([positionsG[o], positionsG[o + 1], positionsG[o + 2]]);
    vertsRecast[o] = rx;
    vertsRecast[o + 1] = ry;
    vertsRecast[o + 2] = rz;
    if (ry < minZ) minZ = ry;
    if (ry > maxZ) maxZ = ry;
  }
  trisInt.set(keptIndices, 0);

  let vertCursor = meshVertsCount;
  let idxCursor = keptIndices.length;
  for (const plane of planes) {
    const { verts, tris } = planeTriangles(plane);
    for (let j = 0; j < 4; j++) {
      const dst = (vertCursor + j) * 3;
      const rx = verts[j * 3];
      const ry = verts[j * 3 + 1];
      const rz = verts[j * 3 + 2];
      vertsRecast[dst] = rx;
      vertsRecast[dst + 1] = ry;
      vertsRecast[dst + 2] = rz;
      if (ry < minZ) minZ = ry;
      if (ry > maxZ) maxZ = ry;
    }
    for (let j = 0; j < 6; j++) {
      trisInt[idxCursor++] = vertCursor + tris[j];
    }
    vertCursor += 4;
  }

  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    minZ = floorZ;
    maxZ = floorZ + 2;
  }

  const cs = grid.cell_m;
  const ch = params.cell_height_m;
  // Sejajarkan bmin[1] ke kelipatan ch (aturan spike Task 0).
  const zMin = Math.floor((minZ - 0.1) / ch) * ch;
  const zMax = Math.ceil((maxZ + 0.5) / ch) * ch;
  const { bmin, bmax } = recastBounds(grid, zMin, zMax);

  const walkableHeight = Math.ceil(params.agent_height_m / ch);
  const walkableClimb = Math.floor(params.step_height_m / ch);
  const walkableRadius = Math.ceil(params.agent_radius_m / cs);
  const numTris = totalIndices / 3;

  const ctx = new RecastBuildContext();
  const vertsArr = new FloatArray();
  const trisArr = new IntArray();
  const areasArr = new UnsignedCharArray();
  const polyArrays: FloatArray[] = [];
  const hf = allocHeightfield();
  const chf = allocCompactHeightfield();

  try {
    vertsArr.copy(vertsRecast);
    trisArr.copy(trisInt);
    areasArr.resize(numTris);
    areasArr.getHeapView().fill(Recast.RC_NULL_AREA);

    if (!createHeightfield(ctx, hf, grid.width, grid.height, bmin, bmax, cs, ch)) {
      throw new Error("createHeightfield failed");
    }
    if (numTris > 0) {
      markWalkableTriangles(ctx, params.max_slope_deg, vertsArr, totalVerts, trisArr, numTris, areasArr);
      if (!rasterizeTriangles(ctx, vertsArr, totalVerts, trisArr, areasArr, numTris, hf, walkableClimb)) {
        throw new Error("rasterizeTriangles failed");
      }
    }

    filterLowHangingWalkableObstacles(ctx, walkableClimb, hf);
    filterLedgeSpans(ctx, walkableHeight, walkableClimb, hf);
    filterWalkableLowHeightSpans(ctx, walkableHeight, hf);

    if (!buildCompactHeightfield(ctx, walkableHeight, walkableClimb, hf, chf)) {
      throw new Error("buildCompactHeightfield failed");
    }

    // 4. Tandai kotak obstacle dan no_walk sebagai area null (keputusan 8).
    for (const blk of blockers) {
      const cornersG = boxCornersXY(blk);
      const pts = new Float32Array(cornersG.length * 3);
      for (let i = 0; i < cornersG.length; i++) {
        const [rx, , rz] = gToRecast([cornersG[i][0], cornersG[i][1], 0]);
        pts[i * 3] = rx;
        pts[i * 3 + 1] = 0;
        pts[i * 3 + 2] = rz;
      }
      const polyArr = new FloatArray();
      polyArrays.push(polyArr);
      polyArr.copy(pts);
      const hmin = blk.center[2] - blk.size[2] / 2;
      const hmax = blk.center[2] + blk.size[2] / 2;
      markConvexPolyArea(ctx, polyArr, cornersG.length, hmin, hmax, Recast.RC_NULL_AREA, chf);
    }

    // 5. Erosi radius agen.
    if (!erodeWalkableArea(ctx, walkableRadius, chf)) {
      throw new Error("erodeWalkableArea failed");
    }

    // 6. Baca lapisan lantai (keputusan 5 revisi 30 Nov: [floorZ - ch, floorZ + step + ch]).
    const cells = new Uint8Array(grid.width * grid.height);
    const loZ = floorZ - ch - 1e-6;
    const hiZ = floorZ + params.step_height_m + ch + 1e-6;
    for (let cz = 0; cz < grid.height; cz++) {
      for (let cx = 0; cx < grid.width; cx++) {
        const cell = chf.cells(cx + cz * grid.width);
        const start = cell.index();
        const end = start + cell.count();
        for (let s = start; s < end; s++) {
          if (chf.areas(s) === Recast.RC_NULL_AREA) continue;
          const topZ = bmin[1] + chf.spans(s).y() * ch;
          if (topZ >= loZ && topZ <= hiZ) {
            const [row, col] = cellToRowCol(cx, cz, grid);
            cells[row * grid.width + col] = 1;
            break;
          }
        }
      }
    }

    const ms = performance.now() - t0;
    return {
      grid: {
        frame: "building",
        units: "m",
        cell_m: grid.cell_m,
        origin: [grid.origin[0], grid.origin[1]],
        width: grid.width,
        height: grid.height,
        bits: encodeBits(cells),
      },
      floorZ,
      ms,
      recastVersion: RECAST_VERSION,
    };
  } finally {
    for (const polyArr of polyArrays) polyArr.destroy();
    freeCompactHeightfield(chf);
    freeHeightfield(hf);
    areasArr.destroy();
    trisArr.destroy();
    vertsArr.destroy();
  }
}
