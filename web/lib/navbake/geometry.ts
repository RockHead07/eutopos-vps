import type { GridGeom, NavObjectData, Vec3 } from "./types";

/** Konversi titik kerangka gedung G (x, y, z; z ke atas) ke Recast/GLB (x, z, -y). */
export function gToRecast(p: Vec3): Vec3 {
  return [p[0], p[2], p[1] === 0 ? 0 : -p[1]];
}

/** Empat sudut bidang XY kotak di G, diputar yaw_deg berlawanan jarum jam dari +z, urutan CCW. */
export function boxCornersXY(o: NavObjectData): [number, number][] {
  const hx = o.size[0] / 2;
  const hy = o.size[1] / 2;
  const rad = (o.yaw_deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = o.center[0];
  const cy = o.center[1];
  const local: [number, number][] = [
    [-hx, -hy],
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
  ];
  return local.map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]);
}

/** Dua segitiga Plane di kerangka Recast menghadap +Y (atas). */
export function planeTriangles(o: NavObjectData): { verts: number[]; tris: number[] } {
  const corners = boxCornersXY(o);
  const cz = o.center[2];
  const verts: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = corners[i];
    const [rx, ry, rz] = gToRecast([x, y, cz]);
    verts.push(rx, ry, rz);
  }
  return { verts, tris: [0, 1, 2, 0, 2, 3] };
}

/** Buang segitiga yang centroid-nya berada di dalam kotak ignore (termasuk tepi inklusif). */
export function dropIgnored(
  positionsG: Float32Array,
  indices: Uint32Array,
  ignores: NavObjectData[],
): Uint32Array {
  if (ignores.length === 0) return indices.slice();

  const boxes = ignores.map((o) => {
    const rad = (o.yaw_deg * Math.PI) / 180;
    return {
      cx: o.center[0],
      cy: o.center[1],
      cz: o.center[2],
      hx: o.size[0] / 2,
      hy: o.size[1] / 2,
      hz: o.size[2] / 2,
      cos: Math.cos(rad),
      sin: Math.sin(rad),
    };
  });

  const out = new Uint32Array(indices.length);
  let write = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t];
    const i1 = indices[t + 1];
    const i2 = indices[t + 2];
    const o0 = i0 * 3;
    const o1 = i1 * 3;
    const o2 = i2 * 3;
    const mx = (positionsG[o0] + positionsG[o1] + positionsG[o2]) / 3;
    const my = (positionsG[o0 + 1] + positionsG[o1 + 1] + positionsG[o2 + 1]) / 3;
    const mz = (positionsG[o0 + 2] + positionsG[o1 + 2] + positionsG[o2 + 2]) / 3;

    let ignored = false;
    for (let b = 0; b < boxes.length; b++) {
      const box = boxes[b];
      if (Math.abs(mz - box.cz) > box.hz) continue;
      const dx = mx - box.cx;
      const dy = my - box.cy;
      const lx = dx * box.cos + dy * box.sin;
      const ly = -dx * box.sin + dy * box.cos;
      if (Math.abs(lx) <= box.hx && Math.abs(ly) <= box.hy) {
        ignored = true;
        break;
      }
    }
    if (!ignored) {
      out[write++] = i0;
      out[write++] = i1;
      out[write++] = i2;
    }
  }
  return out.subarray(0, write);
}

/** Batas bmin/bmax Recast yang selaras dengan kolom grid walkable. */
export function recastBounds(
  grid: GridGeom,
  zMinG: number,
  zMaxG: number,
): { bmin: Vec3; bmax: Vec3 } {
  const [ox, oy] = grid.origin;
  return {
    bmin: [ox, zMinG, -(oy + grid.height * grid.cell_m)],
    bmax: [ox + grid.width * grid.cell_m, zMaxG, -oy],
  };
}

/** Pemetaan kolom Recast (cx, cz) ke indeks sel grid [row, col]. */
export function cellToRowCol(cx: number, cz: number, grid: GridGeom): [number, number] {
  return [grid.height - 1 - cz, cx];
}
