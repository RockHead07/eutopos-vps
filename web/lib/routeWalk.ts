/** Simulasi jalan uji rute, dipakai halaman 2D dan editor 3D. Nilai sama dengan aplikasi ponsel (NavGraph.Arrived). */
import type { XY } from "./api.ts";

export const ARRIVE_M = 1.0;
export const WALK_MPS = 1.0;

const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Titik setelah menempuh `meters` sepanjang polyline; melewati ujung = titik terakhir. */
export function pointAlong(points: XY[], meters: number): XY {
  let left = meters;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const seg = dist(a, b);
    if (seg > 0 && left <= seg) {
      const k = left / seg;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    }
    left -= seg;
  }
  return points[points.length - 1];
}

export function arrived(p: XY, target: XY): boolean {
  return dist(p, target) < ARRIVE_M;
}
