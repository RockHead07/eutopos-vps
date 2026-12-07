"use client";

import { useEffect, useRef, useState } from "react";
import { Crosshair, Milestone, Move, MousePointer2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditorFrame, EditorWorkspace } from "@/components/editor3d/EditorWorkspace";
import { Chip } from "@/components/editor3d/ui/Chip";
import { IconButton } from "@/components/editor3d/ui/IconButton";
import { api, ApiError, mapsetApi, type LinkEndpoint, type MapSetAssets, type MapSetEntry, type MapSetGrid, type MapSetPose, type NavLinkData, type Room } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import { IDENTITY, meshPivot, samePose, stagePoseDraft, type Pose4, type PoseDraft, type Vec3 } from "@/lib/mapset/pose";
import { LINK_SNAP_M, endpointFromM, linkProblems } from "@/lib/mapset/links";
import { affectedEntries, entryStatus, isStaleRevision, memberColor, memberMeshState, originReloadState, readyAfterRemoval, registrationMatchesProposal, versionSwitch } from "@/lib/mapset/status";
import { readWithProgress } from "@/lib/meshDownload";
import { glbTriangles } from "@/lib/navbake/glb";
import type { NavObjectData } from "@/lib/navbake/types";
import { usePoll } from "@/lib/usePoll";
import { decodeBits } from "@/lib/walkable";
import { LinkInspector, MapSetBottom } from "./LinkInspector";
import { MapSetHierarchy } from "./MapSetHierarchy";
import { MapSetInspector } from "./MapSetInspector";
import { MapSetViewport, type MapSetSelection, type MapSetTool, type MemberView } from "./MapSetViewport";
import { RegistrationPanel, VersionActions } from "./RegistrationPanel";

type AreaAssets = {
  metadata: MapSetAssets | null;
  mesh: ArrayBuffer | null;
  floorZ: number | null;
  pivotG: Vec3;
  rooms: Room[];
  objects: NavObjectData[];
  walkable: { grid: MapSetGrid; bits: Uint8Array } | null;
  download?: { loaded: number; total: number | null };
  meshError?: boolean;
};
const EMPTY_ROOMS: Room[] = [];
const ORIGIN: Vec3 = [0, 0, 0];
const poseTools = [
  { tool: "select", icon: MousePointer2, label: "editor3d.mapset.select" },
  { tool: "move", icon: Move, label: "editor3d.mapset.move" },
  { tool: "rotate", icon: RotateCw, label: "editor3d.mapset.rotate" },
  { tool: "link", icon: Milestone, label: "editor3d.mapset.addLink" },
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
  const [firstEnd, setFirstEnd] = useState<LinkEndpoint | null>(null);
  const [sameArea, setSameArea] = useState(false);
  const [drafts, setDrafts] = useState<Partial<Record<number, PoseDraft>>>({});
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [originPending, setOriginPending] = useState<{ entryId: number; areaId: string; id: number; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [isolated, setIsolated] = useState<number | null>(null);
  const [tint, setTint] = useState(false);
  const [assets, setAssets] = useState<Record<number, AreaAssets>>({});
  const meshCache = useRef(new Map<string, { mesh: ArrayBuffer; pivotG: Vec3 | null }>());
  const areaKey = JSON.stringify(detail?.entries.map((e) => [e.id, e.published_version?.id ?? null]) ?? []);
  const selected = selection?.kind === "entry" ? detail?.entries.find((e) => e.id === selection.entryId) : undefined;
  const watching = detail?.entries.filter((entry) => entry.registration &&
    (entry.id === selected?.id || ["queued", "running"].includes(entry.registration.status))) ?? [];
  const running = watching.some((entry) => entry.registration?.status === "queued" || entry.registration?.status === "running");
  const watched = usePoll(() => Promise.all(watching.map(async (entry) => ({
    entryId: entry.id, job: await mapsetApi.registration(entry.id),
  }))), running ? 2000 : 30000, [watching.map((entry) => `${entry.id}:${entry.registration?.id}`).join("|")],
  { enabled: watching.length > 0, resetOnDepsChange: true });
  const service = usePoll(async () => ({ id: originPending?.id, state: await api.service() }), 2000, [originPending?.id],
    { enabled: !!originPending, resetOnDepsChange: true });

  useEffect(() => {
    if (watched.data?.some(({ entryId, job }) => {
      const before = detail?.entries.find((e) => e.id === entryId)?.registration;
      return job && before && (before.id !== job.id || (["queued", "running"].includes(before.status) &&
        ["done", "failed"].includes(job.status)));
    })) snapshot.refresh();
  }, [watched.data, detail, snapshot.refresh]);

  useEffect(() => {
    if (!originPending || !service.data || service.data.id !== originPending.id) return;
    const result = originReloadState(service.data.state);
    if (result === "loading") return;
    if (result === "failed") setError(service.data.state.reload_error);
    else if (service.data.state.area_id !== originPending.areaId || service.data.state.map_version !== originPending.version) {
      setError(t("editor3d.mapset.reloadMismatch"));
    }
    setOriginPending(null);
    snapshot.refresh();
  }, [originPending, service.data, snapshot.refresh, t]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const areas = JSON.parse(areaKey) as [number, number | null][];
    const cache = meshCache.current;
    let timer: ReturnType<typeof setTimeout>;
    setAssets({});

    async function load(entryId: number, versionId: number | null) {
      const update = (data: AreaAssets) => {
        if (!signal.aborted) setAssets((old) => ({ ...old, [entryId]: data }));
      };
      const empty: AreaAssets = {
        metadata: null, mesh: null, floorZ: null, pivotG: ORIGIN, rooms: EMPTY_ROOMS, objects: [], walkable: null,
      };
      let base = empty;
      try {
        const meta = await mapsetApi.assets(entryId, signal);
        // Tunggu detail yang sesuai jika publish terjadi di antara dua permintaan.
        if (signal.aborted || meta.map_version_id !== versionId) return;
        base = {
          metadata: meta, mesh: null, floorZ: meta.floor_z, pivotG: ORIGIN, rooms: meta.rooms, objects: meta.objects,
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
  }, [areaKey]);

  function select(next: MapSetSelection | null) {
    setSelection(next ?? { kind: "set" });
  }

  function chooseTool(next: MapSetTool) {
    setFirstEnd(null);
    setSameArea(false);
    setTool(tool === "link" && next === "link" ? "select" : next);
  }

  function reset(entryId: number) {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[entryId];
      return next;
    });
  }

  function changePose(entryId: number, pose: Pose4, revisionAtStart: number) {
    const entry = detail?.entries.find((row) => row.id === entryId);
    if (!canEdit || !entry || entry.is_origin || writing.current) return;
    if (![pose.tx, pose.ty, pose.tz, pose.yaw_deg].every(Number.isFinite)) {
      setError(t("editor3d.mapset.invalidPose"));
      return;
    }
    setDrafts((prev) => {
      const next = { ...prev };
      const draft = stagePoseDraft(pose, prev[entryId], revisionAtStart);
      if (entry.applied && samePose(entry.applied, draft.pose)) delete next[entryId];
      else next[entryId] = draft;
      return next;
    });
  }

  async function write(action: () => Promise<unknown>, entryId?: number, discard = false): Promise<boolean> {
    if (!canEdit || writing.current) return false;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      if (await action() === false) return false;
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
    if (drafts[entry.id] && !window.confirm(t("editor3d.mapset.discardDraft"))) return;
    void write(() => mapsetApi.revertPose(pose.id, entry.revision), entry.id, true);
  }

  function remove(entry: MapSetEntry) {
    void write(async () => {
      const ready = readyAfterRemoval(await api.versions(), entry.area_id);
      const warning = ready.length ? `\n\n${t("mapsets.readyAfterRemoval", { versions: ready.map((v) => `v${number(v)}`).join(", ") })}` : "";
      if (!window.confirm(t("editor3d.mapset.removeConfirm", { name: entry.label }) + warning)) return false;
      await mapsetApi.removeEntry(entry.id);
      reset(entry.id);
      select({ kind: "set" });
    });
  }

  function chooseVersion(entry: MapSetEntry, targetId: number) {
    void write(async () => {
      if (!entry.is_origin) {
        await mapsetApi.register(entry.id, targetId === entry.published_version?.id ? undefined : targetId);
        return;
      }
      const target = versions.data?.find((v) => v.id === targetId);
      if (!target && entry.published_version?.id !== targetId) throw new Error(t("editor3d.mapset.versionUnavailable"));
      const result = await mapsetApi.switchOrigin(entry.id, targetId, entry.revision);
      setWarning(result.warning);
      const version = target?.version ?? entry.published_version?.version;
      if (result.reload === "started" && version !== undefined) {
        setOriginPending({ entryId: entry.id, areaId: entry.area_id, id: targetId, version });
      }
    }, entry.id);
  }

  function apply(entry: MapSetEntry) {
    const proposal = entry.proposed;
    if (!proposal || !registrationMatchesProposal(entry, registration)) return;
    void write(async () => {
      const prompts: string[] = [];
      const publishedId = entry.published_version?.id ?? null;
      if (publishedId !== proposal.map_version_id) {
        const change = versionSwitch(publishedId, proposal.map_version_id, await api.versions());
        if (!change) throw new Error(t("editor3d.mapset.versionUnavailable"));
        const prior = change.from ?? entry.published_version?.version;
        prompts.push(t("editor3d.mapset.applySwitch", {
          from: prior == null ? t("editor3d.mapset.noPublished") : `v${number(prior)}`, to: number(change.to),
        }));
      }
      if (drafts[entry.id]) prompts.push(t("editor3d.mapset.discardDraft"));
      if (prompts.length && !window.confirm(prompts.join("\n\n"))) return false;
      await mapsetApi.applyPose(proposal.id, entry.revision);
    }, entry.id, true);
  }

  function registerAffected(ids: number[]) {
    void write(async () => {
      const results = await Promise.allSettled(ids.map((entryId) => mapsetApi.register(entryId)));
      const failures = results.flatMap((result) => {
        if (result.status === "fulfilled") return [];
        const err = result.reason;
        if (err instanceof ApiError && err.status === 409 && err.message === "registration is already active") return [];
        return [(err as Error).message];
      });
      if (failures.length) {
        snapshot.refresh();
        throw new Error(failures.join("\n"));
      }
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
      locked: entry.is_origin, revision: entry.revision, rooms: asset?.rooms ?? EMPTY_ROOMS, objects: asset?.objects,
      walkable: asset?.walkable, floorZ: asset?.floorZ, pivotG: asset?.pivotG ?? ORIGIN,
    };
  });
  const missing = new Set(detail.entries.filter((entry) => {
    const asset = assets[entry.id];
    return !!asset && (asset.meshError || memberMeshState(asset.metadata) === "missing");
  }).map((entry) => entry.id));
  const registration = watched.data?.find((record) => record.entryId === selected?.id)?.job ?? null;
  const affected = affectedEntries(detail.entries);
  const links = snapshot.data?.links ?? [];
  const activeLink = selection?.kind === "link" ? links.find((link) => link.id === selection.linkId) : undefined;
  const grids = new Map(detail.entries.map((entry) => [entry.area_id, assets[entry.id]?.walkable ?? null]));
  const problems = linkProblems(links, grids).flatMap((problem) => {
    const link = links.find((row) => row.id === problem.link_id);
    if (!link || !detail.entries.some((entry) => entry.area_id === link[problem.end].area_id && assets[entry.id])) return [];
    return [{ ...problem, name: link.name }];
  });
  const stale = detail.entries.flatMap((entry) => {
    const { reason } = entryStatus(entry, false);
    return reason ? [{ entry, reason }] : [];
  });

  function pickLink(entryId: number, pointM: Vec3) {
    if (!canEdit || tool !== "link" || writing.current) return;
    const member = members.find((m) => m.entryId === entryId);
    if (!member) return;
    const endpoint = endpointFromM(pointM, member.areaId, member.pose);
    if (!firstEnd || !grids.has(firstEnd.area_id)) {
      setFirstEnd(endpoint);
      setSameArea(false);
      select({ kind: "entry", entryId });
      return;
    }
    if (firstEnd.area_id === endpoint.area_id) {
      setSameArea(true);
      return;
    }
    setSameArea(false);
    void write(async () => {
      const link = await mapsetApi.addLink(id, {
        name: t("editor3d.mapset.defaultLink", { number: number(links.length + 1) }),
        kind: "stairs", a: firstEnd, b: endpoint, bidirectional: true, cost_factor: 1,
      });
      select({ kind: "link", linkId: link.id, end: null });
      setFirstEnd(null);
      setTool("select");
    });
  }

  function moveEnd(linkId: number, end: "a" | "b", pointM: Vec3) {
    const endpoint = links.find((link) => link.id === linkId)?.[end];
    const member = members.find((m) => m.areaId === endpoint?.area_id);
    if (!endpoint || !member) return;
    const { x, y, z } = endpointFromM(pointM, endpoint.area_id, member.pose);
    void write(() => mapsetApi.editLink(linkId, { [end]: { x, y, z } }));
  }

  function removeLink(link: NavLinkData) {
    if (!window.confirm(t("editor3d.mapset.removeLinkConfirm", { name: link.name }))) return;
    void write(async () => {
      await mapsetApi.removeLink(link.id);
      select({ kind: "set" });
    });
  }

  const building = buildings.data?.find((b) => b.id === detail.building_id);
  const availableAreas = building?.area_ids.filter((area) => !detail.entries.some((entry) => entry.area_id === area) &&
    versions.data?.some((version) => version.area_id === area && version.status === "published")) ?? [];

  return <EditorWorkspace onBack={onBack}
    top={<>
      <Button size="sm" variant="outline" onClick={onBack}>{t("editor3d.mapset.back")}</Button>
      <strong className="truncate">{detail.name}</strong>
      {canEdit && <div className="flex gap-1">{poseTools.map(({ tool: mode, icon, label }) =>
        <IconButton key={mode} icon={icon} label={t(label)} primary={tool === mode} aria-pressed={tool === mode} onClick={() => chooseTool(mode)} />)}</div>}
      <Button variant={tint ? "default" : "ghost"} size="sm" aria-pressed={tint}
        onClick={() => setTint(!tint)}>{t("editor3d.mapset.tint")}</Button>
      {!canEdit && <Chip tone="idle">{t("editor3d.mapset.readOnly")}</Chip>}
    </>}
    left={<MapSetHierarchy detail={detail} links={links} selection={selection} hidden={hidden}
      isolated={isolated} missingMeshes={missing} onSelect={select} onToggle={toggle}
      onIsolate={(entryId) => setIsolated((old) => old === entryId ? null : entryId)} />}
    viewport={<MapSetViewport members={members} links={links} frames={registration?.summary.frames ?? null} selected={selection} tint={tint}
      tool={tool} canEdit={canEdit && !busy} onSelect={select} onPoseChange={(entryId, pose, _done, revision) => changePose(entryId, pose, revision)} onLinkEndMove={moveEnd} onPick={pickLink} />}
    right={activeLink ? <LinkInspector key={activeLink.id} link={activeLink} canEdit={canEdit} busy={busy}
      selectedEnd={selection?.kind === "link" ? selection.end : null}
      onFocus={(end) => select({ kind: "link", linkId: activeLink.id, end })}
      onEdit={(fields) => void write(() => mapsetApi.editLink(activeLink.id, fields))}
      onRemove={() => removeLink(activeLink)} /> :
      <MapSetInspector key={selected?.id ?? "set"} detail={detail} entry={selected}
      pose={selected ? drafts[selected.id]?.pose ?? selected.applied ?? IDENTITY : IDENTITY}
      pivotG={selected ? assets[selected.id]?.pivotG ?? ORIGIN : ORIGIN}
      dirty={!!selected && drafts[selected.id] !== undefined}
      availableAreas={availableAreas} canEdit={canEdit} busy={busy} originLoading={originPending?.entryId === selected?.id && !!originPending}
      actions={canEdit && (selected ? <VersionActions key={selected.id} entry={selected} versions={versions.data ?? []}
        disabled={busy || originPending?.entryId === selected.id} onChoose={(target) => chooseVersion(selected, target)} /> :
        <Button size="sm" variant="outline" className="mt-2" disabled={busy || affected.length === 0} onClick={() => registerAffected(affected)}>
          {t("editor3d.mapset.registerAffected", { count: number(affected.length) })}
        </Button>)}
      onChange={(pose, revision) => { if (selected) changePose(selected.id, pose, revision); }}
      onReset={() => { if (selected) reset(selected.id); }}
      onSave={() => { if (selected) save(selected); }}
      onRename={(label) => { if (selected) void write(() => mapsetApi.renameEntry(selected.id, label)); }}
      onRemove={() => { if (selected) remove(selected); }}
      onRevert={(pose) => { if (selected) revert(selected, pose); }}
      onAdd={(area_id, label) => write(async () => {
        const entry = await mapsetApi.addEntry(id, { area_id, label });
        select({ kind: "entry", entryId: entry.id });
      })} />}
    bottom={<MapSetBottom count={problems.length + stale.length}
      registration={<RegistrationPanel entry={selected} registration={registration} error={watched.error}
        canApply={canEdit && !busy && !!selected && !["queued", "running"].includes(selected.registration?.status ?? "")}
        onApply={() => { if (selected) apply(selected); }} />}
      problems={problems.length || stale.length ? <ul>
        {problems.map(({ link_id, end, reason, name }) => <li className="editor-problem" key={`${link_id}:${end}`}>
          <span className="editor-problem-dot" data-level="warning" aria-hidden="true" />
          <span>{t(reason === "off_walkable" ? "editor3d.mapset.offWalkable" : "editor3d.mapset.noWalkable",
            { name, end: end.toUpperCase(), distance: number(LINK_SNAP_M, 1) })}</span>
          <Button size="sm" variant="ghost" onClick={() => select({ kind: "link", linkId: link_id, end })}>
            <Crosshair aria-hidden="true" />{t("editor3d.ui.focusProblem")}
          </Button>
        </li>)}
        {stale.map(({ entry, reason }) => <li key={entry.id} className="editor-problem">
          <span className="editor-problem-dot" data-level="warning" aria-hidden="true" />
          <span>{entry.label} · {t(reason)}</span>
          <Button size="sm" variant="ghost" onClick={() => select({ kind: "entry", entryId: entry.id })}>
            <Crosshair aria-hidden="true" />{t("editor3d.ui.focusProblem")}
          </Button>
        </li>)}
      </ul> : <p className="text-muted-foreground">{t("editor3d.ui.noProblems")}</p>} />}
    status={<>
      {(error || snapshot.error || service.error) && <p role="alert" className="error whitespace-pre-line">{error || snapshot.error || service.error}</p>}
      {originPending && <Chip tone="warn">{t("editor3d.mapset.originLoading")}</Chip>}
      {warning && <p role="status">{warning}</p>}
      {tool === "link" && <p role="status">{t(sameArea ? "editor3d.mapset.linkSame" : firstEnd ? "editor3d.mapset.linkSecond" : "editor3d.mapset.linkFirst")}</p>}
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
