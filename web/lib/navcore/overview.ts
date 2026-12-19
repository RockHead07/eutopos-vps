// Model katalog, pencarian, dan penyimpanan lokal beranda pengunjung (/nav/).
// Modul murni tanpa ketergantungan React editor atau PlayCanvas.
import { categories } from "../mapset/poiFilter.ts";
import type { NavModel, NavTarget } from "./navModel.ts";

export type Filter = { query: string; category: string | null; floorId: string | null };
export type Lists = { saved: string[]; recent: string[] };
export type Store = Pick<Storage, "getItem" | "setItem">;
export type Catalog = { all: NavTarget[]; featured: NavTarget[]; categories: string[] };
export type Action = { type: "open" | "toggle"; key: string } | { type: "clearRecent" };

export const LISTS_STORAGE_KEY = "eutopos.nav.lists.v1";
export const RECENT_LIMIT = 4;

export function isEphemeralTarget(target: Pick<NavTarget, "id">): boolean {
  return typeof target.id !== "string" || target.id.trim().length === 0;
}

export function catalog(model: NavModel): Catalog {
  const all = model.floors.flatMap(f => f.targets);
  const featured = all.filter(t => t.featured === true);
  const present = new Set<string>();
  for (const target of all) {
    if (typeof target.category === "string") present.add(target.category);
  }
  const available = categories.filter(c => present.has(c));
  return { all, featured, categories: available };
}

export function searchTargets(all: NavTarget[], filter: Filter): NavTarget[] {
  const query = filter.query.trim().toLowerCase();
  return all.filter(target => {
    if (filter.floorId !== null && target.floorId !== filter.floorId) return false;
    if (filter.category !== null && target.category !== filter.category) return false;
    if (!query) return true;
    const fields = [target.name, target.label, ...(target.aliases ?? [])];
    return fields.some(text => text.toLowerCase().includes(query));
  });
}

export function resolveTargets(keys: string[], all: NavTarget[]): NavTarget[] {
  const byKey = new Map<string, NavTarget>();
  for (const target of all) byKey.set(target.key, target);
  const resolved: NavTarget[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) continue;
    const found = byKey.get(key);
    if (found) {
      seen.add(key);
      resolved.push(found);
    }
  }
  return resolved;
}

export function updateLists(before: Lists, action: Action): Lists {
  if (action.type === "clearRecent") {
    return { saved: before.saved.slice(), recent: [] };
  }
  if (action.type === "open") {
    const next = [action.key, ...before.recent.filter(k => k !== action.key)].slice(0, RECENT_LIMIT);
    return { saved: before.saved.slice(), recent: next };
  }
  const exists = before.saved.includes(action.key);
  const saved = exists
    ? before.saved.filter(k => k !== action.key)
    : [action.key, ...before.saved];
  return { saved, recent: before.recent.slice() };
}

export function persistentLists(lists: Lists, ephemeralKeys: ReadonlySet<string>): Lists {
  return {
    saved: lists.saved.filter(key => !ephemeralKeys.has(key)),
    recent: lists.recent.filter(key => !ephemeralKeys.has(key)),
  };
}

function cleanKeyArray(raw: unknown, limit?: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (limit !== undefined && out.length >= limit) break;
  }
  return out;
}

export function readLists(get: () => Store): { lists: Lists; temporary: boolean } {
  let raw: string | null;
  try {
    raw = get().getItem(LISTS_STORAGE_KEY);
  } catch {
    return { lists: { saved: [], recent: [] }, temporary: true };
  }
  if (!raw) return { lists: { saved: [], recent: [] }, temporary: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { lists: { saved: [], recent: [] }, temporary: false };
    }
    const obj = parsed as { saved?: unknown; recent?: unknown };
    return {
      lists: {
        saved: cleanKeyArray(obj.saved),
        recent: cleanKeyArray(obj.recent, RECENT_LIMIT),
      },
      temporary: false,
    };
  } catch {
    return { lists: { saved: [], recent: [] }, temporary: false };
  }
}

export function writeLists(get: () => Store, lists: Lists): boolean {
  try {
    get().setItem(LISTS_STORAGE_KEY, JSON.stringify({ saved: lists.saved, recent: lists.recent }));
    return true;
  } catch {
    return false;
  }
}
