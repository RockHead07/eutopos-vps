"use client";

import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  ApiError, areaApi, mapsetApi, navApi, photoUrl,
  type MapSetAssets, type NavCheck, type NavSettings, type Room, type RouteResult, type WalkableData, type XY,
} from "@/lib/api";
import { useFormatDate, useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { afterPaste, clipboardStorage, pasteObject, pasteRoom, readClipboard, replaceClipboard, writeClipboard, type ClipboardItem } from "@/lib/editorClipboard";
import { photoOutcome, reportEditorError, type ClickTool, type PhotoFetch } from "@/lib/editorUi";
import { carryItem, leakyObstacles, unpublished } from "@/lib/mapset/context";
import type { Pose4 } from "@/lib/mapset/pose";
import type { BakeInput, BakeOutput } from "@/lib/navbake/bake";
import {
  addObjectCmd, addRoomCmd, CommandStack, deleteObjectCmd, deleteRoomCmd, editObjectCmd, moveRoomCmd, renameRoomCmd,
  type CommandLabel, type NavObjectInput, type NavStore, type RoomRef, type RoomSink,
} from "@/lib/navbake/commands";
import {
  nextPresetNumber, objectKey, presetObject, problemList, roomKey, roomNameTaken, routeTargetId, validObject,
  validRoomName,
  type Problem,
} from "@/lib/navbake/editorLogic";
import { glbTriangles } from "@/lib/navbake/glb";
import { latestGate } from "@/lib/latestGate";
import { readWithProgress } from "@/lib/meshDownload";
import { arrived, pointAlong, WALK_MPS } from "@/lib/routeWalk";
import type { NavObjectData, Vec3 } from "@/lib/navbake/types";
import type { WorkerResponse } from "@/lib/navbake/worker";
import { EditorFrame, EditorWorkspace, useWorkspacePanels } from "./EditorWorkspace";
import { Hierarchy } from "./Hierarchy";
import { Inspector, type RoomNameError } from "./Inspector";
import { ProblemsPanel } from "./ProblemsPanel";
import { PhotoPanel } from "./PhotoPanel";
import { PublishDialog } from "./PublishDialog";
import { RoutePanel, RouteSummary } from "./RoutePanel";
import { StatusBar, type MeshDownloadProgress, type SaveState } from "./StatusBar";
import { Toolbar } from "./Toolbar";
import { Chip } from "./ui/Chip";
import { Tabs } from "./ui/Tabs";
import { Viewport, type Backdrop, type CameraAction, type CameraRequest, type MeshBounds, type TransformMode, type View } from "./Viewport";

export type EditorMapSetContext = {
  mapSetId: number;
  entryId: number;
  backdrop: Backdrop[];
  notice: ReactNode;
  toActive: ReadonlyMap<string, Pose4>;
  onPublished?(): void;
};

type MeshData = ReturnType<typeof glbTriangles> & { mesh: ArrayBuffer; bounds: MeshBounds; sha: string | null };
type BakeRequest = { seq: number; input: BakeInput };

const cm = (v: number) => Math.round(v * 100) / 100;

function BottomTabs({ tabs }: Pick<ComponentProps<typeof Tabs>, "tabs">) {
  const t = useT();
  const panels = useWorkspacePanels();
  return <Tabs tabs={tabs} label={t("editor3d.ui.bottom")} collapsed={!!panels?.collapsed.bottom}
    onReveal={() => panels?.open("bottom")} />;
}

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

export function Editor3D({ areaId, canEdit, servedVersion, calibrationHref, onBack, mapSetBanner, context }: {
  areaId: string;
  canEdit: boolean;
  servedVersion: number | null;
  calibrationHref: string | null;
  onBack(): void;
  mapSetBanner?: ReactNode;
  context?: EditorMapSetContext;
}) {
  const t = useT();
  const formatDate = useFormatDate();
  const formatNumber = useFormatNumber();
  const [settings, setSettings] = useState<NavSettings>();
  const [data, setData] = useState<MeshData>();
  const [draft, setDraft] = useState<NavStore>({ revision: 0, objects: new Map() });
  const [result, setResult] = useState<BakeOutput>();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [checked, setChecked] = useState<{ result: BakeOutput; rooms: Room[]; value: NavCheck }>();
  const [checkError, setCheckError] = useState<TranslationKey>();
  const [bakeState, setBakeState] = useState<WalkableData["bake_state"]>(null);
  const [walkableRefresh, setWalkableRefresh] = useState(0);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishedAt, setPublishedAt] = useState<string | null>(null);
  const [publishedWalkable, setPublishedWalkable] = useState<MapSetAssets["walkable"] | undefined>(undefined);
  const [publishedRefresh, setPublishedRefresh] = useState(0);
  const [updating, setUpdating] = useState(true);
  const [loading, setLoading] = useState(true);
  const [download, setDownload] = useState<MeshDownloadProgress | null>(null);
  const [error, setError] = useState<TranslationKey>();
  const [bakeError, setBakeError] = useState<TranslationKey>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>();
  const [clipboardStatus, setClipboardStatus] = useState<string>();
  const [selected, setSelected] = useState<string | null>(null);
  const [hidden, setHidden] = useState(new Set<string>());
  const [tool, setTool] = useState<ClickTool>(null);
  const [pendingRoom, setPendingRoom] = useState<XY | null>(null);
  const [routeStart, setRouteStart] = useState<XY | null>(null);
  const [routeRoomId, setRouteRoomId] = useState<number | null>(null);
  const [routeResult, setRouteResult] = useState<RouteResult | null>(null);
  const [routeError, setRouteError] = useState<TranslationKey | null>(null);
  const [routeArrived, setRouteArrived] = useState(false);
  const [latestRouteTest, setLatestRouteTest] = useState<{ result: RouteResult | null; error: TranslationKey | null } | null>(null);
  const [marker, setMarker] = useState<XY | null>(null);
  const walk = useRef(0);
  const [photo, setPhoto] = useState<{ url: string; heading: number | null } | null>(null);
  const [photoError, setPhotoError] = useState<TranslationKey | null>(null);
  // Balasan foto atau rute dari permintaan yang sudah digantikan datang belakangan dan diabaikan.
  const photoGate = useRef(latestGate());
  const routeGate = useRef(latestGate());
  const photoObjectUrl = useRef<string | null>(null);
  const [mode, setMode] = useState<TransformMode>("move");
  const [view, setView] = useState<View>("iso");
  const [cameraAction, setCameraAction] = useState<CameraRequest>({ type: "iso" });
  const flying = useRef(false);
  const [cameraSpeed, setCameraSpeed] = useState<number | null>(null);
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
    let operation: "load" | "mesh" = "load";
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
          operation = "mesh";
          setDownload({ loaded: 0, total: null });
          let lastProgressAt = 0;
          const response = await fetch(navApi.meshUrl(areaId, nextSettings.mesh.sha256), { signal });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
          operation = "load";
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
      setPublishedRefresh((n) => n + 1);
      setData(nextMesh);
      setSettings(nextSettings);
      setStale(false);
      setSaveState("saved");
      publishDraft();
    } catch (err) {
      if (!signal.aborted) setError(reportEditorError(operation, err));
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
        else setBakeError(reportEditorError("bake", data.error));
      }
      pumpBake();
    };
    worker.onerror = (event) => {
      stage.failed = true;
      stage.active = null;
      setBakeError(reportEditorError("bake", event.error ?? (event.message || event.type)));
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
      if (!disposed) setCheckError(reportEditorError("check", err));
    });
    return () => { disposed = true; };
  }, [areaId, result, rooms, updating]);

  useEffect(() => {
    if (settings?.source !== "mesh") return;
    let disposed = false;
    void areaApi.walkable(areaId).then((data) => {
      if (!disposed) setBakeState(data.bake_state);
    }, (err) => {
      if (!disposed) setError(reportEditorError("load", err));
    });
    return () => { disposed = true; };
  }, [areaId, settings?.source, draft.revision, walkableRefresh]);

  useEffect(() => {
    if (!context) {
      setPublishedWalkable(undefined);
      return;
    }
    const controller = new AbortController();
    void mapsetApi.assets(context.entryId, controller.signal).then(
      (assets) => { if (!controller.signal.aborted) setPublishedWalkable(assets.walkable); },
      () => { /* Jangan tampilkan status palsu jika muat aset terbit gagal sementara. */ },
    );
    return () => controller.abort();
  }, [context?.entryId, publishedRefresh]);

  const locked = busy || stale || loading || publishOpen;
  const active = selected ? draft.objects.get(selected) : undefined;
  const activeRoom = selected ? rooms.find((room) => roomKey(room.id) === selected) : undefined;
  const problems = checked ? problemList(checked.value) : [];
  const backdrop = context?.backdrop;
  const leaks = useMemo(() => {
    if (!backdrop || !result || !settings) return [];
    const others = backdrop.flatMap((item) =>
      item.walkable ? [{ label: item.label, toActive: item.toActive, walkable: item.walkable }] : [],
    );
    return leakyObstacles(draft.objects, result.floorZ, settings.params.agent_height_m, others);
  }, [backdrop, draft.objects, result, settings]);
  const isUnpublished = !!(
    context &&
    settings?.source === "mesh" &&
    result &&
    !updating &&
    publishedWalkable !== undefined &&
    unpublished(result.grid, rooms, publishedWalkable)
  );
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
    if (!canEdit || locked || sending.current) return false;
    sending.current = true;
    setBusy(true);
    setSaveState("saving");
    setError(undefined);
    const previousRevision = store.current.revision;
    try {
      const applied = await action();
      setSaveState("saved");
      if (applied === false) return false;
      if (store.current.revision !== previousRevision) publishDraft();
      setSelected((key) => {
        const next = (typeof nextSelection === "function" ? nextSelection() : nextSelection) ?? key;
        return next && (store.current.objects.has(next) ||
          roomsRef.current.some((room) => roomKey(room.id) === next)) ? next : null;
      });
      return true;
    } catch (err) {
      setSaveState("saveError");
      const key = reportEditorError("save", err);
      if (err instanceof ApiError && err.status === 409) {
        setStale(true);
        chooseTool(null);
      } else setError(key);
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function add(input: NavObjectInput) {
    if (!validObject(input)) {
      setError("editor3d.invalidObject");
      return false;
    }
    const key = crypto.randomUUID();
    return run(() => stack.current.do(addObjectCmd(navApi, areaId, store.current, key, input)), key);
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
      setError("editor3d.invalidObject");
      return;
    }
    void run(() => stack.current.do(editObjectCmd(navApi, areaId, store.current, key, before, changes)));
  }

  async function remove() {
    if (selected && active) return run(() => stack.current.do(deleteObjectCmd(navApi, areaId, store.current, selected)));
    if (activeRoom) {
      const room = activeRoom;
      return run(() => stack.current.do(deleteRoomCmd(areaApi, areaId, roomRef(room.id), room, roomSink)));
    }
    return false;
  }

  function roomNameError(name: string, exceptId?: number): RoomNameError | null {
    if (!validRoomName(name)) return { key: "editor3d.roomNameInvalid", name };
    // Nama ganda dicek di sini: 409 dari server akan dibaca run() sebagai konflik revisi.
    if (roomNameTaken(roomsRef.current, name, exceptId)) return { key: "editor3d.roomNameTaken", name: name.trim() };
    return null;
  }

  function createRoom(name: string): RoomNameError | null {
    const error = roomNameError(name);
    if (error || !pendingRoom) return error;
    const [x, y] = pendingRoom;
    setPendingRoom(null);
    addRoom({ name: name.trim(), x, y });
    return null;
  }

  function addRoom(input: Omit<Room, "id">) {
    const ref: RoomRef = { id: -1 };
    return run(() => stack.current.do(addRoomCmd(areaApi, areaId, ref, input, roomSink)), () => roomKey(ref.id));
  }

  function renameRoom(room: Room, name: string): RoomNameError | null {
    if (name.trim() === room.name) return null;
    const error = roomNameError(name, room.id);
    if (error) return error;
    void run(() => stack.current.do(renameRoomCmd(areaApi, areaId, roomRef(room.id), room.name, name.trim(), roomSink)));
    return null;
  }

  async function copySelection(cut = false) {
    if (!data || !canEdit || locked || sending.current) return;
    let item: ClipboardItem;
    if (active) {
      const { id: _id, ...object } = active;
      item = { v: 1, kind: "nav-object", area_id: areaId, cut: false,
        floor_z: result?.floorZ ?? settings?.floor_z_override ?? null, object };
    } else if (activeRoom) {
      const { name, x, y } = activeRoom;
      item = { v: 1, kind: "room", area_id: areaId, cut: false, room: { name, x, y } };
    } else return;

    if (!writeClipboard(clipboardStorage, item)) {
      setClipboardStatus(t("editor3d.clipboard.unavailable"));
      return;
    }
    setClipboardStatus(cut ? undefined : t("editor3d.clipboard.copied"));
    if (cut && await remove()) replaceClipboard(clipboardStorage, item, { ...item, cut: true });
  }

  async function pasteSelection() {
    if (!data || !canEdit || locked || sending.current) return;
    const item = readClipboard(clipboardStorage);
    if (!item) {
      setClipboardStatus(t("editor3d.clipboard.empty"));
      return;
    }
    const rel = item.kind === "nav-object" || item.kind === "room"
      ? context?.toActive.get(item.area_id) : undefined;
    const carried = rel ? carryItem(item, rel) : item;
    if (carried.kind === "nav-object") {
      if (!result) {
        setClipboardStatus(t("editor3d.clipboard.needsBake"));
        return;
      }
      setClipboardStatus(undefined);
      const names = [...store.current.objects.values()].map((object) => object.name);
      if (await add(pasteObject(carried, areaId, result.floorZ, names))) {
        replaceClipboard(clipboardStorage, item, afterPaste(item));
      }
    } else if (carried.kind === "room") {
      const input = pasteRoom(carried, areaId, roomsRef.current.map((room) => room.name));
      const error = roomNameError(input.name);
      if (error) {
        setClipboardStatus(t(error.key, { name: error.name }));
        return;
      }
      setClipboardStatus(undefined);
      if (await addRoom(input)) replaceClipboard(clipboardStorage, item, afterPaste(item));
    } else setClipboardStatus(t("editor3d.clipboard.wrongEditor"));
  }

  function duplicate() {
    if (!active) return;
    const [x, y, z] = active.center;
    add({ ...active, center: [x + 0.5, y, z] });
  }

  function moveRoom(room: Room, point: XY) {
    if (point[0] === room.x && point[1] === room.y) return;
    void run(() => stack.current.do(moveRoomCmd(
      areaApi, areaId, roomRef(room.id), room, point, roomSink,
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
    setSaveState("saving");
    try {
      await navApi.saveBake(areaId, {
        grid: result.grid, revision: draft.revision, mesh_sha256: settings.mesh.sha256, settings: settings.params,
        recast_version: result.recastVersion, floor_z: result.floorZ,
      });
      setWalkableRefresh((n) => n + 1);
      const { published_at } = await areaApi.publish(areaId);
      setPublishedAt(published_at);
      if (context && abort.current) {
        try {
          const assets = await mapsetApi.assets(context.entryId, abort.current.signal);
          if (!abort.current.signal.aborted) setPublishedWalkable(assets.walkable);
        } catch {
          setPublishedRefresh((n) => n + 1);
        }
        context.onPublished?.();
      }
      setSaveState("saved");
    } catch (err) {
      setSaveState("saveError");
      throw err;
    }
  }

  function place(point: Vec3) {
    if (!tool) return;
    if (tool.kind === "object") {
      if (!result || locked || !canEdit) return;
      const label = t(`editor3d.preset.${tool.preset}`);
      const n = nextPresetNumber([...store.current.objects.values()], label);
      add(presetObject(tool.preset, point, result.floorZ, n, label));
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
      setRouteArrived(false);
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
    let fetched: PhotoFetch;
    try {
      const response = await fetch(photoUrl(areaId, point));
      if (!current()) return;
      if (!response.ok) fetched = { ok: false, status: response.status };
      else {
        const blob = await response.blob();
        if (!current()) return;
        fetched = { ok: true, url: URL.createObjectURL(blob), heading: response.headers.get("x-heading-deg") };
      }
    } catch (err) {
      if (!current()) return;
      fetched = { ok: false, error: err };
    }
    const next = photoOutcome(fetched);
    if (photoObjectUrl.current) URL.revokeObjectURL(photoObjectUrl.current);
    photoObjectUrl.current = next.photo?.url ?? null;
    setPhoto(next.photo);
    setPhotoError(next.error);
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
    setLatestRouteTest(null);
    setRouteResult(null);
    setRouteError(null);
    setRouteArrived(false);
  }

  async function testRoute() {
    const target = routeTargetId(rooms, routeRoomId);
    if (!routeStart || target === null) return;
    const current = routeGate.current.begin();
    stopWalk();
    setRouteError(null);
    setRouteArrived(false);
    // Di luar run(): 409 `bake is stale` dari /route adalah pesan untuk pengguna, bukan konflik revisi.
    try {
      const result = await areaApi.route(areaId, routeStart, target);
      if (current()) {
        setRouteResult(result);
        setLatestRouteTest({ result, error: null });
      }
    } catch (err) {
      if (!current()) return;
      const key = reportEditorError("route", err);
      setRouteResult(null);
      setRouteError(key);
      setLatestRouteTest({ result: null, error: key });
    }
  }

  function simulate() {
    if (routeResult?.status !== "ok") return;
    const points = routeResult.points;
    const target = points[points.length - 1];
    const t0 = performance.now();
    stopWalk();
    setRouteArrived(false);
    const step = () => {
      const p = pointAlong(points, ((performance.now() - t0) / 1000) * WALK_MPS);
      setMarker(p);
      if (arrived(p, target)) setRouteArrived(true);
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
    if (key?.startsWith("room:")) setMode((current) => current === "select" ? current : "move");
  }

  function toggleVisibility(key: string) {
    setHidden((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function changeMode(next: TransformMode) {
    if (next === "select" && tool) chooseTool(null);
    setMode(next);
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
        else if (!event.shiftKey && (key === "c" || key === "x") && (active || activeRoom)) copySelection(key === "x");
        else if (!event.shiftKey && key === "v") pasteSelection();
        else return;
        event.preventDefault();
      } else {
        if (key === "q") changeMode("select");
        if (key === "w") setMode("move");
        if (key === "e" && !activeRoom) setMode("rotate");
        if (key === "r" && !activeRoom) setMode("scale");
        if (key === "delete") remove();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  function historyLabel({ action, name }: CommandLabel) {
    return t(`editor3d.ui.history.${action}`, { name });
  }

  const hint = tool?.kind === "object" ? t("editor3d.place", { name: t(`editor3d.preset.${tool.preset}`) })
    : tool?.kind === "room" ? t("editor3d.placeRoom")
    : tool?.kind === "route" ? t("area.clickMapSetStart")
    : tool?.kind === "photo" ? t("area.clickMapSeePhoto") : null;
  const toolbar = (
    <Toolbar areaId={areaId} servedVersion={servedVersion} calibrationHref={calibrationHref}
      canEdit={canEdit} available={!!data} disabled={locked} canPlace={!!result} hasSelection={!!(active || activeRoom)}
      baking={!!data && updating && !bakeError} bakeState={settings?.source === "mesh" ? bakeState : null}
      showUseMesh={!!data && settings?.source === "scan"} onBack={onBack} onUseMesh={useMesh}
      roomSelected={!!activeRoom} canPublish={readyToPublish} onPublish={() => setPublishOpen(true)}
      undo={stack.current.canUndo} redo={stack.current.canRedo} mode={mode} view={view} tool={tool}
      onMode={changeMode} onTool={chooseTool} onCamera={camera} onUndo={() => void run(() => stack.current.undo())}
      onRedo={() => void run(() => stack.current.redo())} onDuplicate={duplicate} onDelete={remove}
      onCopy={() => copySelection()} onCut={() => copySelection(true)} onPaste={pasteSelection} />
  );
  if (!data) {
    return (
      <EditorFrame>
        <header className="editor-top">{toolbar}</header>
        <div className="editor-view-notices">{context?.notice ?? mapSetBanner}</div>
        <div className="editor-empty">
          {settings && !settings.mesh.available
            ? <p>{t("editor3d.meshMissing")}</p>
            : <StatusBar error={error} download={download} />}
        </div>
      </EditorFrame>
    );
  }

  const history = stack.current.history;
  const extraProblems = leaks.length > 0 ? leaks.map((leak, index) => ({
    key: `leak-${leak.key}-${leak.label}-${index}`,
    text: t("editor3d.mapset.leakyObstacle", {
      name: leak.name, area: formatNumber(leak.areaM2, 1), label: leak.label,
    }),
    onFocus: () => { select(leak.key); camera("focus"); },
  })) : undefined;
  return (
    <>
      <EditorWorkspace onBack={onBack}
        top={toolbar}
        left={<Hierarchy objects={draft.objects} rooms={rooms} selected={selected} hidden={hidden}
          showBackdropLayers={(context?.backdrop.length ?? 0) > 0} onSelect={select}
          onFocus={(key) => { select(key); camera("focus"); }}
          onToggle={toggleVisibility} />}
        viewport={<>
          <div className="editor-view-notices">
            {context?.notice ?? mapSetBanner}
            {settings?.source === "scan" && <p>{t("editor3d.scanSource")}</p>}
            {stale && <div role="alert" className="flex items-center gap-2">
              {t("editor3d.stale")}
              <Button size="sm" variant="outline" disabled={loading} onClick={() => void reload()}>{t("editor3d.reload")}</Button>
            </div>}
            {error && <p role="alert" className="error">{t(error)}</p>}
            {bakeError && <p role="alert" className="editor-panel-error">{t(bakeError)}</p>}
            {checkError && <p role="alert" className="error">{t(checkError)}</p>}
          </div>
          <div className="editor-canvas">
            <Viewport mesh={data.mesh} bounds={data.bounds} result={result} objects={draft.objects} rooms={rooms}
              backdrop={context?.backdrop} hidden={hidden} selected={selected} mode={mode} cameraAction={cameraAction}
              canEdit={canEdit && !locked} tool={tool} hint={hint} onToggleLayer={toggleVisibility}
              onCameraSpeed={setCameraSpeed} onPick={select} onFlyingChange={(value) => { flying.current = value; }}
              route={tool?.kind === "route" && routeResult?.status === "ok" ? routeResult.points : null}
              marker={tool?.kind === "route" ? marker ?? routeStart : null} onPlace={place} onMoveRoom={moveRoom}
              onTransform={(key, before, patch) => edit(key, patch, before)} />
          </div>
        </>}
        right={tool?.kind === "photo" ? <PhotoPanel photo={photo} error={photoError} />
          : tool?.kind === "route" ? <RoutePanel rooms={rooms} start={routeStart} roomId={routeTargetId(rooms, routeRoomId)}
            result={routeResult} error={routeError} arrived={routeArrived}
            note={context ? t("editor3d.mapset.areaRouteNote") : undefined} onRoom={setRouteRoomId}
            onTest={() => void testRoute()} onSimulate={simulate} />
          : <Inspector key={pendingRoom ? String(pendingRoom) : selected}
            object={active} room={activeRoom} pendingRoom={pendingRoom} canEdit={canEdit && !locked}
            hidden={selected !== null && hidden.has(selected)} onToggleVisibility={() => { if (selected) toggleVisibility(selected); }}
            onCreateRoom={createRoom} onCancelRoom={() => setPendingRoom(null)}
            onRenameRoom={(name) => activeRoom ? renameRoom(activeRoom, name) : null}
            onMoveRoom={(point) => { if (activeRoom) moveRoom(activeRoom, point); }}
            onEdit={(patch) => { if (selected) edit(selected, patch); }} onDelete={remove} />}
        bottom={<BottomTabs tabs={[
          { id: "problems", label: t("editor3d.ui.problems", { count: formatNumber(problems.length + leaks.length) }),
            content: <ProblemsPanel check={checked?.value} problems={problems} extra={extraProblems} onFocus={focusProblem} /> },
          { id: "route", label: t("editor3d.ui.routeResults"),
            content: latestRouteTest ? <RouteSummary {...latestRouteTest} />
              : <p className="text-muted-foreground">{t("editor3d.ui.noRouteResult")}</p> },
          { id: "history", label: t("editor3d.ui.history"),
            content: history.undo.length || history.redo.length ? (
              <>
                <ol>{history.undo.toReversed().map((label, index) => (
                  <li className="editor-history-row" key={index}>{historyLabel(label)}</li>
                ))}</ol>
                {history.redo.length > 0 && <ol aria-label={t("editor3d.ui.historyRedo")} className="editor-history-redo">
                  {history.redo.toReversed().map((label, index) => (
                    <li className="editor-history-row" key={index}>{historyLabel(label)}</li>
                  ))}
                </ol>}
              </>
            ) : <p className="text-muted-foreground">{t("editor3d.ui.historyEmpty")}</p> },
        ]} />}
        status={<><StatusBar result={updating ? undefined : result} error={bakeError} baking={updating}
          bakeState={settings?.source === "mesh" ? bakeState : null} revision={draft.revision}
          cameraSpeed={cameraSpeed} saveState={saveState}
          published={publishedAt && t("editor3d.publishedAt", { date: formatDate(publishedAt) })} />
          {isUnpublished && <Chip tone="warn">{t("editor3d.mapset.unpublished")}</Chip>}
          {clipboardStatus && <span role="status">{clipboardStatus}</span>}
        </>}
      />
      {publishOpen && result && settings && <PublishDialog areaId={areaId} grid={result.grid}
        source={settings.source} problems={problems.length + leaks.length} onClose={() => setPublishOpen(false)}
        onPublish={publish} onReload={() => { setPublishOpen(false); void reload(); }} />}
    </>
  );
}
