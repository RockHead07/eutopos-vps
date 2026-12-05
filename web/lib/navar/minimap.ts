// Minimap HUD seperti MiniMap.cs native: sel walkable abu-abu, tujuan oranye, rute biru, pengguna merah dengan garis
// arah 18 piksel. Latar grid dihitung sekali per grid; tiap gambar hanya menimpa titik dan garis.
import type { Vec2 } from "@/lib/navcore/frame";
import { MINIMAP, minimapFit, minimapPixel, type MinimapFit } from "@/lib/navcore/poi";
import type { Route, WalkGrid } from "@/lib/navcore/route";

export type MinimapView = { draw(route: Route | null, user: Vec2 | null, headingG: Vec2 | null): void };

export function createMinimap(canvas: HTMLCanvasElement, grid: WalkGrid, targetNames: Set<string>): MinimapView {
  const { size, margin } = MINIMAP;
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d")!;
  const fit: MinimapFit = minimapFit(grid);
  const scale = (size - 2 * margin) / fit.span;

  const background = context.createImageData(size, size);
  for (let i = 0; i < size * size; i++) background.data.set([0, 0, 0, 140], i * 4);
  for (let cy = margin; cy < size - margin; cy++) {
    const py = size - 1 - cy;
    const gy = fit.minY + (py - margin) / scale;
    const row = Math.floor((gy - grid.oy) / grid.cellM);
    for (let px = margin; px < size - margin; px++) {
      const gx = fit.minX + (px - margin) / scale;
      const col = Math.floor((gx - grid.ox) / grid.cellM);
      const walkable = col >= 0 && row >= 0 && col < grid.width && row < grid.height && grid.cells[row * grid.width + col] === 1;
      if (walkable) background.data.set([110, 110, 110, 200], (cy * size + px) * 4);
    }
  }

  const px = (p: Vec2) => minimapPixel(fit, p);
  const dot = ([x, y]: Vec2, r: number, color: string) => {
    context.fillStyle = color;
    context.beginPath();
    context.arc(x + 0.5, y + 0.5, r, 0, Math.PI * 2);
    context.fill();
  };

  return {
    draw(route, user, headingG) {
      context.putImageData(background, 0, 0);
      for (const t of grid.targets) dot(px([t.x, t.y]), targetNames.has(t.name) ? 4 : 3, "rgb(224, 122, 46)");
      if (route && route.points.length > 1) {
        context.strokeStyle = "rgb(60, 120, 230)";
        context.lineWidth = 2;
        context.beginPath();
        route.points.forEach((p, i) => {
          const [x, y] = px(p);
          if (i === 0) context.moveTo(x + 0.5, y + 0.5);
          else context.lineTo(x + 0.5, y + 0.5);
        });
        context.stroke();
      }
      if (user) {
        const u = px(user);
        dot(u, 4, "rgb(230, 60, 60)");
        const length = Math.hypot(headingG?.[0] ?? 0, headingG?.[1] ?? 0);
        if (headingG && length > 1e-6) {
          // 18 piksel ke arah pandang (y kanvas ke bawah, y gedung ke atas).
          context.strokeStyle = "rgb(230, 60, 60)";
          context.lineWidth = 2;
          context.beginPath();
          context.moveTo(u[0] + 0.5, u[1] + 0.5);
          context.lineTo(u[0] + 0.5 + 18 * headingG[0] / length, u[1] + 0.5 - 18 * headingG[1] / length);
          context.stroke();
        }
      }
    },
  };
}
