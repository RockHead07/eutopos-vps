import type { Poi } from "./content";

export const categories = [
  "classroom", "lab", "office", "meeting", "toilet", "prayer",
  "canteen", "lift", "stairs", "entrance", "service", "other",
] as const;

export function filterPois(pois: Poi[], options: {
  query: string; categories: string[]; floorId: string | null;
}): Poi[] {
  const q = options.query.trim().toLowerCase();
  return pois.filter(p => (options.floorId === null || p.floor_id === options.floorId)
    && (!options.categories.length || options.categories.includes(p.category))
    && [p.name, ...p.aliases].some(s => s.toLowerCase().includes(q)));
}
