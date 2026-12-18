import { useCallback, useEffect, useRef, useState } from "react";
import { mapsetContentApi as api, type ContentData } from "@/lib/api";
import { applyOps, inverseOps, type Op } from "@/lib/mapset/content";
import { createQueue, keepHistoryOnReload, type ContentQueue } from "@/lib/mapset/contentQueue";

type Change = { label: string; forward: Op[]; backward: Op[] };

export function useMapSetContent(mapSetId: number) {
  const [data, setData] = useState<ContentData | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saving");
  const [error, setError] = useState<Error | null>(null);
  const current = useRef<ContentData | null>(null);
  const queue = useRef<ContentQueue | null>(null);
  const generation = useRef(0);
  const past = useRef<Change[]>([]);
  const future = useRef<Change[]>([]);

  function update(next: ContentData | null) {
    current.current = next;
    setData(next);
  }

  const reload = useCallback(async (cause?: Error) => {
    const token = ++generation.current;
    const prevRevision = current.current?.revision ?? null;
    queue.current = null;
    if (cause) {
      past.current = [];
      future.current = [];
    }
    setError(cause ?? null);
    setSaveState(cause ? "error" : "saving");
    try {
      const fresh = await api.get(mapSetId);
      if (token !== generation.current) return;
      if (!keepHistoryOnReload(prevRevision, fresh.revision, cause)) {
        past.current = [];
        future.current = [];
      }
      queue.current = createQueue(async (revision, ops) => {
        const response = await api.ops(mapSetId, revision, ops);
        if (token === generation.current && current.current) {
          update({ ...current.current, revision: response.revision });
        }
        return response;
      }, fresh.revision);
      update(fresh);
      setSaveState("saved");
    } catch (e) {
      if (token !== generation.current) return;
      past.current = [];
      future.current = [];
      setError(e as Error);
      setSaveState("error");
    }
  }, [mapSetId]);

  useEffect(() => {
    past.current = [];
    future.current = [];
    update(null);
    void reload();
    return () => { generation.current++; queue.current = null; };
  }, [reload]);

  function save(ops: Op[]) {
    const q = queue.current;
    if (!current.current || !q) return;
    update({ ...current.current, ...applyOps(current.current, ops) });
    setSaveState("saving");
    q.push(ops).then(() => {
      if (q === queue.current && !q.pending()) setSaveState("saved");
    }, e => {
      if (q === queue.current) void reload(e);
    });
  }

  function edit(ops: Op[], label: string) {
    if (!current.current || !queue.current || !ops.length) return;
    setError(null);
    past.current.push({ label, forward: ops, backward: inverseOps(current.current, ops) });
    future.current = [];
    save(ops);
  }

  function undo() {
    if (!queue.current) return;
    const change = past.current.pop();
    if (!change) return;
    future.current.push(change);
    save(change.backward);
  }

  function redo() {
    if (!queue.current) return;
    const change = future.current.pop();
    if (!change) return;
    past.current.push(change);
    save(change.forward);
  }

  function setStairGuidance(mode: "text" | "arrows") {
    if (!current.current) return;
    update({ ...current.current, stair_guidance: mode });
  }

  return {
    data, content: data, edit, undo, redo, saveState, reload, setStairGuidance, error, dismiss: () => setError(null),
    canUndo: !!past.current.length && !!queue.current, canRedo: !!future.current.length && !!queue.current,
  };
}
