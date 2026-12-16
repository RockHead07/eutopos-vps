import { useEffect, useRef, useState } from "react";
import { mapsetApi, type MapSetAssets, type MapSetGrid } from "@/lib/api";
import { meshPivot, type Vec3 } from "@/lib/mapset/pose";
import { readWithProgress } from "@/lib/meshDownload";
import { glbTriangles } from "@/lib/navbake/glb";
import { decodeBits } from "@/lib/walkable";

export type AreaAssets = {
  metadata: MapSetAssets | null;
  mesh: ArrayBuffer | null;
  floorZ: number | null;
  pivotG: Vec3;
  walkable: { grid: MapSetGrid; bits: Uint8Array } | null;
  download?: { loaded: number; total: number | null };
  meshError?: boolean;
};
const ORIGIN: Vec3 = [0, 0, 0];
export function useMemberAssets(entries: { id: number; versionId: number | null }[]) {
  const [epoch, setEpoch] = useState(0);
  const loadedKey = useRef("");
  const [assets, setAssets] = useState<Record<number, AreaAssets>>({});
  const meshCache = useRef(new Map<string, { mesh: ArrayBuffer; pivotG: Vec3 | null }>());
  const areaKey = JSON.stringify(entries.map(e => [e.id, e.versionId]));

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const areas = JSON.parse(areaKey) as [number, number | null][];
    const cache = meshCache.current;
    let timer: ReturnType<typeof setTimeout>;
    if (loadedKey.current !== areaKey) {
      loadedKey.current = areaKey;
      setAssets({});
    }

    async function load(entryId: number, versionId: number | null) {
      // Satu permintaan bisa menghasilkan banyak pembaruan selama unduhan mesh.
      const update = (data: AreaAssets) => {
        if (signal.aborted) return;
        setAssets(old => {
          const previous = old[entryId];
          if (previous && !data.metadata) return { ...old, [entryId]: { ...previous, meshError: true } };
          return { ...old, [entryId]: data };
        });
      };
      const empty: AreaAssets = {
        metadata: null, mesh: null, floorZ: null, pivotG: ORIGIN, walkable: null,
      };
      let base = empty;
      try {
        const meta = await mapsetApi.assets(entryId, signal);
        // Tunggu detail yang sesuai jika publish terjadi di antara dua permintaan.
        if (signal.aborted || meta.map_version_id !== versionId) return;
        base = {
          metadata: meta, mesh: null, floorZ: meta.floor_z, pivotG: ORIGIN,
          walkable: meta.walkable ? { grid: meta.walkable, bits: decodeBits(meta.walkable.bits) } : null,
        };
        const sha = meta.mesh.sha256;
        if (versionId === null || !sha) {
          update(base);
          return;
        }
        let ready = cache.get(sha);
        if (!ready) {
          update(base);
          const response = await fetch(mapsetApi.meshUrl(entryId, versionId, sha), { signal });
          if (!response.ok) throw new Error(String(response.status));
          const mesh = await readWithProgress(response, (loaded, total) =>
            update({ ...base, download: { loaded, total } }), signal);
          let pivotG: Vec3 | null = null;
          try {
            pivotG = meshPivot(glbTriangles(mesh).positionsG);
          } catch { /* PlayCanvas tetap dapat mencoba GLB yang tidak cocok untuk bake. */ }
          ready = { mesh, pivotG };
          cache.set(sha, ready);
        }
        update({ ...base, mesh: ready.mesh, pivotG: ready.pivotG ?? ORIGIN, floorZ: base.floorZ ?? ready.pivotG?.[2] ?? null });
      } catch {
        update({ ...base, meshError: true });
      }
    }

    async function refresh() {
      await Promise.all(areas.map(([entryId, versionId]) => load(entryId, versionId)));
      if (!signal.aborted) timer = setTimeout(() => void refresh(), 30000);
    }

    if (areas.length) void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [areaKey, epoch]);

  return { assets, reload: () => setEpoch(n => n + 1) };
}
