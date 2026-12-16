import { glbTriangles } from "../navbake/glb";
import { bakeFloor, type FloorBake } from "./floorBake";
import type { Pose4 } from "./pose";
import type { NavParams } from "../navbake/types";
import type { SetObject } from "./content";

export type FloorRequest = {
  key: string; floorId: string; params: NavParams; objects: SetObject[];
  members: {
    entryId: number; sha: string; url: string; pose: Pose4; floorZ: number | null; cameraZ: number | null;
  }[];
};
export type FloorResponse = {
  key: string; floorId: string; result: FloorBake | null; error?: string;
};

const cache = new Map<string, ReturnType<typeof glbTriangles>>();
const scope = globalThis as unknown as {
  onmessage: (e: MessageEvent<FloorRequest>) => void;
  postMessage(reply: FloorResponse): void;
};

// Satu worker per editor. URL hanya diambil saat sha pertama kali dipakai.
scope.onmessage = async ({ data }) => {
  const { key, floorId, members, objects, params } = data;
  try {
    const inputs = [];
    for (const m of members) {
      let mesh = cache.get(m.sha);
      if (!mesh) {
        const res = await fetch(m.url);
        if (!res.ok) throw Error(`mesh HTTP ${res.status}`);
        mesh = glbTriangles(await res.arrayBuffer());
        cache.set(m.sha, mesh);
      }
      inputs.push({ ...m, ...mesh });
    }
    const result = await bakeFloor(inputs, objects, params);
    scope.postMessage({ key, floorId, result });
  } catch (e) {
    scope.postMessage({ key, floorId, result: null, error: (e as Error).message });
  }
};
