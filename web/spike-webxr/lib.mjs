export function intrinsicsFromProjection(p, width, height) {
  return {
    fx: p[0] * width / 2,
    fy: p[5] * height / 2,
    cx: (1 - p[8]) * width / 2,
    cy: (1 + p[9]) * height / 2,
  };
}

export function gToXr([x, y, z]) {
  return [x, z, -y];
}

export function xrToG([x, y, z]) {
  return [x, -z, y];
}

// Rotasi building-from-camera membawa sumbu +Z COLMAP ke kerangka gedung.
export function colmapForwardG([x, y, z, w]) {
  const norm = Math.hypot(x, y, z, w);
  x /= norm;
  y /= norm;
  z /= norm;
  w /= norm;
  return [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
}

function rotateY([x, y, z], radians) {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [cos * x + sin * z, y, cos * z - sin * x];
}

function usableForward(v) {
  const length = Math.hypot(...v);
  return Number.isFinite(length) && length > 0 && Math.hypot(v[0], v[2]) >= 0.3 * length;
}

// Hasilnya memetakan ruang sesi XR ke kerangka gedung yang dinyatakan dalam sumbu XR.
export function solveYawTranslation(camPosXr, camFwdXr, camPosG, camFwdG) {
  const targetForward = gToXr(camFwdG);
  if (!usableForward(camFwdXr) || !usableForward(targetForward)) return null;
  const [sx, , sz] = camFwdXr;
  const [tx, , tz] = targetForward;
  const radians = Math.atan2(sz * tx - sx * tz, sx * tx + sz * tz);
  const rotated = rotateY(camPosXr, radians);
  const translation = gToXr(camPosG).map((value, i) => value - rotated[i]);
  if (!translation.every(Number.isFinite)) return null;
  return { yawDeg: radians * 180 / Math.PI, translation };
}

export function applyAlignment({ yawDeg, translation }, pointXr) {
  return rotateY(pointXr, yawDeg * Math.PI / 180).map((value, i) => value + translation[i]);
}

// Pose WebXR (tangan kanan, kamera menghadap -Z) ke kerangka sesi Unity yang diharapkan /localize-multi
// (tangan kiri, depan kamera = rotasi * +Z): balik sumbu Z, kuaternion dicerminkan terhadap bidang XY.
export function xrPoseToUnity([x, y, z], [qx, qy, qz, qw]) {
  return { ar_position: [x, y, -z], ar_rotation: [-qx, -qy, qz, qw] };
}

// Penyelarasan server (p_U = RotY(yaw) * p_B + t) ke bentuk spike (ruang sesi XR -> gedung bersumbu XR).
// Karena p_XR = cermin(p_U) dan gToXr(p_G) = cermin(p_B): gedung = RotY(yaw) * (p_XR - cermin(t)).
export function unityAlignmentToXr({ yaw_deg, translation: [tx, ty, tz] }) {
  const shift = rotateY([tx, ty, -tz], yaw_deg * Math.PI / 180);
  return { yawDeg: yaw_deg, translation: shift.map((value) => -value) };
}

// Ketajaman gambar abu-abu: variansi respons Laplacian 4 tetangga (makin besar makin tajam).
export function laplacianVariance(gray, width, height) {
  let sum = 0, sumSq = 0, n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const value = gray[i - 1] + gray[i + 1] + gray[i - width] + gray[i + width] - 4 * gray[i];
      sum += value; sumSq += value * value; n++;
    }
  }
  return n ? sumSq / n - (sum / n) ** 2 : 0;
}

// readPixels memberi baris bawah lebih dulu; JPEG butuh baris atas lebih dulu.
export function flipRowsRgba(rgba, width, height) {
  const stride = width * 4;
  const out = new Uint8Array(rgba.length);
  for (let y = 0; y < height; y++) out.set(rgba.subarray(y * stride, (y + 1) * stride), (height - 1 - y) * stride);
  return out;
}

// Readback di luar ukuran tekstur sumber menghasilkan alfa 0. Pojok yang tidak opak berarti frame terpotong.
export function isFullyCovered(rgba, width, height) {
  const alpha = (x, y) => rgba[(y * width + x) * 4 + 3];
  return [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]].every(([x, y]) => alpha(x, y) === 255);
}

// Gerbang gerak (port FrameSelector native): frame saat HP berputar atau berpindah cepat cenderung buram.
export const MAX_ANGULAR_DPS = 30;
export const MAX_LINEAR_MPS = 0.8;

export function motionSpeeds(prev, curr) {
  const dt = (curr.timeMs - prev.timeMs) / 1000;
  if (!(dt > 1e-6)) return null;
  const linearMps = Math.hypot(...curr.position.map((v, i) => v - prev.position[i])) / dt;
  const norm = (q) => Math.hypot(...q);
  const dot = Math.min(1, Math.abs(prev.rotation.reduce((sum, v, i) => sum + v * curr.rotation[i], 0)) /
    (norm(prev.rotation) * norm(curr.rotation)));
  return { linearMps, angularDps: 2 * Math.acos(dot) * 180 / Math.PI / dt };
}

export function motionAllowsCapture(speeds) {
  return !!speeds && speeds.angularDps <= MAX_ANGULAR_DPS && speeds.linearMps <= MAX_LINEAR_MPS;
}

// Heading kamera di bidang lantai (derajat, +Z ke +X); null bila kamera terlalu tegak.
export function headingDeg(forward) {
  return usableForward(forward) ? Math.atan2(forward[0], forward[2]) * 180 / Math.PI : null;
}

function wrapDeg(deg) {
  return ((deg + 180) % 360 + 360) % 360 - 180;
}

function yawDiffDeg(a, b) {
  return Math.abs(wrapDeg(a - b));
}

// Penghalusan koreksi: yaw lewat busur terpendek, translasi linear, t dijepit ke [0, 1].
export function blendAlignment(from, to, t) {
  const k = Math.min(1, Math.max(0, t));
  return {
    yawDeg: wrapDeg(from.yawDeg + k * wrapDeg(to.yawDeg - from.yawDeg)),
    translation: from.translation.map((v, i) => v + k * (to.translation[i] - v)),
  };
}

// Port JumpGuard native (eutopos-mobile feat/markerless-fase2b): anchor dua sumbu (lompatan horizontal dan yaw),
// fix yang setuju dirata-rata tertimbang inlier dengan peluruhan 0,5, fix yang menyimpang menjadi penantang
// yang baru menggantikan anchor setelah cukup dukungan dari sudut pandang yang terpisah.
// Beda dari native (uji 5 Des): dukungan yang diminta dibatasi maxRequiredSupports (native tumbuh tanpa batas, jadi
// loncatan tracking besar di sesi panjang tidak bisa pulih), dan penantang juga menang lewat consecutiveToSwitch fix
// berturut-turut yang saling setuju walau dari sudut pandang yang sama.
export const GUARD_DEFAULTS = {
  jumpM: 3, yawDeg: 15, minChallengerSupports: 2, maxRequiredSupports: 3, consecutiveToSwitch: 3,
  separatedDistM: 1, separatedYawDeg: 30, priorRadiusM: 20, recencyDecay: 0.5,
};

export function createJumpGuard(options = {}) {
  const o = { ...GUARD_DEFAULTS, ...options };
  let anchor = null;
  let challengers = [];
  let lastChallenger = null;

  const support = (c) => c.views.length + c.extra;
  const trustOf = (c) => !c ? "none" : c.forceTrusted || support(c) >= 3 ? "trusted" : support(c) === 2 ? "corroborated" : "provisional";
  const required = () => Math.min(o.maxRequiredSupports, Math.max(o.minChallengerSupports, support(anchor) + 1));

  function accumulate(c, proposed, inliers) {
    const d = o.recencyDecay;
    const w = Math.max(1, inliers);
    const rad = proposed.yawDeg * Math.PI / 180;
    c.w = c.w * d + w;
    c.t = c.t.map((v, i) => v * d + w * proposed.translation[i]);
    c.sin = c.sin * d + w * Math.sin(rad);
    c.cos = c.cos * d + w * Math.cos(rad);
    c.alignment = { yawDeg: Math.atan2(c.sin, c.cos) * 180 / Math.PI, translation: c.t.map((v) => v / c.w) };
  }

  function cluster(proposed, view, inliers, supportCount = 1, forceTrusted = false) {
    const c = { views: [view], extra: Math.max(0, supportCount - 1), forceTrusted, w: 0, t: [0, 0, 0], sin: 0, cos: 0, streak: 0,
      fixes: supportCount };
    accumulate(c, proposed, inliers);
    return c;
  }

  function separated(c, view) {
    return c.views.every((v) => Math.hypot(v.pos[0] - view.pos[0], v.pos[2] - view.pos[2]) >= o.separatedDistM ||
      v.yawDeg === null || view.yawDeg === null || yawDiffDeg(v.yawDeg, view.yawDeg) >= o.separatedYawDeg);
  }

  function add(c, proposed, view, inliers, gain = 1, multi = false) {
    accumulate(c, proposed, inliers);
    c.fixes += gain;
    if (multi) c.forceTrusted = true;
    if (separated(c, view)) {
      c.views.push(view);
      c.extra += gain - 1;
    } else if (multi) {
      c.extra += gain;
    }
  }

  function gap(a, b, camPosXr) {
    const p = applyAlignment(a, camPosXr), q = applyAlignment(b, camPosXr);
    return Math.hypot(p[0] - q[0], p[2] - q[2]);
  }

  function result(decision, extra = {}) {
    return {
      decision, applied: anchor ? anchor.alignment : null, trust: trustOf(anchor), support: anchor ? support(anchor) : 0,
      fixes: anchor ? anchor.fixes : 0,
      jumpM: 0, yawDiffDeg: 0, challengerSupport: 0, required: anchor ? required() : o.minChallengerSupports,
      reason: null, ...extra,
    };
  }

  function challenge(proposed, view, inliers, camPosXr, metrics, gain, multi) {
    let matched = challengers.find((c) => gap(c.alignment, proposed, camPosXr) <= o.jumpM &&
      yawDiffDeg(c.alignment.yawDeg, proposed.yawDeg) <= o.yawDeg);
    if (!matched) {
      matched = cluster(proposed, view, inliers, gain, multi);
      challengers.push(matched);
    } else {
      add(matched, proposed, view, inliers, gain, multi);
    }
    matched.streak = matched === lastChallenger ? matched.streak + 1 : 1;
    lastChallenger = matched;
    const need = required();
    if (support(matched) >= need || matched.streak >= o.consecutiveToSwitch) {
      anchor = matched;
      challengers = [];
      lastChallenger = null;
      return result("confirmed", { ...metrics, challengerSupport: support(anchor), required: need });
    }
    return result("candidate", { ...metrics, challengerSupport: support(matched), required: need });
  }

  function measure(proposed, camPosXr) {
    const jumpM = gap(anchor.alignment, proposed, camPosXr);
    const yawDiff = yawDiffDeg(anchor.alignment.yawDeg, proposed.yawDeg);
    return { jumpM, yawDiffDeg: yawDiff, agrees: jumpM <= o.jumpM && yawDiff <= o.yawDeg };
  }

  return {
    get trust() { return trustOf(anchor); },
    reset() { anchor = null; challengers = []; lastChallenger = null; },

    // count = jumlah fix sepakat yang diwakili (frame sepakat batch multi sempit); tidak menambah dukungan sudut pandang.
    evaluate({ proposed, camPosXr, camYawDeg = null, inliers = 100, ambiguous = false, outsidePrior = false, count = 1 }) {
      const reason = ambiguous && outsidePrior ? "ambiguous_and_outside_prior"
        : ambiguous ? "ambiguous" : outsidePrior ? "outside_prior" : null;
      const view = { pos: camPosXr, yawDeg: camYawDeg };
      if (!anchor) {
        if (reason) return result("rejected", { reason });
        anchor = cluster(proposed, view, inliers);
        anchor.fixes = count;
        challengers = [];
        return result("accepted");
      }
      const { agrees, ...metrics } = measure(proposed, camPosXr);
      if (agrees) {
        challengers = [];
        lastChallenger = null;
        add(anchor, proposed, view, inliers);
        anchor.fixes += count - 1;
        return result("accepted", metrics);
      }
      if (reason) return result("rejected", { ...metrics, reason });
      return challenge(proposed, view, inliers, camPosXr, metrics, 1, false);
    },

    evaluateMulti({ proposed, camPosXr, camYawDeg = null, inliers = 100, framesAgreeing = 0, viewDiverse = false }) {
      if (!viewDiverse || framesAgreeing < 2) {
        return this.evaluate({ proposed, camPosXr, camYawDeg, inliers, count: Math.max(1, framesAgreeing) });
      }
      const view = { pos: camPosXr, yawDeg: camYawDeg };
      if (!anchor) {
        anchor = cluster(proposed, view, inliers, framesAgreeing, true);
        challengers = [];
        return result("accepted");
      }
      const { agrees, ...metrics } = measure(proposed, camPosXr);
      if (trustOf(anchor) !== "trusted") {
        anchor = cluster(proposed, view, inliers, framesAgreeing, true);
        challengers = [];
        return result(agrees ? "accepted" : "confirmed", metrics);
      }
      if (agrees) {
        challengers = [];
        add(anchor, proposed, view, inliers, framesAgreeing, true);
        return result("accepted", metrics);
      }
      return challenge(proposed, view, inliers, camPosXr, metrics, framesAgreeing, true);
    },

    // Petunjuk posisi untuk /localize: posisi kamera di kerangka gedung G, hanya setelah anchor didukung.
    prior(camPosXr) {
      if (!anchor || !["corroborated", "trusted"].includes(trustOf(anchor))) return null;
      const [x, y] = xrToG(applyAlignment(anchor.alignment, camPosXr));
      return { x, y, radiusM: o.priorRadiusM };
    },
  };
}

// Server memperkecil frame ke sisi terpanjang 1024 px sebelum ekstraksi fitur. Memperkecil di HP memberi inlier
// setara (uji kirim ulang 5 Des: median 306 vs 294) dengan unggahan sekitar 3,4 kali lebih kecil.
export const MAX_CAPTURE_SIDE = 1024;

export function captureSize(width, height, maxSide = MAX_CAPTURE_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
}

// Intrinsik dari intrinsicsFromProjection memakai koordinat kontinu (cx = lebar/2), jadi cukup dikali skala.
export function scaleIntrinsics({ fx, fy, cx, cy }, scale) {
  return { fx: fx * scale, fy: fy * scale, cx: cx * scale, cy: cy * scale };
}

// ---- Rute di grid walkable: port server/walkable.py (aturan sama dengan WalkableGrid.cs, fixture bersama). ----
// Sel [row, col], indeks row * width + col, baris naik searah y (kerangka gedung G).

export function gridFromRows(rows, cellM = 1, origin = [0, 0]) {
  const height = rows.length, width = rows[0].length;
  const cells = new Uint8Array(width * height);
  rows.forEach((text, top) => {
    for (let col = 0; col < width; col++) cells[(height - 1 - top) * width + col] = text[col] === "." ? 1 : 0;
  });
  return { cellM, ox: origin[0], oy: origin[1], width, height, cells, targets: [] };
}

// Objek "walkable" dari /navgraph. Bit little-endian seperti np.packbits(bitorder="little").
export function decodeWalkable(w) {
  if (w?.frame !== "building" || w.units !== "m") throw new Error("walkable harus frame building, units m");
  const { width, height, cell_m: cellM, origin } = w;
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width * height <= 1_000_000)) {
    throw new Error("ukuran grid tidak sah");
  }
  if (!(cellM > 0) || !Array.isArray(origin) || origin.length !== 2) throw new Error("cell_m atau origin tidak sah");
  const raw = Uint8Array.from(atob(w.bits), (ch) => ch.charCodeAt(0));
  const n = width * height;
  if (raw.length !== Math.ceil(n / 8)) throw new Error("bits tidak cocok dengan width * height");
  const cells = new Uint8Array(n);
  for (let i = 0; i < n; i++) cells[i] = (raw[i >> 3] >> (i & 7)) & 1;
  const targets = (w.targets ?? []).filter((t) => Number.isFinite(t?.x) && Number.isFinite(t?.y));
  return { cellM, ox: origin[0], oy: origin[1], width, height, cells, targets };
}

function walkable(g, col, row) {
  return col >= 0 && col < g.width && row >= 0 && row < g.height && g.cells[row * g.width + col] === 1;
}

function cellOf(g, [px, py]) {
  return [Math.floor((px - g.ox) / g.cellM), Math.floor((py - g.oy) / g.cellM)];
}

// Sel sendiri bila walkable; selain itu sel walkable terdekat (seri: indeks terkecil). -1 bila tidak ada.
function anchorCell(g, p) {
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

const NEIGHBORS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]; // urutan = tie-break

function passable(g, col, row, dx, dy) {
  const nc = col + dx, nr = row + dy;
  if (!walkable(g, nc, nr)) return false;
  return dx === 0 || dy === 0 || (g.cells[row * g.width + nc] === 1 && g.cells[nr * g.width + col] === 1);
}

function heuristic(idx, goal, w) {
  const dx = Math.abs(idx % w - goal % w), dy = Math.abs(Math.floor(idx / w) - Math.floor(goal / w));
  return 10 * Math.max(dx, dy) + 4 * Math.min(dx, dy);
}

// Antrian prioritas biner dengan kunci (f, h, indeks), sama dengan heapq tuple di server.
function lessKey(a, b) {
  return a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
}

function heapPush(heap, item) {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const up = (i - 1) >> 1;
    if (!lessKey(heap[i], heap[up])) break;
    [heap[i], heap[up]] = [heap[up], heap[i]];
    i = up;
  }
}

function heapPop(heap) {
  const top = heap[0], last = heap.pop();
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

function astar(g, start, goal) {
  const w = g.width;
  const best = new Map([[start, 0]]);
  const parent = new Map();
  const closed = new Uint8Array(g.cells.length);
  const h0 = heuristic(start, goal, w);
  const heap = [[h0, h0, start]];
  while (heap.length) {
    const idx = heapPop(heap)[2];
    if (closed[idx]) continue;
    if (idx === goal) {
      const path = [idx];
      while (path[path.length - 1] !== start) path.push(parent.get(path[path.length - 1]));
      return path.reverse();
    }
    closed[idx] = 1;
    const row = Math.floor(idx / w), col = idx % w;
    for (const [dx, dy] of NEIGHBORS) {
      if (!passable(g, col, row, dx, dy)) continue;
      const n = (row + dy) * w + col + dx;
      if (closed[n]) continue;
      const cost = best.get(idx) + (dx === 0 || dy === 0 ? 10 : 14);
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
function lineOfSight(g, a, b) {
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
export function planRoute(g, start, goal) {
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
  const own = (p) => walkable(g, ...cellOf(g, p));
  const startOk = own(start), goalOk = own(goal);
  let mid;
  if (kept.length === 1) {
    mid = startOk && goalOk ? [] : kept;
  } else {
    mid = kept.slice();
    if (goalOk) mid.pop();
    if (startOk) mid.shift();
  }
  const centers = mid.map((n) => [g.ox + (n % g.width + 0.5) * g.cellM, g.oy + (Math.floor(n / g.width) + 0.5) * g.cellM]);
  const points = [[start[0], start[1]], ...centers, [goal[0], goal[1]]];
  let lengthM = 0;
  for (let k = 1; k < points.length; k++) lengthM += Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]);
  return { points, lengthM };
}

// Port ChevronPlacer native: chevron k berada k * spacing - phase dari TUJUAN (panjang busur), jadi diam di dunia
// saat pengguna berjalan dan mengalir ke tujuan saat phase naik. Hanya chevron dalam [minAhead, maxAhead] dari
// pengguna; alfa memudar di fade terakhir sebelum maxAhead.
export function placeChevrons(points, spacingM, phaseM, maxAheadM, fadeM, minAheadM = 0.5) {
  if (phaseM < 0 || phaseM >= spacingM) throw new RangeError("phase harus di [0, spacing)");
  const result = [];
  if (!points || points.length < 2) return result;
  const segLen = [];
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
    const direction = [(points[seg + 1][0] - points[seg][0]) / segLen[seg], (points[seg + 1][1] - points[seg][1]) / segLen[seg]];
    const along = Math.min(left, segLen[seg]);
    const position = [points[seg][0] + direction[0] * along, points[seg][1] + direction[1] * along];
    const alpha = fadeM > 0 ? Math.min(1, Math.max(0, (maxAheadM - s) / fadeM)) : 1;
    result.push({ index: k, position, direction, alpha });
  }
  return result;
}

// ---- Penyaring kualitas fix dan deteksi loncatan tracking (diagnosis drift 5 Des, log uji-v4-1222). ----
// Fix yang salah 3 sampai 5 m semuanya berinlier rendah (51 sampai 175) dan tinggi kamera VPS-nya 0,75 sampai 1,24 m,
// sedangkan fix benar 1,46 sampai 1,65 m di atas lantai.
// Ambang inlier 100 (server dan native: 50). Uji v5 menunjukkan fix 100 sampai 200 inlier umumnya benar; fix salah di
// rentang itu tertangkap cek tinggi kamera atau penjaga lompatan, jadi ambang 200 hanya memperlambat.
export const QUALITY = { minInliers: 100, minHeightM: 1.0, maxHeightM: 2.0, maxHeightDeviationM: 0.25 };

export function fixQuality({ inliers, cameraHeightM, referenceHeightM = null }, q = QUALITY) {
  if (!(inliers >= q.minInliers)) return { ok: false, reason: "inlier_rendah" };
  if (!(cameraHeightM >= q.minHeightM && cameraHeightM <= q.maxHeightM)) return { ok: false, reason: "tinggi_tidak_wajar" };
  if (referenceHeightM !== null && Math.abs(cameraHeightM - referenceHeightM) > q.maxHeightDeviationM) {
    return { ok: false, reason: "tinggi_menyimpang" };
  }
  return { ok: true, reason: null };
}

export function median(values) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// Loncatan pose antar frame yang mustahil untuk tangan manusia (lebih dari 3 m/s atau 300 derajat/s) berarti
// tracking WebXR mengoreksi dirinya. Jeda frame panjang (di atas 200 ms) diabaikan.
export function isTrackingJump(prev, curr, { maxLinearMps = 3, maxAngularDps = 300, maxGapMs = 200 } = {}) {
  if (!prev || !curr || curr.timeMs - prev.timeMs > maxGapMs) return false;
  const speeds = motionSpeeds(prev, curr);
  return !!speeds && (speeds.linearMps > maxLinearMps || speeds.angularDps > maxAngularDps);
}

// Arah depan kamera WebXR (rotasi * -Z).
export function xrForward([x, y, z, w]) {
  return [-2 * (x * z + w * y), -2 * (y * z - w * x), -(1 - 2 * (x * x + y * y))];
}

// Dua penyelarasan sepakat bila posisi kamera yang dihasilkan berselisih <= maxM (horizontal) dan yaw <= maxYawDeg
// (ambang konsensus server: 0,5 m dan 5 derajat).
export function alignmentsAgree(a, b, camPosXr, maxM = 0.5, maxYawDeg = 5) {
  const p = applyAlignment(a, camPosXr), q = applyAlignment(b, camPosXr);
  return Math.hypot(p[0] - q[0], p[2] - q[2]) <= maxM && yawDiffDeg(a.yawDeg, b.yawDeg) <= maxYawDeg;
}

// Hasil multi hanya dipercaya bila frame terkuat (yang punya pose) ikut sepakat dengan konsensus server.
export function strongestFrameAgrees(frames, consensus) {
  const usable = frames.filter((f) => f.alignment);
  if (!usable.length) return false;
  const best = usable.reduce((a, b) => (b.inliers > a.inliers ? b : a));
  return alignmentsAgree(best.alignment, consensus, best.camPosXr);
}

// ---- Kelancaran ala MultiSet: konten hanya digerakkan tracking HP; koreksi VPS kecil tidak menggeser konten, dan
// setelah anchor stabil koreksi dijarangkan (MultiSet: lokalisasi berkala bawaan mati, bila nyala tiap 30 s). ----
export const DEADBAND = { posM: 0.1, yawDeg: 1 };
export const FAST_INTERVAL_MS = 3000;
export const STABLE_INTERVAL_MS = 15000;
export const STABLE_FIXES = 3;

// True bila koreksi cukup besar untuk menggeser konten: posisi kamera di gedung berubah > posM atau yaw > yawDeg.
export function exceedsDeadband(shown, target, camPosXr, d = DEADBAND) {
  const p = applyAlignment(shown, camPosXr), q = applyAlignment(target, camPosXr);
  return Math.hypot(p[0] - q[0], p[2] - q[2]) > d.posM || yawDiffDeg(shown.yawDeg, target.yawDeg) > d.yawDeg;
}

// Jeda ke koreksi berikutnya: cepat sampai anchor punya STABLE_FIXES fix sepakat, lambat sesudahnya, dan kembali
// cepat begitu ada penantang, penolakan, atau fix gagal (g null).
export function correctionIntervalMs(g) {
  return g && ["accepted", "confirmed"].includes(g.decision) && g.fixes >= STABLE_FIXES
    ? STABLE_INTERVAL_MS : FAST_INTERVAL_MS;
}
