// Gaya rute yang bisa dikustom tanpa mengubah kode (spec 5.2a, rencana Task 3d): satu berkas route-style.json di
// web/public/route-style/<nama>/ beserta asetnya. Saat ini mode chevron; nilai di luar batas dijepit, bagian rusak
// diganti bawaan, dan satu peringatan dicatat per penggantian. Tidak pernah melempar.

export type ChevronStyle = {
  /** Gambar panah (PNG/WEBP/JPG) di folder gaya, ujung panah di sisi ATAS gambar; null = bentuk V native. */
  image: string | null;
  color: string;
  opacity: number;
  spacingM: number;
  lengthM: number;
  widthM: number;
  maxAheadM: number;
  fadeM: number;
  flowSpeedMps: number;
};
export type RouteStyle = { mode: "chevron"; chevron: ChevronStyle };

// Nilai bawaan sama dengan RouteView native (biru, jarak 0,9 m, 0,5 x 0,55 m, sampai 8 m, pudar 2 m, alir 0,6 m/s).
export const DEFAULT_ROUTE_STYLE: RouteStyle = {
  mode: "chevron",
  chevron: {
    image: null, color: "#2E70DE", opacity: 0.9, spacingM: 0.9, lengthM: 0.5, widthM: 0.55, maxAheadM: 8, fadeM: 2,
    flowSpeedMps: 0.6,
  },
};

const LIMITS: Record<Exclude<keyof ChevronStyle, "image" | "color" | "fadeM">, [number, number]> = {
  opacity: [0.2, 1], spacingM: [0.5, 3], lengthM: [0.2, 1.5], widthM: [0.2, 1.5], maxAheadM: [4, 30], flowSpeedMps: [0, 2],
};
const IMAGE = /^[a-z0-9][a-z0-9._-]*\.(png|webp|jpe?g)$/i;
const COLOR = /^#[0-9a-f]{6}$/i;
const NAME = /^[a-z0-9-]{1,40}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseRouteStyle(raw: unknown): { style: RouteStyle; warnings: string[] } {
  const warnings: string[] = [];
  const base = DEFAULT_ROUTE_STYLE.chevron;
  const style: RouteStyle = { mode: "chevron", chevron: { ...base } };
  if (!isObject(raw)) {
    warnings.push("gaya bukan objek JSON; memakai bawaan");
    return { style, warnings };
  }
  if (raw.mode !== undefined && raw.mode !== "chevron") warnings.push(`mode ${JSON.stringify(raw.mode)} belum didukung; memakai chevron`);
  if (raw.chevron === undefined) return { style, warnings };
  if (!isObject(raw.chevron)) {
    warnings.push("chevron bukan objek; memakai bawaan");
    return { style, warnings };
  }
  const c = raw.chevron;
  const number = (key: keyof typeof LIMITS) => {
    const value = c[key];
    if (value === undefined) return;
    const [lo, hi] = LIMITS[key];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      warnings.push(`chevron.${key} bukan angka; memakai ${base[key]}`);
      return;
    }
    const clamped = Math.min(hi, Math.max(lo, value));
    if (clamped !== value) warnings.push(`chevron.${key} ${value} dijepit ke ${clamped}`);
    style.chevron[key] = clamped;
  };
  (Object.keys(LIMITS) as (keyof typeof LIMITS)[]).forEach(number);
  if (c.fadeM !== undefined) {
    if (typeof c.fadeM !== "number" || !Number.isFinite(c.fadeM)) {
      warnings.push(`chevron.fadeM bukan angka; memakai ${base.fadeM}`);
    } else {
      const clamped = Math.min(style.chevron.maxAheadM, Math.max(0, c.fadeM));
      if (clamped !== c.fadeM) warnings.push(`chevron.fadeM ${c.fadeM} dijepit ke ${clamped}`);
      style.chevron.fadeM = clamped;
    }
  }
  if (c.image !== undefined && c.image !== null) {
    if (typeof c.image === "string" && IMAGE.test(c.image) && !c.image.includes("..")) style.chevron.image = c.image;
    else warnings.push(`chevron.image ${JSON.stringify(c.image)} tidak sah (nama berkas PNG/WEBP/JPG di folder gaya); memakai bentuk V`);
  }
  // Gambar kustom tampil dengan warna aslinya kecuali warna disebut (warna mengalikan gambar).
  if (style.chevron.image !== null && c.color === undefined) style.chevron.color = "#FFFFFF";
  if (c.color !== undefined) {
    if (typeof c.color === "string" && COLOR.test(c.color)) style.chevron.color = c.color;
    else warnings.push(`chevron.color ${JSON.stringify(c.color)} bukan #rrggbb; memakai ${base.color}`);
  }
  return { style, warnings };
}

/** Nama gaya: ?routeStyle= menang bila sah, lalu nama saat build (NEXT_PUBLIC_ROUTE_STYLE), lalu "default". */
export function resolveStyleName(buildName: string | undefined, query: string | null): string {
  if (query && NAME.test(query)) return query;
  if (buildName && NAME.test(buildName)) return buildName;
  return "default";
}

export function styleAssetUrl(name: string, file: string): string {
  return `/route-style/${name}/${file}`;
}
