"use client";

import { useEffect, useRef, useState } from "react";
import { Move, MousePointer2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditorFrame, EditorWorkspace } from "@/components/editor3d/EditorWorkspace";
import { Chip } from "@/components/editor3d/ui/Chip";
import { IconButton } from "@/components/editor3d/ui/IconButton";
import { api, areaApi, mapsetApi, navApi, type MapSetEntry, type MapSetPose, type NavSettings, type Room, type WalkableData } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import { IDENTITY, roundPose, samePose, type Pose4 } from "@/lib/mapset/pose";
import { isStaleRevision, memberColor, memberMeshState, readyAfterRemoval } from "@/lib/mapset/status";
import { readWithProgress } from "@/lib/meshDownload";
import { glbTriangles } from "@/lib/navbake/glb";
import type { NavObjectData } from "@/lib/navbake/types";
import { usePoll } from "@/lib/usePoll";
import { decodeBits } from "@/lib/walkable";
import { MapSetHierarchy } from "./MapSetHierarchy";
import { MapSetInspector } from "./MapSetInspector";
import { MapSetViewport, type MapSetSelection, type MapSetTool, type MemberView } from "./MapSetViewport";

type AreaAssets = {
  settings: NavSettings | null;
  mesh: ArrayBuffer | null;
  floorZ: number | null;
  rooms: Room[];
  objects: NavObjectData[];
  walkable: { grid: WalkableData; bits: Uint8Array } | null;
  download?: { loaded: number; total: number | null };
  meshError?: boolean;
};
const EMPTY_ROOMS: Room[] = [];
const poseTools = [
  { tool: "select", icon: MousePointer2, label: "editor3d.mapset.select" },
  { tool: "move", icon: Move, label: "editor3d.mapset.move" },
  { tool: "rotate", icon: RotateCw, label: "editor3d.mapset.rotate" },
] as const;

export function MapSetEditor({ id, onBack }: { id: number; onBack(): void }) {
  const t = useT();
  const number = useFormatNumber();
  const { data: me } = usePoll(api.me, 60000);
  const canEdit = !!me?.is_admin;
  const buildings = usePoll(api.buildings, 30000);
  const versions = usePoll(api.versions, 15000);
  const snapshot = usePoll(async () => {
    const [detail, links] = await Promise.all([mapsetApi.get(id), mapsetApi.links(id)]);
    return { detail, links };
  }, 30000, [id]);
  const detail = snapshot.data?.detail;
  const [selection, setSelection] = useState<MapSetSelection | null>({ kind: "set" });
  const [tool, setTool] = useState<MapSetTool>("select");
  const [drafts, setDrafts] = useState<Partial<Record<number, { pose: Pose4; revision: number }>>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [isolated, setIsolated] = useState<number | null>(null);
  const [tint, setTint] = useState(false);
  const [assets, setAssets] = useState<Record<number, AreaAssets>>({});
  const meshCache = useRef(new Map<string, { mesh: ArrayBuffer; floorZ: number | null }>());
  const areaKey = JSON.stringify(detail?.entries.map((e) => [e.id, e.area_id, e.published_version?.id ?? null]) ?? []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const areas = JSON.parse(areaKey) as [number, string, number | null][];
    const cache = meshCache.current;
    setAssets({});
    for (const [entryId, areaId] of areas) {
      void Promise.all([
        navApi.settings(areaId).catch(() => null),
        areaApi.graph(areaId).catch(() => null),
        areaApi.walkable(areaId).catch(() => null),
        navApi.objects(areaId).catch(() => null),
      ]).then(async ([settings, graph, walkable, objects]) => {
        if (signal.aborted) return;
        const base: AreaAssets = {
          settings, mesh: null, floorZ: settings?.floor_z_override ?? null,
          rooms: graph?.rooms ?? EMPTY_ROOMS, objects: objects?.objects ?? [],
          walkable: walkable ? { grid: walkable, bits: decodeBits(walkable.bits) } : null,
        };
        if (base.floorZ === null && settings?.camera_z_median != null) base.floorZ = settings.camera_z_median - 1.3;
        const update = (data: AreaAssets) => {
          if (!signal.aborted) setAssets((old) => ({ ...old, [entryId]: data }));
        };
        update(base);
        if (!settings?.mesh.available) return;
        const sha = settings.mesh.sha256;
        try {
          let ready = sha ? cache.get(sha) : undefined;
          if (!ready) {
            const response = await fetch(navApi.meshUrl(areaId, sha), { signal });
            if (!response.ok) throw new Error(String(response.status));
            const mesh = await readWithProgress(response, (loaded, total) =>
              update({ ...base, download: { loaded, total } }), signal);
            let min = Infinity;
            try {
              const { positionsG } = glbTriangles(mesh);
              for (let i = 2; i < positionsG.length; i += 3) min = Math.min(min, positionsG[i]);
            } catch { /* PlayCanvas tetap dapat mencoba GLB yang tidak cocok untuk bake. */ }
            ready = { mesh, floorZ: Number.isFinite(min) ? min : null };
            if (sha) cache.set(sha, ready);
          }
          update({ ...base, mesh: ready.mesh, floorZ: base.floorZ ?? ready.floorZ });
        } catch {
          update({ ...base, meshError: true });
        }
      }).catch(() => {
        // Satu grid atau respons yang rusak tidak menghilangkan anggota dari Hierarchy.
        if (!signal.aborted) setAssets((old) => ({ ...old, [entryId]: {
          settings: null, mesh: null, floorZ: null, rooms: EMPTY_ROOMS, objects: [], walkable: null, meshError: true,
        } }));
      });
    }
    return () => controller.abort();
  }, [areaKey]);

  function select(next: MapSetSelection | null) {
    setSelection(next ?? { kind: "set" });
  }

  function reset(entryId: number) {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[entryId];
      return next;
    });
  }

  function changePose(entryId: number, pose: Pose4) {
    const entry = detail?.entries.find((row) => row.id === entryId);
    if (!canEdit || !entry || entry.is_origin || writing.current) return;
    if (![pose.tx, pose.ty, pose.tz, pose.yaw_deg].every(Number.isFinite)) {
      setError(t("editor3d.mapset.invalidPose"));
      return;
    }
    const value = roundPose(pose);
    setDrafts((prev) => {
      const next = { ...prev };
      if (entry.applied && samePose(entry.applied, value)) delete next[entryId];
      else next[entryId] = { pose: value, revision: prev[entryId]?.revision ?? entry.revision };
      return next;
    });
  }

  async function write(action: () => Promise<unknown>, entryId?: number, discard = false): Promise<boolean> {
    if (!canEdit || writing.current) return false;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      if (discard && entryId !== undefined) reset(entryId);
      snapshot.refresh();
      return true;
    } catch (err) {
      if (isStaleRevision(err) && entryId !== undefined) {
        const lostDraft = drafts[entryId] !== undefined;
        reset(entryId);
        snapshot.refresh();
        setError(t(lostDraft ? "editor3d.mapset.staleRevision" : "editor3d.mapset.staleReload"));
      } else setError((err as Error).message);
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function save(entry: MapSetEntry) {
    const draft = drafts[entry.id];
    if (!draft || entry.is_origin) return;
    void write(() => mapsetApi.savePose(entry.id, draft.pose, draft.revision), entry.id, true);
  }

  function revert(entry: MapSetEntry, pose: MapSetPose) {
    void write(() => mapsetApi.revertPose(pose.id, entry.revision), entry.id, true);
  }

  function remove(entry: MapSetEntry) {
    void write(async () => {
      const ready = readyAfterRemoval(await api.versions(), entry.area_id);
      const warning = ready.length ? `\n\n${t("mapsets.readyAfterRemoval", { versions: ready.map((v) => `v${number(v)}`).join(", ") })}` : "";
      if (!window.confirm(t("editor3d.mapset.removeConfirm", { name: entry.label }) + warning)) return;
      await mapsetApi.removeEntry(entry.id);
      reset(entry.id);
      select({ kind: "set" });
    });
  }

  function toggle(entryId: number) {
    const wasVisible = isolated === null ? !hidden.has(entryId) : isolated === entryId;
    setIsolated(null);
    setHidden((prev) => {
      const next = new Set(prev);
      if (wasVisible) next.add(entryId); else next.delete(entryId);
      return next;
    });
  }

  if (!detail) return <EditorFrame>
    <div className="editor-empty">
      {snapshot.error ? <p role="alert" className="error">{snapshot.error}</p> : <p role="status">{t("generic.loading")}</p>}
      <Button variant="outline" size="sm" onClick={onBack}>{t("editor3d.mapset.back")}</Button>
    </div>
  </EditorFrame>;

  const members: MemberView[] = detail.entries.map((entry, index) => {
    const asset = assets[entry.id];
    return {
      entryId: entry.id, areaId: entry.area_id, mesh: asset?.mesh ?? null, pose: drafts[entry.id]?.pose ?? entry.applied ?? IDENTITY,
      color: memberColor(index), visible: isolated === null ? !hidden.has(entry.id) : isolated === entry.id,
      locked: entry.is_origin, rooms: asset?.rooms ?? EMPTY_ROOMS, objects: asset?.objects,
      walkable: asset?.walkable, floorZ: asset?.floorZ,
    };
  });
  const missing = new Set(detail.entries.filter((entry) => {
    const asset = assets[entry.id];
    return !!asset && (asset.meshError || memberMeshState(asset.settings) === "missing");
  }).map((entry) => entry.id));
  const selected = selection?.kind === "entry" ? detail.entries.find((e) => e.id === selection.entryId) : undefined;
  const links = snapshot.data?.links ?? [];
  const building = buildings.data?.find((b) => b.id === detail.building_id);
  const availableAreas = building?.area_ids.filter((area) => !detail.entries.some((entry) => entry.area_id === area) &&
    versions.data?.some((version) => version.area_id === area && version.status === "published")) ?? [];

  return <EditorWorkspace onBack={onBack}
    top={<>
      <Button size="sm" variant="outline" onClick={onBack}>{t("editor3d.mapset.back")}</Button>
      <strong className="truncate">{detail.name}</strong>
      {canEdit && <div className="flex gap-1">{poseTools.map(({ tool: mode, icon, label }) =>
        <IconButton key={mode} icon={icon} label={t(label)} primary={tool === mode} aria-pressed={tool === mode} onClick={() => setTool(mode)} />)}</div>}
      <Button variant={tint ? "default" : "ghost"} size="sm" aria-pressed={tint}
        onClick={() => setTint(!tint)}>{t("editor3d.mapset.tint")}</Button>
      {!canEdit && <Chip tone="idle">{t("editor3d.mapset.readOnly")}</Chip>}
    </>}
    left={<MapSetHierarchy detail={detail} links={links} selection={selection} hidden={hidden}
      isolated={isolated} missingMeshes={missing} onSelect={select} onToggle={toggle}
      onIsolate={(entryId) => setIsolated((old) => old === entryId ? null : entryId)} />}
    viewport={<MapSetViewport members={members} links={links} frames={null} selected={selection} tint={tint}
      tool={tool} canEdit={canEdit && !busy} onSelect={select} onPoseChange={changePose} onLinkEndMove={() => {}} onPick={() => {}} />}
    right={<MapSetInspector key={selected?.id ?? "set"} detail={detail} entry={selected}
      pose={selected ? drafts[selected.id]?.pose ?? selected.applied ?? IDENTITY : IDENTITY}
      dirty={!!selected && drafts[selected.id] !== undefined}
      availableAreas={availableAreas} canEdit={canEdit} busy={busy}
      onChange={(pose) => { if (selected) changePose(selected.id, pose); }}
      onReset={() => { if (selected) reset(selected.id); }}
      onSave={() => { if (selected) save(selected); }}
      onRename={(label) => { if (selected) void write(() => mapsetApi.renameEntry(selected.id, label)); }}
      onRemove={() => { if (selected) remove(selected); }}
      onRevert={(pose) => { if (selected) revert(selected, pose); }}
      onAdd={(area_id, label) => write(async () => {
        const entry = await mapsetApi.addEntry(id, { area_id, label });
        select({ kind: "entry", entryId: entry.id });
      })} />}
    bottom={null}
    status={<>
      {(error || snapshot.error) && <p role="alert" className="error">{error || snapshot.error}</p>}
      {detail.entries.map((entry) => {
        const asset = assets[entry.id];
        if (!asset) return null;
        if (asset.meshError) return <p key={entry.id} role="alert">{t("editor3d.mapset.meshError", { name: entry.label })}</p>;
        if (!asset.download) return null;
        const { loaded, total } = asset.download;
        const amount = total ? `${number(Math.min(100, Math.round(loaded / total * 100)))}%` : `${number(loaded / (1024 * 1024), 1)} MiB`;
        return <p key={entry.id} role="status">{t("editor3d.mapset.loadingMesh", { name: entry.label, size: amount })}</p>;
      })}
    </>}
  />;
}
