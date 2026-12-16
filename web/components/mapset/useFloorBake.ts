import { useEffect, useMemo, useRef, useState } from "react";
import { mapsetApi, navApi, type ContentMember } from "@/lib/api";
import type { SetObject } from "@/lib/mapset/content";
import { currentBake } from "@/lib/mapset/floorBake";
import type { FloorRequest, FloorResponse } from "@/lib/mapset/floorWorker";
import type { NavParams } from "@/lib/navbake/types";

type Input = {
  floorId: string; members: ContentMember[]; objects: SetObject[]; params?: NavParams;
  floorIds?: string[];
};

function requests({ floorId, members, objects, params, floorIds = [] }: Input) {
  if (!params || !floorId) return [];
  return [floorId, ...floorIds.filter(id => id !== floorId)].map(id => {
    const maps = members.filter(m => m.floor_id === id && m.usable);
    const items = objects.filter(o => o.floor_id === id);
    return { floorId: id, maps, objects: items, params, key: JSON.stringify([id, maps, items, params]) };
  });
}

type Job = ReturnType<typeof requests>[number];

async function prepare(job: Job): Promise<FloorRequest> {
  const { key, floorId, objects, params, maps } = job;
  const members = await Promise.all(maps.map(async m => {
    const pose = m.pose!, sha = m.mesh_sha256!;
    const z = m.floor_z === null ? (await navApi.settings(m.area_id)).camera_z_median : null;
    return {
      entryId: m.entry_id, sha, pose, floorZ: m.floor_z, cameraZ: z === null ? null : z + pose.tz,
      url: mapsetApi.meshUrl(m.entry_id, m.version_id!, sha),
    };
  }));
  return { key, floorId, objects, params, members };
}

function state(job?: Job, response?: FloorResponse) {
  const key = job?.key ?? "";
  const result = currentBake(key, response);
  const error = response?.key !== key ? undefined : response.error ??
    (job?.maps.length && !result ? "floor not found" : undefined);
  const status = !job ? "idle" : error ? "error" : response?.key === key ? "ready" : "baking";
  return { key, result, status, error };
}

export function useFloorBake(input: Input) {
  const { floorId, members, objects, params, floorIds } = input;
  const jobs = useMemo(() => requests({ floorId, members, objects, params, floorIds }),
    [floorId, members, objects, params, floorIds]);
  const [done, setDone] = useState<Record<string, FloorResponse>>({});
  const worker = useRef<Worker | null>(null);
  const [busy, setBusy] = useState(false);
  const next = jobs.find(j => done[j.floorId]?.key !== j.key);
  const pending = useRef(next);
  pending.current = next;

  useEffect(() => {
    const w = new Worker(new URL("../../lib/mapset/floorWorker.ts", import.meta.url), { type: "module" });
    worker.current = w;
    return () => { worker.current = null; w.terminate(); };
  }, []);

  // Kirim satu per satu. Kunci mencakup pose, versi, sha dan objek, tanpa POI.
  useEffect(() => {
    if (busy || !next) return;
    const w = worker.current!;
    const timer = setTimeout(() => {
      const job = pending.current!;
      setBusy(true);
      function finish(reply: FloorResponse) {
        if (worker.current !== w) return;
        setDone(prev => ({ ...prev, [reply.floorId]: reply }));
        setBusy(false);
      }
      function fail(error: string) {
        finish({ key: job.key, floorId: job.floorId, result: null, error });
      }
      w.onmessage = e => finish(e.data);
      w.onerror = e => fail(e.message);
      prepare(job).then(request => {
        if (worker.current === w) w.postMessage(request);
      }).catch(e => fail(e.message));
    }, 300);
    return () => clearTimeout(timer);
  }, [busy, next?.key]);

  return useMemo(() => ({
    ...state(jobs[0], done[floorId]),
    all: Object.fromEntries(jobs.map(j => [j.floorId, state(j, done[j.floorId])])),
  }), [jobs, done, floorId]);
}
