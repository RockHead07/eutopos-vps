"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, navApi, type NavSettings } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { BakeInput, BakeOutput } from "@/lib/navbake/bake";
import {
  addObjectCmd, CommandStack, deleteObjectCmd, editObjectCmd,
  type NavObjectInput, type NavStore,
} from "@/lib/navbake/commands";
import {
  nextPresetNumber, objectKey, presetObject, validObject, type PresetKind,
} from "@/lib/navbake/editorLogic";
import { glbTriangles } from "@/lib/navbake/glb";
import type { NavObjectData, Vec3 } from "@/lib/navbake/types";
import type { WorkerResponse } from "@/lib/navbake/worker";
import { Hierarchy } from "./Hierarchy";
import { Inspector } from "./Inspector";
import { StatusBar } from "./StatusBar";
import { Toolbar } from "./Toolbar";
import { Viewport, type CameraAction, type MeshBounds, type TransformMode, type View } from "./Viewport";

type MeshData = ReturnType<typeof glbTriangles> & { mesh: ArrayBuffer; bounds: MeshBounds; sha: string | null };
type BakeRequest = { seq: number; input: BakeInput };

function boundsOf(positions: Float32Array): MeshBounds {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], positions[i + axis]);
      max[axis] = Math.max(max[axis], positions[i + axis]);
    }
  }
  return { min, max };
}

export function Editor3D({ areaId, canEdit }: { areaId: string; canEdit: boolean }) {
  const t = useT();
  const workerError = t("editor3d.workerError");
  const [settings, setSettings] = useState<NavSettings>();
  const [data, setData] = useState<MeshData>();
  const [draft, setDraft] = useState<NavStore>({ revision: 0, objects: new Map() });
  const [result, setResult] = useState<BakeOutput>();
  const [updating, setUpdating] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [bakeError, setBakeError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hidden, setHidden] = useState(new Set<string>());
  const [preset, setPreset] = useState<PresetKind | null>(null);
  const [mode, setMode] = useState<TransformMode>("move");
  const [view, setView] = useState<View>("iso");
  const [cameraAction, setCameraAction] = useState<{ type: CameraAction }>({ type: "iso" });
  const store = useRef<NavStore>({ revision: 0, objects: new Map() });
  const stack = useRef(new CommandStack());
  const meshCache = useRef<MeshData>(null);
  const abort = useRef<AbortController>(null);
  const sending = useRef(false);
  const bake = useRef({
    seq: 0, active: null as number | null, pending: null as BakeRequest | null,
    worker: null as Worker | null, failed: false,
  });
  const stage = bake.current;

  function invalidateBake() {
    stage.seq++;
    stage.pending = null;
    setUpdating(true);
  }

  function publishDraft() {
    invalidateBake();
    const { revision, objects } = store.current;
    setDraft({ revision, objects: new Map(objects) });
  }

  function pumpBake() {
    if (!stage.worker || stage.active !== null || !stage.pending || stage.failed) return;
    const { seq, input } = stage.pending;
    stage.pending = null;
    stage.active = seq;
    stage.worker.postMessage(input);
  }

  async function reload() {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError(undefined);
    setPreset(null);
    try {
      const [nextSettings, { objects, revision }] = await Promise.all([
        navApi.settings(areaId), navApi.objects(areaId),
      ]);
      if (signal.aborted) return;
      let nextMesh: MeshData | undefined;
      if (nextSettings.mesh.available) {
        if (meshCache.current && meshCache.current.sha === nextSettings.mesh.sha256) {
          nextMesh = meshCache.current;
        } else {
          const response = await fetch(navApi.meshUrl(areaId), { signal });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const mesh = await response.arrayBuffer();
          if (signal.aborted) return;
          const geometry = glbTriangles(mesh);
          nextMesh = { ...geometry, mesh, bounds: boundsOf(geometry.positionsG), sha: nextSettings.mesh.sha256 };
          setResult(undefined);
        }
      }
      meshCache.current = nextMesh ?? null;
      store.current = { revision, objects: new Map(objects.map((o) => [objectKey(o.id), o])) };
      stack.current = new CommandStack();
      setSelected(null);
      setHidden(new Set());
      setData(nextMesh);
      setSettings(nextSettings);
      setStale(false);
      publishDraft();
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const worker = new Worker(new URL("../../lib/navbake/worker.ts", import.meta.url), { type: "module" });
    stage.worker = worker;
    stage.failed = false;
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      const seq = stage.active;
      stage.active = null;
      if (seq === stage.seq) {
        setUpdating(false);
        if (data.ok) setResult(data.out);
        else setBakeError(data.error);
      }
      pumpBake();
    };
    worker.onerror = (event) => {
      stage.failed = true;
      stage.active = null;
      setBakeError(event.message || workerError);
      setUpdating(false);
    };
    void reload();
    return () => {
      abort.current?.abort();
      worker.terminate();
      stage.worker = null;
      stage.active = null;
      stage.pending = null;
    };
    // Halaman memberi key per area, sehingga satu Worker hidup selama editor dibuka.
  }, [areaId]);

  useEffect(() => {
    if (!settings || !data || stage.failed) return;
    setBakeError(undefined);
    const seq = stage.seq;
    const timeout = window.setTimeout(() => {
      stage.pending = {
        seq,
        input: {
          positionsG: data.positionsG, indices: data.indices,
          objects: [...draft.objects.values()], grid: settings.grid, params: settings.params,
          floorZ: settings.floor_z_override,
          cameraZ: settings.camera_z_median === null ? [] : [settings.camera_z_median],
        },
      };
      // Satu permintaan aktif membuat balasan Worker tanpa ID tetap bisa diurutkan.
      pumpBake();
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [draft, settings, data]);

  const locked = busy || stale || loading;
  const active = selected ? draft.objects.get(selected) : undefined;

  async function run(action: () => Promise<boolean | void>, nextSelection?: string) {
    if (!canEdit || locked || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (await action() === false) return;
      publishDraft();
      setSelected((key) => {
        const next = nextSelection ?? key;
        return next && store.current.objects.has(next) ? next : null;
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setStale(true);
        setPreset(null);
      } else setError(err instanceof Error ? err.message : String(err));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function add(input: NavObjectInput) {
    if (!validObject(input)) {
      setError(t("editor3d.invalidObject"));
      return;
    }
    const key = crypto.randomUUID();
    void run(() => stack.current.do(addObjectCmd(navApi, areaId, store.current, key, input)), key);
  }

  function edit(key: string, patch: Partial<NavObjectInput>, original?: NavObjectData) {
    const object = store.current.objects.get(key);
    if (!object || (original && original !== object)) return;
    const before: Partial<NavObjectInput> = {};
    const changes: Partial<NavObjectInput> = {};
    function copyChange<K extends keyof NavObjectInput>(field: K) {
      const value = patch[field];
      if (value === undefined || JSON.stringify(value) === JSON.stringify(object![field])) return;
      before[field] = object![field];
      changes[field] = value;
    }
    for (const field of Object.keys(patch) as (keyof NavObjectInput)[]) copyChange(field);
    if (Object.keys(changes).length === 0) return;
    if (!validObject({ ...object, ...changes })) {
      setError(t("editor3d.invalidObject"));
      return;
    }
    void run(() => stack.current.do(editObjectCmd(navApi, areaId, store.current, key, before, changes)));
  }

  function remove() {
    if (selected && active) void run(() => stack.current.do(deleteObjectCmd(navApi, areaId, store.current, selected)));
  }

  function duplicate() {
    if (!active) return;
    const [x, y, z] = active.center;
    add({ ...active, center: [x + 0.5, y, z] });
  }

  function place(point: Vec3) {
    if (!preset || !result || locked || !canEdit) return;
    const n = nextPresetNumber([...store.current.objects.values()], preset);
    add(presetObject(preset, point, result.floorZ, n));
    setPreset(null);
  }

  function camera(action: CameraAction) {
    if (action !== "focus") setView(action);
    setCameraAction({ type: action });
  }

  useEffect(() => {
    if (!data) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || (event.target instanceof HTMLElement &&
          event.target.closest("input, textarea, select, [contenteditable]"))) return;
      const key = event.key.toLowerCase();
      if (key === "f" && !event.ctrlKey && !event.metaKey && !event.altKey && active) {
        camera("focus");
        return;
      }
      if (!canEdit || locked || event.altKey) return;
      if (event.ctrlKey || event.metaKey) {
        if (key === "z" && stack.current.canUndo) void run(() => stack.current.undo());
        else if (key === "y" && stack.current.canRedo) void run(() => stack.current.redo());
        else if (key === "d" && active) duplicate();
        else return;
        event.preventDefault();
      } else {
        if (key === "w") setMode("move");
        if (key === "e") setMode("rotate");
        if (key === "r") setMode("scale");
        if (key === "delete") remove();
        if (key === "escape") setPreset(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!data && settings && !settings.mesh.available) return <p>{t("editor3d.meshMissing")}</p>;
  if (!data) return <StatusBar error={error} />;

  return (
    <section className="space-y-3">
      <Toolbar canEdit={canEdit} disabled={locked} canPlace={!!result} hasSelection={!!active}
        undo={stack.current.canUndo} redo={stack.current.canRedo} mode={mode} view={view} preset={preset}
        onMode={setMode} onPreset={setPreset} onCamera={camera} onUndo={() => void run(() => stack.current.undo())}
        onRedo={() => void run(() => stack.current.redo())} onDuplicate={duplicate} onDelete={remove} />
      {preset && <p role="status" className="text-sm">{t("editor3d.place", { name: t(`editor3d.preset.${preset}`) })}</p>}
      {stale && <div role="alert" className="flex items-center gap-2 text-sm">
        {t("editor3d.stale")}
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void reload()}>{t("editor3d.reload")}</Button>
      </div>}
      {error && <p role="alert" className="error">{t("editor3d.error", { message: error })}</p>}
      <div className="grid gap-3 xl:grid-cols-[11rem_minmax(0,1fr)_14rem]">
        <Hierarchy objects={draft.objects} selected={selected} hidden={hidden} onSelect={setSelected}
          onToggle={(key) => setHidden((previous) => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })} />
        <Viewport mesh={data.mesh} bounds={data.bounds} result={result} objects={draft.objects}
          hidden={hidden} selected={selected} mode={mode} cameraAction={cameraAction} canEdit={canEdit && !locked}
          placing={preset !== null} onPick={setSelected} onPlace={place}
          onTransform={(key, before, patch) => edit(key, patch, before)} />
        <Inspector key={`${selected}:${draft.revision}`} object={active} canEdit={canEdit && !locked}
          onEdit={(patch) => { if (selected) edit(selected, patch); }} onDelete={remove} />
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <StatusBar result={updating ? undefined : result} error={bakeError} />
        <span className="text-xs text-muted-foreground">{t("editor3d.revision", { revision: draft.revision })}</span>
      </div>
    </section>
  );
}
