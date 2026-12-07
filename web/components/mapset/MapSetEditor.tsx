"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { EditorFrame, EditorWorkspace } from "@/components/editor3d/EditorWorkspace";
import { Chip } from "@/components/editor3d/ui/Chip";
import { api, areaApi, mapsetApi, navApi, type NavSettings, type Room, type WalkableData } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import { IDENTITY } from "@/lib/mapset/pose";
import { memberColor, memberMeshState } from "@/lib/mapset/status";
import { readWithProgress } from "@/lib/meshDownload";
import { glbTriangles } from "@/lib/navbake/glb";
import type { NavObjectData } from "@/lib/navbake/types";
import { usePoll } from "@/lib/usePoll";
import { decodeBits } from "@/lib/walkable";
import { MapSetHierarchy } from "./MapSetHierarchy";
import { MapSetViewport, type MapSetSelection, type MemberView } from "./MapSetViewport";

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

export function MapSetEditor({ id, onBack }: { id: number; onBack(): void }) {
  const t = useT();
  const number = useFormatNumber();
  const { data: me } = usePoll(api.me, 60000);
  const canEdit = !!me?.is_admin;
  const snapshot = usePoll(async () => {
    const [detail, links] = await Promise.all([mapsetApi.get(id), mapsetApi.links(id)]);
    return { detail, links };
  }, 30000, [id]);
  const detail = snapshot.data?.detail;
  const [selection, setSelection] = useState<MapSetSelection | null>({ kind: "set" });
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
      entryId: entry.id, areaId: entry.area_id, mesh: asset?.mesh ?? null, pose: entry.applied ?? IDENTITY,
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

  return <EditorWorkspace onBack={onBack}
    top={<>
      <Button size="sm" variant="outline" onClick={onBack}>{t("editor3d.mapset.back")}</Button>
      <strong className="truncate">{detail.name}</strong>
      <Button variant={tint ? "default" : "ghost"} size="sm" aria-pressed={tint}
        onClick={() => setTint(!tint)}>{t("editor3d.mapset.tint")}</Button>
      {!canEdit && <Chip tone="idle">{t("editor3d.mapset.readOnly")}</Chip>}
    </>}
    left={<MapSetHierarchy detail={detail} links={links} selection={selection} hidden={hidden}
      isolated={isolated} missingMeshes={missing} onSelect={select} onToggle={toggle}
      onIsolate={(entryId) => setIsolated((old) => old === entryId ? null : entryId)} />}
    viewport={<MapSetViewport members={members} links={links} frames={null} selected={selection} tint={tint}
      tool="select" canEdit={canEdit} onSelect={select} onPoseChange={() => {}} onLinkEndMove={() => {}} onPick={() => {}} />}
    right={<aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
      <h2 className="editor-panel-heading">{t("editor3d.ui.inspector")}</h2>
      <p>{selected?.label ?? detail.name}</p>
      <p className="text-muted-foreground">{selected?.area_id ?? detail.slug}</p>
    </aside>}
    bottom={null}
    status={<>
      {snapshot.error && <p role="alert" className="error">{snapshot.error}</p>}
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
