// Aturan alur murni antara direktori pengunjung, lantai asal, dan izin membuat sesi AR.
import type { NavModel, NavTarget } from "./navModel.ts";
import type { ArSupport } from "./support.ts";

export type PanelMarker = { panel: "featured" | "detail"; seq: number };
export type ActivePanels = { featuredSeq: number | null; detailSeq: number | null };
export type PopResolution = {
  next: ActivePanels;
  closeDetail: boolean;
  closeFeatured: boolean;
  replaceStale: boolean;
};

export function initialOrigin(model: NavModel): string | null {
  return model.floors.length === 1 ? model.floors[0].floorId : null;
}

export function sessionAllowed(
  support: ArSupport,
  preview: boolean,
  target: NavTarget | null,
  origin: string | null,
): boolean {
  if (!target || origin === null) return false;
  if (preview) return true;
  return support === "supported";
}

export function stripHistoryPanel(state: unknown): Record<string, unknown> {
  if (!state || typeof state !== "object") return {};
  const next = { ...(state as Record<string, unknown>) };
  delete next.__eutoposNav;
  return next;
}

// Cocokkan marker popstate hanya terhadap panel aktif sesi halaman ini; marker lama dibersihkan.
export function resolvePanelPop(marker: PanelMarker | null, active: ActivePanels): PopResolution {
  if (marker !== null) {
    if (marker.panel === "detail" && active.detailSeq !== null && marker.seq === active.detailSeq) {
      return { next: active, closeDetail: false, closeFeatured: false, replaceStale: false };
    }
    if (marker.panel === "featured" && active.featuredSeq !== null && marker.seq === active.featuredSeq) {
      return {
        next: { featuredSeq: active.featuredSeq, detailSeq: null },
        closeDetail: active.detailSeq !== null,
        closeFeatured: false,
        replaceStale: false,
      };
    }
    return {
      next: { featuredSeq: null, detailSeq: null },
      closeDetail: active.detailSeq !== null,
      closeFeatured: active.featuredSeq !== null,
      replaceStale: true,
    };
  }
  return {
    next: { featuredSeq: null, detailSeq: null },
    closeDetail: active.detailSeq !== null,
    closeFeatured: active.featuredSeq !== null,
    replaceStale: false,
  };
}

// Terima hasil pemeriksaan WebXR hanya bila masih untuk detail yang sama dan token belum usang.
export function acceptSupportResult(activeToken: number, resultToken: number, hasTarget: boolean): boolean {
  return hasTarget && activeToken === resultToken;
}
