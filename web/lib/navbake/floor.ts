/** Taksir elevasi lantai `floor_z` di G dari histogram luas segitiga mesh (spec 6.3 butir 8). */

export function estimateFloorZ(
  positionsG: Float32Array,
  indices: Uint32Array,
  cameraZ: number[],
  maxSlopeDeg: number,
  phoneHeightM = 1.3,
): number | null {
  if (cameraZ.length === 0 || indices.length < 3) return null;

  const sorted = [...cameraZ].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const med = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

  const h0 = med - phoneHeightM;
  const zLo = h0 - 0.5;
  const zHi = h0 + 0.5;
  const cosMax = Math.cos((maxSlopeDeg * Math.PI) / 180);
  const binCount = 100;
  const binWidth = 0.01;
  const bins = new Float64Array(binCount);
  let anyHit = false;

  for (let t = 0; t + 2 < indices.length; t += 3) {
    const o0 = indices[t] * 3;
    const o1 = indices[t + 1] * 3;
    const o2 = indices[t + 2] * 3;
    const az = positionsG[o0 + 2];
    const bz = positionsG[o1 + 2];
    const cz = positionsG[o2 + 2];
    const zc = (az + bz + cz) / 3;
    if (zc < zLo || zc > zHi) continue;

    const ax = positionsG[o0];
    const ay = positionsG[o0 + 1];
    const abx = positionsG[o1] - ax;
    const aby = positionsG[o1 + 1] - ay;
    const abz = bz - az;
    const acx = positionsG[o2] - ax;
    const acy = positionsG[o2 + 1] - ay;
    const acz = cz - az;

    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const norm = Math.hypot(nx, ny, nz);
    if (norm < 1e-12) continue;
    if (Math.abs(nz) / norm < cosMax) continue;

    let k = Math.floor((zc - zLo) / binWidth);
    if (k === binCount) k = binCount - 1;
    if (k >= 0 && k < binCount) {
      bins[k] += norm * 0.5;
      anyHit = true;
    }
  }

  if (!anyHit) return null;

  let bestK = 0;
  let bestWeight = bins[0];
  for (let k = 1; k < binCount; k++) {
    if (bins[k] > bestWeight) {
      bestWeight = bins[k];
      bestK = k;
    }
  }
  return zLo + (bestK + 0.5) * binWidth;
}
