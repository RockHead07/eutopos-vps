import type { GridGeom, Vec3 } from "./types";

// Toleransi pembulatan dalam satuan sel agar sentuhan pada tepi tetap terhitung.
const CELL_EPSILON = 1e-9;

/** Potong poligon cembung pada satu bidang, dengan titik di bidang tetap disertakan. */
function clip(
  polygon: Vec3[],
  axis: 0 | 2,
  bound: number,
  keepAbove: boolean,
): Vec3[] {
  const result: Vec3[] = [];
  let prev = polygon[polygon.length - 1];
  for (const curr of polygon) {
    const prevInside = keepAbove ? prev[axis] >= bound : prev[axis] <= bound;
    const currInside = keepAbove ? curr[axis] >= bound : curr[axis] <= bound;
    if (prevInside !== currInside) {
      const t = (bound - prev[axis]) / (curr[axis] - prev[axis]);
      const hit: Vec3 = [
        prev[0] + t * (curr[0] - prev[0]),
        prev[1] + t * (curr[1] - prev[1]),
        prev[2] + t * (curr[2] - prev[2]),
      ];
      hit[axis] = bound;
      result.push(hit);
    }
    if (currInside) result.push(curr);
    prev = curr;
  }
  return result;
}

function hasArea(a: Vec3, b: Vec3, c: Vec3): boolean {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  return uy * vz !== uz * vy || uz * vx !== ux * vz || ux * vy !== uy * vx;
}

/** Isi sel dari rentang X poligon di setiap pita baris yang disentuh. */
function rasterize(polygon: Vec3[], grid: GridGeom, mask: Uint8Array): void {
  let minX = Infinity;
  let maxX = -Infinity;
  const [ox, oy] = grid.origin;
  polygon = polygon.map(([x, y, z]) => {
    const col = (x - ox) / grid.cell_m;
    minX = Math.min(minX, col);
    maxX = Math.max(maxX, col);
    return [col, (y - oy) / grid.cell_m, z];
  });
  if (maxX < -CELL_EPSILON || minX > grid.width + CELL_EPSILON) return;
  if (minX < -CELL_EPSILON) polygon = clip(polygon, 0, -CELL_EPSILON, true);
  if (maxX > grid.width + CELL_EPSILON) {
    polygon = clip(polygon, 0, grid.width + CELL_EPSILON, false);
  }

  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of polygon) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const firstRow = Math.max(0, Math.ceil(minY - CELL_EPSILON) - 1);
  const lastRow = Math.min(grid.height - 1, Math.floor(maxY + CELL_EPSILON));

  for (let row = firstRow; row <= lastRow; row++) {
    const lo = row - CELL_EPSILON;
    const hi = row + 1 + CELL_EPSILON;
    let left = Infinity;
    let right = -Infinity;
    let [px, py] = polygon[polygon.length - 1];
    // Ekstrem X berasal dari verteks di pita atau perpotongan sisi dengan tepi pita.
    for (const [x, y] of polygon) {
      if (lo <= y && y <= hi) {
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
      const edgeLo = Math.min(py, y);
      const edgeHi = Math.max(py, y);
      if (edgeLo < lo && lo < edgeHi) {
        const hit = px + ((lo - py) / (y - py)) * (x - px);
        left = Math.min(left, hit);
        right = Math.max(right, hit);
      }
      if (edgeLo < hi && hi < edgeHi) {
        const hit = px + ((hi - py) / (y - py)) * (x - px);
        left = Math.min(left, hit);
        right = Math.max(right, hit);
      }
      px = x;
      py = y;
    }

    // Proyeksi cembung mencakup seluruh rentang X, termasuk bila berupa garis.
    const firstCol = Math.max(0, Math.ceil(left - CELL_EPSILON) - 1);
    const lastCol = Math.min(grid.width - 1, Math.floor(right + CELL_EPSILON));
    if (firstCol <= lastCol) {
      const offset = row * grid.width;
      mask.fill(1, offset + firstCol, offset + lastCol + 1);
    }
  }
}

/** Tandai sel XY di kerangka gedung G yang menyentuh bagian mesh di antara zLo dan zHi. */
export function bandObstacleMask(
  positionsG: Float32Array,
  indices: Uint32Array,
  grid: GridGeom,
  zLo: number,
  zHi: number,
): Uint8Array {
  const mask = new Uint8Array(grid.width * grid.height);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const ai = indices[t] * 3;
    const bi = indices[t + 1] * 3;
    const ci = indices[t + 2] * 3;
    const az = positionsG[ai + 2];
    const bz = positionsG[bi + 2];
    const cz = positionsG[ci + 2];
    const minZ = Math.min(az, bz, cz);
    const maxZ = Math.max(az, bz, cz);
    if (maxZ < zLo || minZ > zHi) continue;

    const a: Vec3 = [positionsG[ai], positionsG[ai + 1], az];
    const b: Vec3 = [positionsG[bi], positionsG[bi + 1], bz];
    const c: Vec3 = [positionsG[ci], positionsG[ci + 1], cz];
    if (!a.every(Number.isFinite) || !b.every(Number.isFinite) || !c.every(Number.isFinite)) {
      continue;
    }
    if (!hasArea(a, b, c)) continue;

    let polygon = [a, b, c];
    if (minZ < zLo) polygon = clip(polygon, 2, zLo, true);
    if (maxZ > zHi) polygon = clip(polygon, 2, zHi, false);
    rasterize(polygon, grid, mask);
  }
  return mask;
}
