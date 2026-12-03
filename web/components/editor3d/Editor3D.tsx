"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ApiError, areaApi, navApi, photoUrl, type NavCheck, type NavSettings, type Room, type RouteResult, type WalkableData, type XY,
} from "@/lib/api";
import { useFormatDate, useT } from "@/lib/i18n";
import type { BakeInput, BakeOutput } from "@/lib/navbake/bake";
import {
  addObjectCmd, addRoomCmd, CommandStack, deleteObjectCmd, deleteRoomCmd, editObjectCmd, moveRoomCmd, renameRoomCmd,
  type NavObjectInput, type NavStore, type RoomRef, type RoomSink,
} from "@/lib/navbake/commands";
import {
  nextPresetNumber, objectKey, presetObject, problemList, roomKey, roomNameTaken, routeTargetId, validObject,
  validRoomName,
  type PresetKind, type Problem,
} from "@/lib/navbake/editorLogic";
import { glbTriangles } from "@/lib/navbake/glb";
import { latestGate } from "@/lib/latestGate";
import { readWithProgress } from "@/lib/meshDownload";
import { arrived, pointAlong, WALK_MPS } from "@/lib/routeWalk";
import type { NavObjectData, Vec3 } from "@/lib/navbake/types";
import type { WorkerResponse } from "@/lib/navbake/worker";
import { Hierarchy } from "./Hierarchy";
import { Inspector } from "./Inspector";
import { ProblemsPanel } from "./ProblemsPanel";
import { PhotoPanel } from "./PhotoPanel";
import { PublishDialog } from "./PublishDialog";
import { RoutePanel } from "./RoutePanel";
import { StatusBar, type MeshDownloadProgress } from "./StatusBar";
import { Toolbar } from "./Toolbar";
import { Viewport, type CameraAction, type CameraRequest, type MeshBounds, type TransformMode, type View } from "./Viewport";

type MeshData = ReturnType<typeof glbTriangles> & { mesh: ArrayBuffer; bounds: MeshBounds; sha: string | null };
type BakeRequest = { seq: number; input: BakeInput };

/** Arti klik di viewport: menaruh objek, menaruh POI, titik mulai rute, atau foto scan. */
export type ClickTool = { kind: "object"; preset: PresetKind } | { kind: "room" } | { kind: "route" } |
  { kind: "photo" } | null;

const cm = (v: number) => Math.round(v * 100) / 100;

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
  const formatDate = useFormatDate();
  const workerError = t("editor3d.workerError");
  const [settings, setSettings] = useState<NavSettings>();
  const [data, setData] = useState<MeshData>();
  const [draft, setDraft] = useState<NavStore>({ revision: 0, objects: new Map() });
  const [result, setResult] = useState<BakeOutput>();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [checked, setChecked] = useState<{ result: BakeOutput; rooms: Room[]; value: NavCheck }>();
  const [checkError, setCheckError] = useState<string>();
  const [bakeState, setBakeState] = useState<WalkableData["bake_state"]>(null);
  const [walkableRefresh, setWalkableRefresh] = useState(0);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishedAt, setPublishedAt] = useState<string | null>(null);
  const [updating, setUpdating] = useState(true);
  const [loading, setLoading] = useState(true);
  const [download, setDownload] = useState<MeshDownloadProgress | null>(null);
  const [error, setError] = useState<string>();
  const [bakeError, setBakeError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hidden, setHidden] = useState(new Set<string>());
  const [tool, setTool] = useState<ClickTool>(null);
  const [pendingRoom, setPendingRoom] = useState<XY | null>(null);
  const [routeStart, setRouteStart] = useState<XY | null>(null);
  const [routeRoomId, setRouteRoomId] = useState<number | null>(null);
  const [routeResult, setRouteResult] = useState<RouteResult | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeMessage, setRouteMessage] = useState<string | null>(null);
  const [marker, setMarker] = useState<XY | null>(null);
  const walk = useRef(0);
  const [photo, setPhoto] = useState<{ url: string; heading: string | null } | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  // Balasan foto atau rute dari permintaan yang sudah digantikan datang belakangan dan diabaikan.
  const photoGate = useRef(latestGate());
  const routeGate = useRef(latestGate());
  const photoObjectUrl = useRef<string | null>(null);
  const [mode, setMode] = useState<TransformMode>("move");
  const [view, setView] = useState<View>("iso");
  const [cameraAction, setCameraAction] = useState<CameraRequest>({ type: "iso" });
  const flying = useRef(false);
  const store = useRef<NavStore>({ revision: 0, objects: new Map() });
  const stack = useRef(new CommandStack());
  // Ref POI dibagi semua perintahnya agar id baru hasil undo hapus ikut dipakai perintah lama.
  const roomRefs = useRef(new Map<number, RoomRef>());
  // Daftar POI terkini untuk run(): state `rooms` di closure render belum memuat hasil perintah.
  const roomsRef = useRef<Room[]>([]);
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
    setDownload(null);
    setError(undefined);
    chooseTool(null);
    resetRoute();
    try {
      const [nextSettings, { objects, revision }, graph] = await Promise.all([
        navApi.settings(areaId), navApi.objects(areaId), areaApi.graph(areaId),
      ]);
      if (signal.aborted) return;
      let nextMesh: MeshData | undefined;
      if (nextSettings.mesh.available) {
        if (meshCache.current && meshCache.current.sha === nextSettings.mesh.sha256) {
          nextMesh = meshCache.current;
        } else {
          setDownload({ loaded: 0, total: null });
          let lastProgressAt = 0;
          const response = await fetch(navApi.meshUrl(areaId, nextSettings.mesh.sha256), { signal });
          if (!response.ok) throw new Error(t("editor3d.httpError", { status: response.status }));
          const mesh = await readWithProgress(
            response,
            (loaded, total) => {
              const now = performance.now();
              if (now - lastProgressAt >= 100 || (total !== null && loaded >= total)) {
                lastProgressAt = now;
                setDownload({ loaded, total });
              }
            },
            signal,
          );
          if (signal.aborted) return;
          setDownload(null);
          const geometry = glbTriangles(mesh);
          nextMesh = { ...geometry, mesh, bounds: boundsOf(geometry.positionsG), sha: nextSettings.mesh.sha256 };
          setResult(undefined);
        }
      }
      meshCache.current = nextMesh ?? null;
      store.current = { revision, objects: new Map(objects.map((o) => [objectKey(o.id), o])) };
      stack.current = new CommandStack();
      roomRefs.current = new Map();
      setSelected(null);
      setHidden(new Set());
      setRoomList(graph.rooms);
      setPublishedAt(graph.published_at);
      setData(nextMesh);
      setSettings(nextSettings);
      setStale(false);
      publishDraft();
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!signal.aborted) {
        setDownload(null);
        setLoading(false);
      }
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
      cancelAnimationFrame(walk.current);
      clearPhoto();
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

  useEffect(() => {
    if (!result || updating) return;
    let disposed = false;
    setCheckError(undefined);
    void navApi.check(areaId, result.grid).then((value) => {
      if (!disposed) setChecked({ result, rooms, value });
    }, (err) => {
      if (!disposed) setCheckError(err instanceof Error ? err.message : String(err));
    });
    return () => { disposed = true; };
  }, [areaId, result, rooms, updating]);

  useEffect(() => {
    if (settings?.source !== "mesh") return;
    let disposed = false;
    void areaApi.walkable(areaId).then((data) => {
      if (!disposed) setBakeState(data.bake_state);
    }, (err) => {
      if (!disposed) setError(err instanceof Error ? err.message : String(err));
    });
    return () => { disposed = true; };
  }, [areaId, settings?.source, draft.revision, walkableRefresh]);

  const locked = busy || stale || loading || publishOpen;
  const active = selected ? draft.objects.get(selected) : undefined;
  const activeRoom = selected ? rooms.find((room) => roomKey(room.id) === selected) : undefined;
  const problems = checked ? problemList(checked.value) : [];
  const readyToPublish = !!(settings?.mesh.sha256 && result && !updating && !bakeError &&
    checked && checked.result === result && checked.rooms === rooms);

  function setRoomList(next: Room[]) {
    roomsRef.current = next;
    setRooms(next);
  }

  const roomSink: RoomSink = {
    upsert(room, ref) {
      roomRefs.current.set(room.id, ref);
      const list = roomsRef.current;
      setRoomList(list.some((r) => r.id === room.id)
        ? list.map((r) => r.id === room.id ? room : r) : [...list, room]);
    },
    remove(roomId) {
      setRoomList(roomsRef.current.filter((r) => r.id !== roomId));
    },
  };

  function roomRef(id: number): RoomRef {
    let ref = roomRefs.current.get(id);
    if (!ref) roomRefs.current.set(id, ref = { id });
    return ref;
  }

  async function run(action: () => Promise<boolean | void>, nextSelection?: string | (() => string)) {
    if (!canEdit || locked || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    const previousRevision = store.current.revision;
    try {
      if (await action() === false) return;
      if (store.current.revision !== previousRevision) publishDraft();
      setSelected((key) => {
        const next = (typeof nextSelection === "function" ? nextSelection() : nextSelection) ?? key;
        return next && (store.current.objects.has(next) ||
          roomsRef.current.some((room) => roomKey(room.id) === next)) ? next : null;
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setStale(true);
        chooseTool(null);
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
    else if (activeRoom) {
      const room = activeRoom;
      void run(() => stack.current.do(deleteRoomCmd(areaApi, areaId, roomRef(room.id), room, roomSink)));
    }
  }

  function roomNameError(name: string, exceptId?: number): string | null {
    if (!validRoomName(name)) return t("editor3d.roomNameInvalid");
    // Nama ganda dicek di sini: 409 dari server akan dibaca run() sebagai konflik revisi.
    if (roomNameTaken(roomsRef.current, name, exceptId)) return t("editor3d.roomNameTaken", { name: name.trim() });
    return null;
  }

  function createRoom(name: string): string | null {
    const error = roomNameError(name);
    if (error || !pendingRoom) return error;
    const ref: RoomRef = { id: -1 };
    const [x, y] = pendingRoom;
    setPendingRoom(null);
    void run(() => stack.current.do(addRoomCmd(areaApi, areaId, ref, { name: name.trim(), x, y }, roomSink)),
      () => roomKey(ref.id));
    return null;
  }

  function renameRoom(room: Room, name: string): string | null {
    if (name.trim() === room.name) return null;
    const error = roomNameError(name, room.id);
    if (error) return error;
    void run(() => stack.current.do(renameRoomCmd(areaApi, areaId, roomRef(room.id), room.name, name.trim(), roomSink)));
    return null;
  }

  function duplicate() {
    if (!active) return;
    const [x, y, z] = active.center;
    add({ ...active, center: [x + 0.5, y, z] });
  }

  function moveRoom(room: Room, point: XY) {
    if (point[0] === room.x && point[1] === room.y) return;
    void run(() => stack.current.do(moveRoomCmd(
      areaApi, areaId, roomRef(room.id), [room.x, room.y], point, roomSink,
    )));
  }

  function useMesh() {
    void run(async () => {
      const next = await navApi.editSettings(areaId, { revision: store.current.revision, source: "mesh" });
      store.current.revision = next.revision;
      setSettings(next);
    });
  }

  async function publish() {
    if (!canEdit || !readyToPublish || !result || !settings?.mesh.sha256) return;
    await navApi.saveBake(areaId, {
      grid: result.grid, revision: draft.revision, mesh_sha256: settings.mesh.sha256, settings: settings.params,
      recast_version: result.recastVersion, floor_z: result.floorZ,
    });
    setWalkableRefresh((n) => n + 1);
    const { published_at } = await areaApi.publish(areaId);
    setPublishedAt(published_at);
  }

  function place(point: Vec3) {
    if (!tool) return;
    if (tool.kind === "object") {
      if (!result || locked || !canEdit) return;
      const n = nextPresetNumber([...store.current.objects.values()], tool.preset);
      add(presetObject(tool.preset, point, result.floorZ, n));
      setTool(null);
    } else if (tool.kind === "room") {
      if (locked || !canEdit) return;
      setSelected(null);
      setPendingRoom([cm(point[0]), cm(point[1])]);
      setTool(null);
    } else if (tool.kind === "photo") {
      void showPhoto([point[0], point[1]]);
    } else if (tool.kind === "route") {
      routeGate.current.cancel();
      stopWalk();
      setRouteStart([cm(point[0]), cm(point[1])]);
      setRouteResult(null);
      setRouteError(null);
      setRouteMessage(null);
    }
  }

  function clearPhoto() {
    photoGate.current.cancel();
    if (photoObjectUrl.current) URL.revokeObjectURL(photoObjectUrl.current);
    photoObjectUrl.current = null;
    setPhoto(null);
    setPhotoError(null);
  }

  async function showPhoto(point: XY) {
    const current = photoGate.current.begin();
    setPhotoError(null);
    try {
      const response = await fetch(photoUrl(areaId, point));
      if (!current()) return;
      if (!response.ok) {
        clearPhoto();
        setPhotoError(response.status === 404 ? t("area.noScanPhotoYet")
          : t("editor3d.httpError", { status: response.status }));
        return;
      }
      const blob = await response.blob();
      if (!current()) return;
      if (photoObjectUrl.current) URL.revokeObjectURL(photoObjectUrl.current);
      const url = URL.createObjectURL(blob);
      photoObjectUrl.current = url;
      setPhoto({ url, heading: response.headers.get("x-heading-deg") });
    } catch (err) {
      if (current()) setPhotoError(err instanceof Error ? err.message : String(err));
    }
  }

  function chooseTool(next: ClickTool) {
    clearPhoto();
    stopWalk();
    setPendingRoom(null);
    setTool(next);
  }

  function stopWalk() {
    cancelAnimationFrame(walk.current);
    setMarker(null);
  }

  function resetRoute() {
    routeGate.current.cancel();
    setRouteStart(null);
    setRouteRoomId(null);
    setRouteResult(null);
    setRouteError(null);
    setRouteMessage(null);
  }

  async function testRoute() {
    const target = routeTargetId(rooms, routeRoomId);
    if (!routeStart || target === null) return;
    const current = routeGate.current.begin();
    stopWalk();
    setRouteError(null);
    setRouteMessage(null);
    // Di luar run(): 409 `bake is stale` dari /route adalah pesan untuk pengguna, bukan konflik revisi.
    try {
      const result = await areaApi.route(areaId, routeStart, target);
      if (current()) setRouteResult(result);
    } catch (err) {
      if (!current()) return;
      setRouteResult(null);
      setRouteError(err instanceof Error ? err.message : String(err));
    }
  }

  function simulate() {
    if (routeResult?.status !== "ok") return;
    const points = routeResult.points;
    const target = points[points.length - 1];
    const t0 = performance.now();
    stopWalk();
    setRouteMessage(null);
    const step = () => {
      const p = pointAlong(points, ((performance.now() - t0) / 1000) * WALK_MPS);
      setMarker(p);
      if (arrived(p, target)) setRouteMessage(t("area.toastArrived"));
      else walk.current = requestAnimationFrame(step);
    };
    walk.current = requestAnimationFrame(step);
  }

  function camera(action: CameraAction, point?: XY) {
    if (action !== "focus") setView(action);
    setCameraAction({ type: action, point });
  }

  function select(key: string | null) {
    setSelected(key);
    if (key?.startsWith("room:")) setMode("move");
  }

  function focusProblem(problem: Problem) {
    if (problem.roomId !== undefined) {
      const room = rooms.find((r) => r.id === problem.roomId);
      if (!room) return;
      select(roomKey(room.id));
      camera("focus", [room.x, room.y]);
    } else if (problem.center) {
      select(null);
      camera("focus", problem.center);
    }
  }

  useEffect(() => {
    if (!data) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (flying.current) return;
      if (event.repeat || (event.target instanceof HTMLElement &&
          event.target.closest("input, textarea, select, [contenteditable]"))) return;
      const key = event.key.toLowerCase();
      if (!publishOpen && key === "f" && !event.ctrlKey && !event.metaKey && !event.altKey && (active || activeRoom)) {
        camera("focus");
        return;
      }
      if (key === "escape") {
        chooseTool(null);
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
        if (key === "e" && !activeRoom) setMode("rotate");
        if (key === "r" && !activeRoom) setMode("scale");
        if (key === "delete") remove();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!data && settings && !settings.mesh.available) return <p>{t("editor3d.meshMissing")}</p>;
  if (!data) return <StatusBar error={error} download={download} />;

  return (
    <section className="space-y-3">
      {settings?.source === "scan" && <div className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2 text-sm">
        <span>{t("editor3d.scanSource")}</span>
        {canEdit && <Button size="sm" variant="outline" disabled={locked} onClick={useMesh}>{t("editor3d.useMesh")}</Button>}
      </div>}
      <Toolbar canEdit={canEdit} disabled={locked} canPlace={!!result} hasSelection={!!(active || activeRoom)}
        roomSelected={!!activeRoom} canPublish={readyToPublish} onPublish={() => setPublishOpen(true)}
        undo={stack.current.canUndo} redo={stack.current.canRedo} mode={mode} view={view} tool={tool}
        onMode={setMode} onTool={chooseTool} onCamera={camera} onUndo={() => void run(() => stack.current.undo())}
        onRedo={() => void run(() => stack.current.redo())} onDuplicate={duplicate} onDelete={remove} />
      {tool?.kind === "object" && <p role="status" className="text-sm">
        {t("editor3d.place", { name: t(`editor3d.preset.${tool.preset}`) })}</p>}
      {tool?.kind === "room" && <p role="status" className="text-sm">{t("editor3d.placeRoom")}</p>}
      {tool?.kind === "route" && <p role="status" className="text-sm">{t("area.clickMapSetStart")}</p>}
      {tool?.kind === "photo" && <p role="status" className="text-sm">{t("area.clickMapSeePhoto")}</p>}
      {stale && <div role="alert" className="flex items-center gap-2 text-sm">
        {t("editor3d.stale")}
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void reload()}>{t("editor3d.reload")}</Button>
      </div>}
      {error && <p role="alert" className="error">{t("editor3d.error", { message: error })}</p>}
      {checkError && <p role="alert" className="error">{t("editor3d.checkError", { message: checkError })}</p>}
      <div className="grid gap-3 xl:grid-cols-[11rem_minmax(0,1fr)_14rem]">
        <Hierarchy objects={draft.objects} rooms={rooms} selected={selected} hidden={hidden} onSelect={select}
          problems={<ProblemsPanel check={checked?.value} problems={problems} onFocus={focusProblem} />}
          onToggle={(key) => setHidden((previous) => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })} />
        <Viewport mesh={data.mesh} bounds={data.bounds} result={result} objects={draft.objects} rooms={rooms}
          hidden={hidden} selected={selected} mode={mode} cameraAction={cameraAction} canEdit={canEdit && !locked}
          placing={tool !== null} onPick={select} onFlyingChange={(value) => { flying.current = value; }}
          route={tool?.kind === "route" && routeResult?.status === "ok" ? routeResult.points : null}
          marker={tool?.kind === "route" ? marker ?? routeStart : null} onPlace={place} onMoveRoom={moveRoom}
          onTransform={(key, before, patch) => edit(key, patch, before)} />
        {tool?.kind === "photo" ? <PhotoPanel photo={photo} error={photoError} />
          : tool?.kind === "route" ? <RoutePanel rooms={rooms} start={routeStart} roomId={routeTargetId(rooms, routeRoomId)}
          result={routeResult} error={routeError} message={routeMessage} onRoom={setRouteRoomId}
          onTest={() => void testRoute()} onSimulate={simulate} /> : <Inspector key={`${selected}:${draft.revision}:${activeRoom?.x}:${activeRoom?.y}:${activeRoom?.name}:${pendingRoom}`}
          object={active} room={activeRoom} pendingRoom={pendingRoom} canEdit={canEdit && !locked}
          onCreateRoom={createRoom} onCancelRoom={() => setPendingRoom(null)}
          onRenameRoom={(name) => activeRoom ? renameRoom(activeRoom, name) : null}
          onMoveRoom={(point) => { if (activeRoom) moveRoom(activeRoom, point); }}
          onEdit={(patch) => { if (selected) edit(selected, patch); }} onDelete={remove} />}
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <StatusBar result={updating ? undefined : result} error={bakeError}
          bakeState={settings?.source === "mesh" ? bakeState : null} />
        <span className="text-xs text-muted-foreground">{t("editor3d.revision", { revision: draft.revision })}</span>
      </div>
      {publishedAt && <p role="status" className="text-sm">{t("editor3d.publishedAt", { date: formatDate(publishedAt) })}</p>}
      {publishOpen && result && settings && <PublishDialog areaId={areaId} grid={result.grid}
        source={settings.source} problems={problems.length} onClose={() => setPublishOpen(false)}
        onPublish={publish} onReload={() => { setPublishOpen(false); void reload(); }} />}
    </section>
  );
}
