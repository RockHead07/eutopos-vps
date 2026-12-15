// Pemeriksaan dukungan WebXR AR tanpa memuat PlayCanvas dan deteksi rute pengunjung.

export type ArSupport = "checking" | "supported" | "unsupported";

export async function checkWebXrArSupport(
  xr: { isSessionSupported(mode: "immersive-ar"): Promise<boolean> } | null | undefined,
): Promise<"supported" | "unsupported"> {
  if (!xr) return "unsupported";
  try {
    const supported = await xr.isSessionSupported("immersive-ar");
    return supported === true ? "supported" : "unsupported";
  } catch {
    return "unsupported";
  }
}

export function isVisitorPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return path === "/nav" || path.startsWith("/nav/");
}
