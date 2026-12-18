// Rute di grid walkable dan penempatan chevron untuk navigasi WebXR. Port dari spike web/spike-webxr/lib.mjs.
// A* dan pelurusan sama persis dengan server/walkable.py dan WalkableGrid.cs (fixture bersama
// tests/fixtures/walkable_cases.json). Sel [row, col], indeks row * width + col, baris naik searah y (kerangka G).
import { decodeBits } from "../walkable.ts";
import type { Vec2, Vec3 } from "./frame.ts";

export type { Vec2, Vec3 } from "./frame.ts";
export type WalkTarget = { id?: string; name: string; x: number; y: number };
export type WalkGrid = {
  cellM: number; ox: number; oy: number; width: number; height: number; cells: Uint8Array; targets: WalkTarget[];
};
export type Route = { points: Vec2[]; lengthM: number };
export type Chevron = { index: number; position: Vec2; direction: Vec2; alpha: number };

export function gridFromRows(rows: string[], cellM = 1, origin: Vec2 = [0, 0]): WalkGrid {
  const height = rows.length, width = rows[0].length;
  const cells = new Uint8Array(width * height);
  rows.forEach((text, top) => {
    for (let col = 0; col < width; col++) cells[(height - 1 - top) * width + col] = text[col] === "." ? 1 : 0;
  });
  return { cellM, ox: origin[0], oy: origin[1], width, height, cells, targets: [] };
}

type RawTarget = { id?: unknown; name?: unknown; x?: unknown; y?: unknown };

// Objek "walkable" dari /navgraph. Bit little-endian seperti np.packbits(bitorder="little").
export function decodeWalkable(w: {
  frame?: unknown; units?: unknown; cell_m?: unknown; origin?: unknown; width?: unknown; height?: unknown;
  bits?: unknown; targets?: unknown;
}): WalkGrid {
  if (w?.frame !== "building" || w.units !== "m") throw new Error("walkable harus frame building, units m");
  const { width, height, cell_m: cellM, origin } = w;
  if (!(typeof width === "number" && typeof height === "number" && Number.isInteger(width) && Number.isInteger(height) &&
    width > 0 && height > 0 && width * height <= 1_000_000)) {
    throw new Error("ukuran grid tidak sah");
  }
  if (!(typeof cellM === "number" && cellM > 0) || !Array.isArray(origin) || origin.length !== 2) {
    throw new Error("cell_m atau origin tidak sah");
  }
  if (typeof w.bits !== "string") throw new Error("bits kosong");
  const raw = decodeBits(w.bits);
  const n = width * height;
  if (raw.length !== Math.ceil(n / 8)) throw new Error("bits tidak cocok dengan width * height");
  const cells = new Uint8Array(n);
  for (let i = 0; i < n; i++) cells[i] = (raw[i >> 3] >> (i & 7)) & 1;
  const targets = (Array.isArray(w.targets) ? (w.targets as RawTarget[]) : [])
    .filter((t) => typeof t?.x === "number" && typeof t?.y === "number" && Number.isFinite(t.x) && Number.isFinite(t.y) &&
      typeof t.name === "string" && t.name.length > 0)
    .map((t) => ({ id: typeof t.id === "string" ? t.id : undefined, name: t.name as string, x: t.x as number, y: t.y as number }));
  return { cellM, ox: Number(origin[0]), oy: Number(origin[1]), width, height, cells, targets };
}

function walkable(g: WalkGrid, col: number, row: number): boolean {
  return col >= 0 && col < g.width && row >= 0 && row < g.height && g.cells[row * g.width + col] === 1;
}

function cellOf(g: WalkGrid, [px, py]: Vec2): Vec2 {
  return [Math.floor((px - g.ox) / g.cellM), Math.floor((py - g.oy) / g.cellM)];
}

// Sel sendiri bila walkable; selain itu sel walkable terdekat (seri: indeks terkecil). -1 bila tidak ada.
function anchorCell(g: WalkGrid, p: Vec2): number {
  const [col, row] = cellOf(g, p);
  if (walkable(g, col, row)) return row * g.width + col;
  let best = -1, bestD2 = Infinity;
  for (let i = 0; i < g.cells.length; i++) {
    if (!g.cells[i]) continue;
    const dx = g.ox + (i % g.width + 0.5) * g.cellM - p[0], dy = g.oy + (Math.floor(i / g.width) + 0.5) * g.cellM - p[1];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) { bestD2 = d2; best = i; }
  }
  return best;
}

const NEIGHBORS: Vec2[] = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]; // urutan = tie-break

function passable(g: WalkGrid, col: number, row: number, dx: number, dy: number): boolean {
  const nc = col + dx, nr = row + dy;
  if (!walkable(g, nc, nr)) return false;
  return dx === 0 || dy === 0 || (g.cells[row * g.width + nc] === 1 && g.cells[nr * g.width + col] === 1);
}

function heuristic(idx: number, goal: number, w: number): number {
  const dx = Math.abs(idx % w - goal % w), dy = Math.abs(Math.floor(idx / w) - Math.floor(goal / w));
  return 10 * Math.max(dx, dy) + 4 * Math.min(dx, dy);
}

type Key = [number, number, number];

// Antrian prioritas biner dengan kunci (f, h, indeks), sama dengan heapq tuple di server.
function lessKey(a: Key, b: Key): boolean {
  return a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
}

function heapPush(heap: Key[], item: Key) {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const up = (i - 1) >> 1;
    if (!lessKey(heap[i], heap[up])) break;
    [heap[i], heap[up]] = [heap[up], heap[i]];
    i = up;
  }
}

function heapPop(heap: Key[]): Key {
  const top = heap[0], last = heap.pop() as Key;
  if (heap.length) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < heap.length && lessKey(heap[l], heap[m])) m = l;
      if (r < heap.length && lessKey(heap[r], heap[m])) m = r;
      if (m === i) break;
      [heap[i], heap[m]] = [heap[m], heap[i]];
      i = m;
    }
  }
  return top;
}

function astar(g: WalkGrid, start: number, goal: number): number[] | null {
  const w = g.width;
  const best = new Map<number, number>([[start, 0]]);
  const parent = new Map<number, number>();
  const closed = new Uint8Array(g.cells.length);
  const h0 = heuristic(start, goal, w);
  const heap: Key[] = [[h0, h0, start]];
  while (heap.length) {
    const idx = heapPop(heap)[2];
    if (closed[idx]) continue;
    if (idx === goal) {
      const path = [idx];
      while (path[path.length - 1] !== start) path.push(parent.get(path[path.length - 1]) as number);
      return path.reverse();
    }
    closed[idx] = 1;
    const row = Math.floor(idx / w), col = idx % w;
    for (const [dx, dy] of NEIGHBORS) {
      if (!passable(g, col, row, dx, dy)) continue;
      const n = (row + dy) * w + col + dx;
      if (closed[n]) continue;
      const cost = (best.get(idx) as number) + (dx === 0 || dy === 0 ? 10 : 14);
      if (cost < (best.get(n) ?? Infinity)) {
        best.set(n, cost);
        parent.set(n, idx);
        const hn = heuristic(n, goal, w);
        heapPush(heap, [cost + hn, hn, n]);
      }
    }
  }
  return null;
}

// Garis pandang Bresenham bilangan bulat: semua sel yang dilalui walkable.
function lineOfSight(g: WalkGrid, a: number, b: number): boolean {
  const w = g.width;
  let x0 = a % w, y0 = Math.floor(a / w);
  const x1 = b % w, y1 = Math.floor(b / w);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    if (g.cells[y0 * w + x0] !== 1) return false;
    if (x0 === x1 && y0 === y1) return true;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

// Rute start ke goal: A* lalu diluruskan. points = [start persis, pusat sel belokan, goal persis]; null bila buntu.
export function planRoute(g: WalkGrid, start: Vec2, goal: Vec2): Route | null {
  const a = anchorCell(g, start), b = anchorCell(g, goal);
  if (a < 0 || b < 0) return null;
  const path = astar(g, a, b);
  if (!path) return null;
  const kept = [path[0]];
  let i = 0;
  while (i < path.length - 1) {
    let j = path.length - 1;
    while (j > i + 1 && !lineOfSight(g, path[i], path[j])) j--;
    kept.push(path[j]);
    i = j;
  }
  const own = (p: Vec2) => walkable(g, ...cellOf(g, p));
  const startOk = own(start), goalOk = own(goal);
  let mid: number[];
  if (kept.length === 1) {
    mid = startOk && goalOk ? [] : kept;
  } else {
    mid = kept.slice();
    if (goalOk) mid.pop();
    if (startOk) mid.shift();
  }
  const centers = mid.map((n): Vec2 => [g.ox + (n % g.width + 0.5) * g.cellM, g.oy + (Math.floor(n / g.width) + 0.5) * g.cellM]);
  const points: Vec2[] = [[start[0], start[1]], ...centers, [goal[0], goal[1]]];
  let lengthM = 0;
  for (let k = 1; k < points.length; k++) lengthM += Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]);
  return { points, lengthM };
}

// Port ChevronPlacer native: chevron k berada k * spacing - phase dari TUJUAN (panjang busur), jadi diam di dunia
// saat pengguna berjalan dan mengalir ke tujuan saat phase naik. Hanya chevron dalam [minAhead, maxAhead] dari
// pengguna; alfa memudar di fade terakhir sebelum maxAhead.
export function placeChevrons(
  points: readonly Vec2[] | null, spacingM: number, phaseM: number, maxAheadM: number, fadeM: number, minAheadM = 0.5,
): Chevron[] {
  if (phaseM < 0 || phaseM >= spacingM) throw new RangeError("phase harus di [0, spacing)");
  const result: Chevron[] = [];
  if (!points || points.length < 2) return result;
  const segLen: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    segLen.push(len);
    total += len;
  }
  if (total < minAheadM) return result;
  for (let k = 0; ; k++) {
    const fromGoal = k * spacingM - phaseM;
    if (fromGoal < 0) continue;
    const s = total - fromGoal;
    if (s < minAheadM) break;
    if (s > maxAheadM) continue;
    let left = s, seg = 0;
    while (seg < segLen.length - 1 && left > segLen[seg]) { left -= segLen[seg]; seg++; }
    if (segLen[seg] < 1e-6) continue;
    const direction: Vec2 = [(points[seg + 1][0] - points[seg][0]) / segLen[seg], (points[seg + 1][1] - points[seg][1]) / segLen[seg]];
    const along = Math.min(left, segLen[seg]);
    const position: Vec2 = [points[seg][0] + direction[0] * along, points[seg][1] + direction[1] * along];
    const alpha = fadeM > 0 ? Math.min(1, Math.max(0, (maxAheadM - s) / fadeM)) : 1;
    result.push({ index: k, position, direction, alpha });
  }
  return result;
}

export type FlowOptions = {
  spacingM: number; flowM: number; maxAheadM: number; fadeFarM: number; fadeNearM: number; fadeGoalM: number; minAheadM: number;
};
export type FlowChevron = { id: number; position: Vec2; direction: Vec2; alpha: number };
export type FlowChevron3 = { id: number; position: Vec3; direction: Vec3; alpha: number };

// Aliran chevron yang kontinu (perbaikan atas ChevronPlacer native, 5 Des). flowM = jarak alir total (waktu x kecepatan),
// tidak dipotong ke satu spasi, sehingga id = k + putaran tetap untuk chevron fisik yang sama: chevron tidak pernah
// bertukar slot saat fase berputar (dulu tiap 0,9 m semua indeks bergeser satu dan chevron tampak tersentak mundur).
// Alfa memudar masuk sejauh fadeNearM setelah minAheadM, memudar keluar fadeFarM sebelum maxAheadM, dan fadeGoalM
// sebelum tujuan, jadi chevron muncul dan hilang perlahan.
export function flowChevrons(points: readonly Vec2[] | null, o: FlowOptions): FlowChevron[] {
  if (!points || points.length < 2) return [];
  let cycle = Math.floor(o.flowM / o.spacingM);
  let phase = o.flowM - cycle * o.spacingM;
  if (!(phase >= 0 && phase < o.spacingM)) { cycle += 1; phase = 0; }
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  const ramp = (value: number, length: number) => (length > 0 ? value / length : value >= 0 ? 1 : 0);
  return placeChevrons(points, o.spacingM, phase, o.maxAheadM, 0, o.minAheadM).map((c) => {
    const fromGoal = c.index * o.spacingM - phase;
    const ahead = total - fromGoal;
    const alpha = Math.max(0, Math.min(1,
      ramp(ahead - o.minAheadM, o.fadeNearM), ramp(o.maxAheadM - ahead, o.fadeFarM), ramp(fromGoal, o.fadeGoalM)));
    return { id: c.index + cycle, position: c.position, direction: c.direction, alpha };
  });
}

// Versi 3D dari flowChevrons: jarak busur, fase, dan pemudaran diukur sepanjang garis 3D, arah bersatuan 1
// mengikuti kemiringan ruas. Pada garis datar dengan z tetap, id, alpha, dan x, y sama persis dengan flowChevrons.
export function flowChevrons3(points: readonly Vec3[] | null, o: FlowOptions): FlowChevron3[] {
  if (!points || points.length < 2) return [];
  let cycle = Math.floor(o.flowM / o.spacingM);
  let phase = o.flowM - cycle * o.spacingM;
  if (!(phase >= 0 && phase < o.spacingM)) { cycle += 1; phase = 0; }
  const segLen: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(
      points[i + 1][0] - points[i][0],
      points[i + 1][1] - points[i][1],
      points[i + 1][2] - points[i][2],
    );
    segLen.push(len);
    total += len;
  }
  if (total < o.minAheadM) return [];
  const ramp = (value: number, length: number) => (length > 0 ? value / length : value >= 0 ? 1 : 0);
  const result: FlowChevron3[] = [];
  for (let k = 0; ; k++) {
    const fromGoal = k * o.spacingM - phase;
    if (fromGoal < 0) continue;
    const s = total - fromGoal;
    if (s < o.minAheadM) break;
    if (s > o.maxAheadM) continue;
    let left = s, seg = 0;
    while (seg < segLen.length - 1 && left > segLen[seg]) { left -= segLen[seg]; seg++; }
    const len = segLen[seg];
    if (len < 1e-6) continue;
    const direction: Vec3 = [
      (points[seg + 1][0] - points[seg][0]) / len,
      (points[seg + 1][1] - points[seg][1]) / len,
      (points[seg + 1][2] - points[seg][2]) / len,
    ];
    const along = Math.min(left, len);
    const position: Vec3 = [
      points[seg][0] + direction[0] * along,
      points[seg][1] + direction[1] * along,
      points[seg][2] + direction[2] * along,
    ];
    const alpha = Math.max(0, Math.min(1,
      ramp(s - o.minAheadM, o.fadeNearM), ramp(o.maxAheadM - s, o.fadeFarM), ramp(fromGoal, o.fadeGoalM)));
    result.push({ id: k + cycle, position, direction, alpha });
  }
  return result;
}
