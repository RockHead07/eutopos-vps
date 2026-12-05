// Pin POI dan minimap untuk navigasi WebXR. Port PoiPointerLayout.cs, PoiLabel.cs, PoiPin.cs (konstanta), dan
// MiniMap.cs dari eutopos-mobile, supaya tampilan web sama dengan aplikasi native.
import type { Vec2 } from "./frame.ts";
import type { WalkGrid } from "./route.ts";

// Ujung penunjuk 1,15 m di atas lantai: badannya (0,35 m) setinggi mata, jadi tampil di tengah layar saat ponsel
// dipegang biasa. Bergoyang 4 cm pada 0,8 Hz, teks label diperbarui paling cepat 5 kali per detik.
export const POI_PIN = {
  tipHeightM: 1.15, pointerHeightM: 0.35, bobM: 0.04, bobHz: 0.8, labelClearanceM: 0.23, textEveryMs: 200,
  labelPx: [420, 110] as const, scalePerMeter: 0.0005, minScale: 0.0008, maxScale: 0.004,
};

export function pointerScale(boundsHeight: number, targetHeightM: number): number {
  if (!Number.isFinite(boundsHeight) || boundsHeight <= 1e-6) return 0;
  if (!Number.isFinite(targetHeightM) || targetHeightM <= 0) return 0;
  return targetHeightM / boundsHeight;
}

/** Geser model supaya verteks terendah (ujung penunjuk) berada di titik asal entitas. */
export function tipOffsetY(boundsMinY: number, scale: number): number {
  return boundsMinY === 0 ? 0 : -boundsMinY * scale;
}

/** Teks di atas pin: nama ruangan dan jarak menurut aplikasi (satu desimal, titik), sama dengan native. */
export function formatPoiLabel(name: string | null | undefined, distanceM: number): string {
  return `${name ? name : "?"}, ${distanceM.toFixed(1)} m`;
}

export function bobOffsetM(timeS: number): number {
  return Math.sin(timeS * Math.PI * 2 * POI_PIN.bobHz) * POI_PIN.bobM;
}

/** Ukuran satu piksel kanvas label di dunia (meter), membesar dengan jarak dalam batas native. */
export function labelMetresPerPixel(distanceM: number): number {
  return Math.min(POI_PIN.maxScale, Math.max(POI_PIN.minScale, distanceM * POI_PIN.scalePerMeter));
}

export const MINIMAP = { size: 256, margin: 16 };
export type MinimapFit = { minX: number; minY: number; span: number };

// Kotak pembatas sel walkable (grid punya margin kosong di sekelilingnya); seluruh grid bila tidak ada sel walkable.
export function minimapFit(grid: WalkGrid): MinimapFit {
  let c0 = grid.width, c1 = -1, r0 = grid.height, r1 = -1;
  for (let r = 0; r < grid.height; r++) {
    for (let c = 0; c < grid.width; c++) {
      if (grid.cells[r * grid.width + c] !== 1) continue;
      c0 = Math.min(c0, c); c1 = Math.max(c1, c); r0 = Math.min(r0, r); r1 = Math.max(r1, r);
    }
  }
  if (c1 < 0) { c0 = 0; c1 = grid.width - 1; r0 = 0; r1 = grid.height - 1; }
  return {
    minX: grid.ox + c0 * grid.cellM,
    minY: grid.oy + r0 * grid.cellM,
    span: Math.max((c1 - c0 + 1) * grid.cellM, (r1 - r0 + 1) * grid.cellM, 1),
  };
}

/** Titik G ke piksel kanvas (asal kiri atas, y ke bawah), dengan skala dan margin native. */
export function minimapPixel(fit: MinimapFit, [x, y]: Vec2, size = MINIMAP.size, margin = MINIMAP.margin): Vec2 {
  const scale = (size - 2 * margin) / fit.span;
  const px = margin + Math.trunc((x - fit.minX) * scale);
  const py = margin + Math.trunc((y - fit.minY) * scale);
  return [px, size - 1 - py];
}
