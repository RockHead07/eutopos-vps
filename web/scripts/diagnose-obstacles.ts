import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { deflateSync } from "node:zlib";
import { bakeWalkable } from "../lib/navbake/bake.ts";
import { dropIgnored } from "../lib/navbake/geometry.ts";
import { glbTriangles } from "../lib/navbake/glb.ts";
import { bandObstacleMask } from "../lib/navbake/obstacles.ts";
import type { GridGeom, NavObjectData, NavParams } from "../lib/navbake/types.ts";
import { cellOn, decodeBits } from "../lib/walkable.ts";

type SavedGrid = GridGeom & { frame: "building"; units: "m"; bits: string };
type NavObjectRow = Omit<NavObjectData, "center" | "size"> & {
  cx: number;
  cy: number;
  cz: number;
  sx: number;
  sy: number;
  sz: number;
};

type Bounds = { minCol: number; minRow: number; maxCol: number; maxRow: number };
type Cluster = {
  id: number;
  cells: number;
  area_m2: number;
  center_g: [number, number];
  bbox_g: [number, number, number, number];
  ring_obstacle_ratio: number;
};

const PIXELS_PER_CELL = 4;
const RING_CELLS = 3;
const FLOOR_BAND_M = 0.1;

const DIGITS = [
  "111101101101111",
  "010110010010111",
  "111001111100111",
  "111001111001111",
  "101101111001001",
  "111100111001111",
  "111100111101111",
  "111001010010010",
  "111101111101111",
  "111101111001111",
];

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc;
});

function readJson<T>(folder: string, name: string): T {
  return JSON.parse(readFileSync(join(folder, name), "utf8")) as T;
}

function ringRatio(bounds: Bounds, mask: Uint8Array, { width, height }: GridGeom): number {
  const { minCol, minRow, maxCol, maxRow } = bounds;
  let cells = 0;
  let obstacles = 0;
  // Lingkar grid selebar tiga sel di luar kotak batas, dipotong pada tepi grid.
  for (let row = Math.max(0, minRow - RING_CELLS); row <= Math.min(height - 1, maxRow + RING_CELLS); row++) {
    for (let col = Math.max(0, minCol - RING_CELLS); col <= Math.min(width - 1, maxCol + RING_CELLS); col++) {
      if (row >= minRow && row <= maxRow && col >= minCol && col <= maxCol) continue;
      cells++;
      obstacles += mask[row * width + col];
    }
  }
  return cells ? obstacles / cells : 0;
}

function collectClusters(problem: Uint8Array, mask: Uint8Array, grid: GridGeom) {
  const { width, height, cell_m: cellM, origin: [ox, oy] } = grid;
  const remaining = problem.slice();
  const groups: { bounds: Bounds; cells: number; colSum: number; rowSum: number }[] = [];
  for (let start = 0; start < remaining.length; start++) {
    if (!remaining[start]) continue;
    const queue = [start];
    remaining[start] = 0;
    let colSum = 0;
    let rowSum = 0;
    const bounds: Bounds = { minCol: width, minRow: height, maxCol: 0, maxRow: 0 };

    for (let head = 0; head < queue.length; head++) {
      const cell = queue[head];
      const row = Math.floor(cell / width);
      const col = cell % width;
      colSum += col + 0.5;
      rowSum += row + 0.5;
      bounds.minCol = Math.min(bounds.minCol, col);
      bounds.minRow = Math.min(bounds.minRow, row);
      bounds.maxCol = Math.max(bounds.maxCol, col);
      bounds.maxRow = Math.max(bounds.maxRow, row);
      for (let r = Math.max(0, row - 1); r <= Math.min(height - 1, row + 1); r++) {
        for (let c = Math.max(0, col - 1); c <= Math.min(width - 1, col + 1); c++) {
          const next = r * width + c;
          if (!remaining[next]) continue;
          remaining[next] = 0;
          queue.push(next);
        }
      }
    }
    groups.push({ bounds, cells: queue.length, colSum, rowSum });
  }

  groups.sort((a, b) => b.cells - a.cells);
  return groups.map(({ bounds, cells, colSum, rowSum }, index) => {
    const cluster: Cluster = {
      id: index + 1,
      cells,
      area_m2: cells * cellM ** 2,
      center_g: [ox + (colSum / cells) * cellM, oy + (rowSum / cells) * cellM],
      bbox_g: [
        ox + bounds.minCol * cellM,
        oy + bounds.minRow * cellM,
        ox + (bounds.maxCol + 1) * cellM,
        oy + (bounds.maxRow + 1) * cellM,
      ],
      ring_obstacle_ratio: ringRatio(bounds, mask, grid),
    };
    return { cluster, bounds };
  });
}

function floorMask(positionsG: Float32Array, indices: Uint32Array, grid: GridGeom, floorZ: number) {
  const lo = floorZ - FLOOR_BAND_M;
  const hi = floorZ + FLOOR_BAND_M;
  const isFloor = (vertex: number) => {
    const z = positionsG[vertex * 3 + 2];
    return lo <= z && z <= hi;
  };
  const floorIndices = new Uint32Array(indices.length);
  let count = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (!isFloor(a) || !isFloor(b) || !isFloor(c)) continue;
    floorIndices[count++] = a;
    floorIndices[count++] = b;
    floorIndices[count++] = c;
  }
  return bandObstacleMask(positionsG, floorIndices.subarray(0, count), grid, lo, hi);
}

function pngChunk(type: string, payload: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + payload.length);
  chunk.writeUInt32BE(payload.length, 0);
  chunk.write(type, 4, 4, "ascii");
  payload.copy(chunk, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < chunk.length - 4; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ chunk[i]) & 0xff];
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

function topview(
  grid: GridGeom,
  walkable: Uint8Array,
  floor: Uint8Array,
  mask: Uint8Array,
  groups: ReturnType<typeof collectClusters>,
): Buffer {
  const scale = PIXELS_PER_CELL;
  const width = grid.width * scale;
  const height = grid.height * scale;
  const stride = 1 + width * 3;
  // Setiap scanline diawali filter PNG 0, lalu RGB.
  const pixels = Buffer.alloc(stride * height);
  function pixel(x: number, y: number, color: number) {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const offset = y * stride + 1 + x * 3;
    pixels.writeUIntBE(color, offset, 3);
  }

  for (let row = 0; row < grid.height; row++) {
    const y = (grid.height - 1 - row) * scale;
    for (let col = 0; col < grid.width; col++) {
      const cell = row * grid.width + col;
      const on = cellOn(walkable, cell);
      let color = floor[cell] ? 0x333333 : 0;
      if (on) color = 0x27a553;
      if (mask[cell]) color = on ? 0xffd532 : 0xdd4038;
      if (color === 0) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) pixel(col * scale + dx, y + dy, color);
      }
    }
  }

  for (const { cluster, bounds } of groups) {
    const label = String(cluster.id);
    const labelWidth = label.length * 4 - 1;
    const right = (bounds.maxCol + 1) * scale + 2;
    const left = bounds.minCol * scale - labelWidth - 2;
    const x = right + labelWidth < width ? right : Math.max(1, left);
    const y = Math.max(1, Math.min(height - 6, (grid.height - 1 - bounds.maxRow) * scale));
    for (let dy = -1; dy <= 5; dy++) {
      for (let dx = -1; dx <= labelWidth; dx++) pixel(x + dx, y + dy, 0);
    }
    for (let digit = 0; digit < label.length; digit++) {
      const glyph = DIGITS[Number(label[digit])];
      for (let i = 0; i < glyph.length; i++) {
        if (glyph[i] === "1") pixel(x + digit * 4 + i % 3, y + Math.floor(i / 3), 0xffffff);
      }
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function main() {
  const { values } = parseArgs({
    options: { data: { type: "string" }, out: { type: "string" }, time: { type: "boolean" } },
  });
  const { data, out, time } = values;
  if (!data || !out) {
    throw new Error("Usage: node scripts/diagnose-obstacles.ts --data <folder> --out <folder> [--time]");
  }

  const saved = readJson<SavedGrid>(data, "grid.json");
  const { origin, cell_m, width, height } = saved;
  const grid: GridGeom = { origin, cell_m, width, height };
  const { floor_z: floorZ } = readJson<{ floor_z: number }>(data, "bake_meta.json");
  if (!Number.isFinite(floorZ)) throw new Error("bake_meta.json must provide a finite floor_z");
  const savedBits = decodeBits(saved.bits);
  if (
    saved.frame !== "building" ||
    saved.units !== "m" ||
    savedBits.length !== Math.ceil(width * height / 8)
  ) {
    throw new Error("grid.json must provide a building grid in meters with matching bits");
  }

  const objects = readJson<NavObjectRow[]>(data, "objects.json").map(
    ({ cx, cy, cz, sx, sy, sz, ...object }): NavObjectData => ({
      ...object,
      center: [cx, cy, cz],
      size: [sx, sy, sz],
    }),
  );
  const params = readJson<NavParams>(data, "params.json");
  const glb = readFileSync(join(data, "mesh.glb"));
  const { positionsG, indices } = glbTriangles(
    glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength),
  );
  const fresh = await bakeWalkable({ positionsG, indices, objects, params, grid, floorZ, cameraZ: [] });
  const freshBits = decodeBits(fresh.grid.bits);

  const ignores = objects.filter((object) => object.shape === "box" && object.role === "ignore");
  const kept = dropIgnored(positionsG, indices, ignores);
  const zLo = floorZ + params.step_height_m + params.cell_height_m;
  const zHi = floorZ + params.agent_height_m;
  const times: number[] = [];
  const runs = time ? 5 : 1;
  let mask: Uint8Array = new Uint8Array(0);
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    mask = bandObstacleMask(positionsG, kept, grid, zLo, zHi);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);

  let walkableFresh = 0;
  let walkableSaved = 0;
  let differing = 0;
  let maskCells = 0;
  let problemCells = 0;
  const problem = new Uint8Array(width * height);
  for (let i = 0; i < problem.length; i++) {
    const freshCell = cellOn(freshBits, i);
    const savedCell = cellOn(savedBits, i);
    walkableFresh += freshCell;
    walkableSaved += savedCell;
    differing += freshCell ^ savedCell;
    maskCells += mask[i];
    problem[i] = freshCell & mask[i];
    problemCells += problem[i];
  }

  const groups = collectClusters(problem, mask, grid);
  const clusters = groups.map(({ cluster }) => cluster);
  const summary = {
    triangles: indices.length / 3,
    grid: [width, height],
    cell_m,
    floor_z: floorZ,
    z_lo: zLo,
    z_hi: zHi,
    walkable_cells_fresh: walkableFresh,
    walkable_cells_saved: walkableSaved,
    differing_cells: differing,
    mask_cells: maskCells,
    problem_cells: problemCells,
    clusters: clusters.length,
    mask_ms: times[Math.floor(times.length / 2)],
    bake_ms: fresh.ms,
  };

  const image = topview(grid, freshBits, floorMask(positionsG, indices, grid, floorZ), mask, groups);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "clusters.json"), JSON.stringify(clusters, null, 2) + "\n");
  writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(join(out, "topview.png"), image);
  console.table({ ...summary, grid: summary.grid.join(" x ") });
  if (clusters.length === 0) {
    console.log("No problem clusters.");
  } else {
    console.table(
      clusters.slice(0, 15).map((cluster) => ({
        id: cluster.id,
        cells: cluster.cells,
        area_m2: cluster.area_m2.toFixed(2),
        center_g: cluster.center_g.map((coord) => coord.toFixed(2)).join(", "),
        bbox_g: cluster.bbox_g.map((coord) => coord.toFixed(2)).join(", "),
        ring_obstacle_ratio: cluster.ring_obstacle_ratio.toFixed(3),
      })),
    );
  }
}

await main();
