"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardPaste, Copy, Milestone, Move, MousePointer2, RotateCw, Scissors, Undo2, Redo2 } from "lucide-react";
import { MapPinPlus, Scaling, CopyPlus, Trash2 } from "lucide-react";
import { AddObjectMenu } from "@/components/editor3d/AddObjectMenu";
import { Inspector } from "@/components/editor3d/Inspector";
import { PoiInspector, useItems } from "./PoiInspector";
import { put } from "@/lib/mapset/content";
import { Button } from "@/components/ui/button";
import { EditorFrame, EditorWorkspace } from "@/components/editor3d/EditorWorkspace";
import { Chip } from "@/components/editor3d/ui/Chip";
import { IconButton } from "@/components/editor3d/ui/IconButton";
import { SetupPanel } from "./SetupPanel";
import { FloorSwitcher } from "./FloorSwitcher";
import { ContentHierarchy } from "./ContentHierarchy";
import { useMapSetContent } from "./useMapSetContent";
import { useFloorBake } from "./useFloorBake";
import { memberCutFloorZ } from "@/lib/mapset/floorBake";
import { cellOn, decodeBits } from "@/lib/walkable";
import { api, mapsetContentApi, ApiError, mapsetApi, type MapSetEntry, type MapSetPose, type StairSurvey } from "@/lib/api";
import { afterPaste, clipboardStorage, readClipboard, replaceClipboard, writeClipboard, type ClipboardItem } from "@/lib/editorClipboard";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { applyPose, inversePose, IDENTITY, samePose, stagePoseDraft, type Pose4, type PoseDraft, type Vec3 } from "@/lib/mapset/pose";
import { movePoint, newConnector, resolvePoints, touches, type Connector, type ConnectorPoint } from "@/lib/mapset/connector";
import {
  matchingConnector, shouldPollSurveyFast, surveyActions, surveyConnector, surveyJustFinished,
  surveyPreviewHeights, validFloorChoice,
} from "@/lib/mapset/stairSurvey";
import { affectedEntries, aloneOnFloor, canSavePose, isStaleRevision, memberColor, memberMeshState, originReloadState, readyAfterRemoval, registrationMatchesProposal, versionSwitch } from "@/lib/mapset/status";
import { usePoll } from "@/lib/usePoll";
import { Issues, Publishing, useCheck } from "./PublishContentDialog";
import { decodeWalkable } from "@/lib/navcore/route";
import { draftConnectors, draftRoute } from "@/lib/mapset/routeTest";
import { MapSetRoutePanel } from "./MapSetRoutePanel";
import { useMemberAssets } from "./useMemberAssets";
import { ConnectorInspector } from "./ConnectorInspector";
import { MapSetBottom } from "./MapSetBottom";
import { MapSetHierarchy } from "./MapSetHierarchy";
import { MemberPhoto, MapSetInspector } from "./MapSetInspector";
import { MapSetViewport, type MapSetSelection, type MapSetTool, type MemberView } from "./MapSetViewport";
import { RegistrationPanel, VersionActions } from "./RegistrationPanel";
import { StairSurveyPanel } from "./StairSurveyPanel";

const ORIGIN: Vec3 = [0, 0, 0];
const poseTools = [
  { tool: "select", icon: MousePointer2, label: "editor3d.mapset.select", key: "Q" },
  { tool: "move", icon: Move, label: "editor3d.mapset.move", key: "W" },
  { tool: "rotate", icon: RotateCw, label: "editor3d.mapset.rotate", key: "E" },
  { tool: "scale", icon: Scaling, label: "editor3d.ui.scale", key: "R" },
  { tool: "connector", icon: Milestone, label: "editor3d.mapset.addConnector", key: undefined },
] as const;

export function MapSetEditor({ id, initialFloor, onBack }: { id: number; initialFloor?: string | null; onBack(): void }) {
  const t = useT();
  const number = useFormatNumber();
  const { data: me } = usePoll(api.me, 60000);
  const canEdit = !!me?.is_admin;
  const buildings = usePoll(api.buildings, 30000);
  const versions = usePoll(api.versions, 15000);
  const snapshot = usePoll(() => mapsetApi.get(id), 30000, [id]);
  const detail = snapshot.data;
  const draft = useMapSetContent(id);
  const { data } = draft;
  const [chosen, setChosen] = useState(initialFloor);
  const [ghosts, setGhosts] = useState(false);
  const floors = useMemo(() => [...(data?.floors ?? [])].sort((a, b) => a.order_index - b.order_index), [data?.floors]);
  const active = floors.find(f => f.id === chosen) ?? floors[0];
  const floorId = active?.id ?? "";
  useEffect(() => {
    if (floorId) window.history.replaceState(null, "", `/mapset/?id=${id}&floor=${floorId}`);
  }, [floorId, id]);
  const [focus, setFocus] = useState<Vec3>();
  const [photo, setPhoto] = useState<[number, number]>();
  const [start, setStart] = useState<Vec3>();
  const [target, setTarget] = useState("");
  const [tested, setTested] = useState(false);
  const [selection, setSelection] = useState<MapSetSelection | null>({ kind: "set" });
  const [tool, setTool] = useState<MapSetTool>("select");
  const [firstEnd, setFirstEnd] = useState<ConnectorPoint | null>(null);
  const [connectorKind, setConnectorKind] = useState<Connector["kind"]>("stairs");
  const [surveyOpen, setSurveyOpen] = useState(false);
  const [surveyUpper, setSurveyUpper] = useState("");
  const [surveyLower, setSurveyLower] = useState("");
  const [surveyJobIds, setSurveyJobIds] = useState<number[]>([]);
  const [surveySubmitting, setSurveySubmitting] = useState(false);
  const [surveySubmitError, setSurveySubmitError] = useState<string | null>(null);
  const [pendingSurveyId, setPendingSurveyId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<number, PoseDraft>>>({});
  const hasDrafts = Object.keys(drafts).length > 0;

  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [clipboardStatus, setClipboardStatus] = useState<TranslationKey>();
  const flying = useRef(false);
  const [originPending, setOriginPending] = useState<{ entryId: number; areaId: string; id: number; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stairGuidanceBusy, setStairGuidanceBusy] = useState(false);
  const writing = useRef(false);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [isolated, setIsolated] = useState<number | null>(null);
  const [tint, setTint] = useState(false);
  const inputs = useMemo(() => (data?.members ?? []).map(m => {
    const pose = drafts[m.entry_id]?.pose;
    if (!pose || !m.pose) return m;
    return { ...m, pose, floor_z: m.floor_z === null ? null : m.floor_z + (pose.tz - m.pose.tz) };
  }), [data?.members, drafts]);
  const floorIds = useMemo(() => floors.map(f => f.id), [floors]);
  const bake = useFloorBake({ floorId, floorIds, members: inputs, objects: data?.objects ?? [], params: data?.params });
  const review = useCheck(id, data, bake.all, canEdit && !hasDrafts && draft.saveState === "saved", draft.reload);
  const goal = data?.pois.find(p => p.id === target);
  const heights = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of floors) {
      const z = bake.all[f.id]?.result?.floorZ ?? inputs.find(m => m.floor_id === f.id && m.usable)?.floor_z ?? f.floor_z;
      if (z != null) map.set(f.id, z);
    }
    return map;
  }, [floors, bake.all, inputs]);
  const routeFloors = useMemo(() => floors.map(f => ({
    floorId: f.id,
    grid: bake.all[f.id]?.result ? decodeWalkable(bake.all[f.id].result!.grid) : null,
  })), [floors, bake.all]);
  const navConnectors = useMemo(() => draftConnectors(data?.connectors ?? [], heights), [data?.connectors, heights]);
  const floorZ = bake.result?.floorZ ?? inputs.find(m => m.floor_id === floorId && m.usable)?.floor_z ?? active?.floor_z ?? 0;
  const result = useMemo(() => tested && start && goal
    ? draftRoute(routeFloors, navConnectors, floorZ, floorId, [start[0], start[1]], goal) : null,
    [routeFloors, navConnectors, floorZ, floorId, start, goal, tested]);
  const walkable = useMemo(() => bake.result && ({
    grid: bake.result.grid, bits: decodeBits(bake.result.grid.bits),
    top: Math.max(...bake.result.members.map(m => m.floorZ)),
  }), [bake.result]);
  const objects = useMemo(() => data?.objects.filter(o => o.floor_id === floorId) ?? [], [data?.objects, floorId]);
  const pois = useMemo(() => data?.pois.filter(p => p.floor_id === floorId) ?? [], [data?.pois, floorId]);
  const connector = selection?.kind === "connector" ? data?.connectors.find(c => c.id === selection.id) : undefined;
  const upperFloorId = validFloorChoice(surveyUpper, floors);
  const lowerFloorId = validFloorChoice(surveyLower, floors);
  const stairScans = usePoll(() => mapsetApi.stairScans(id), 30000, [id, surveyOpen], { enabled: surveyOpen });
  const [pollFast, setPollFast] = useState(false);
  const latestSurvey = usePoll(() => mapsetApi.latestStairSurvey(id), pollFast ? 2000 : 30000, [id, surveyOpen], { enabled: surveyOpen });
  const survey = latestSurvey.data ?? null;
  const nextPollFast = shouldPollSurveyFast(survey, pendingSurveyId);
  useEffect(() => {
    setPollFast(nextPollFast);
    if (pendingSurveyId !== null && survey?.id === pendingSurveyId) setPendingSurveyId(null);
  }, [nextPollFast, pendingSurveyId, survey?.id]);
  const prevSurvey = useRef<{ id: number; status: StairSurvey["status"] } | null>(null);
  useEffect(() => {
    if (!survey) return;
    if (surveyJustFinished(prevSurvey.current, survey)) {
      snapshot.refresh();
      void draft.reload();
    }
    prevSurvey.current = { id: survey.id, status: survey.status };
  }, [survey, snapshot.refresh, draft.reload]);
  const surveyState = useMemo(() => survey && detail ? surveyActions(survey, detail.entries) : { pose: false, shape: false }, [survey, detail]);
  const surveyPoseEntry = surveyOpen && survey?.status === "done" && surveyState.pose &&
    survey.summary.entry_id != null && survey.summary.pose
    ? { entryId: survey.summary.entry_id, pose: survey.summary.pose } : null;
  const surveyPreview = useMemo(() => {
    if (!surveyOpen || survey?.status !== "done") return null;
    const trace = survey.summary.trace ?? [];
    const pts = survey.summary.connector
      ? resolvePoints({ id: "preview", name: "", kind: "stairs", points: survey.summary.connector }, surveyPreviewHeights(survey, heights))
      : null;
    if (!pts && !trace.length) return null;
    return { points: pts, trace };
  }, [surveyOpen, survey, heights]);
  const visible = inputs.filter(m => m.floor_id && (ghosts || m.floor_id === floorId ||
    m.floor_id === firstEnd?.floor_id || (connector && touches(connector, m.floor_id)) ||
    (surveyOpen && survey?.status === "done" && (m.floor_id === survey.upper_floor_id || m.floor_id === survey.lower_floor_id || m.entry_id === surveyPoseEntry?.entryId))));
  const { assets } = useMemberAssets(visible.map(m => ({
    id: m.entry_id, versionId: detail?.entries.find(e => e.id === m.entry_id)?.published_version?.id ?? null,
  })));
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

  const items = useItems(floorId, floorZ, pois, objects, selection, canEdit && !busy, draft.edit, select);
  const { item, object, poi, pending } = items;
  const editing = pending ?? poi;
  const continuing = useRef(false);
  function duplicate() {
    if (item) items.paste({ item, z: floorZ });
  }
  useEffect(() => {
    items.setPending(null);
    if (!continuing.current) setTool("select");
    continuing.current = false;
    flying.current = false;
  }, [floorId]);

  function switchFloor(next: string) {
    if (tool === "connector" && firstEnd && next !== floorId) continuing.current = true;
    else chooseTool("select");
    setSelection({ kind: "set" });
    setFocus(undefined);
    setIsolated(null);
    setChosen(next);
  }

  useEffect(() => {
    if (!draft.error) return;
    items.setPending(null); setTool("select"); setSelection({ kind: "set" }); setFirstEnd(null);
  }, [draft.error]);

  function select(next: MapSetSelection | null) {
    items.setPending(null);
    if (tool === "connector" || tool === "room" || tool === "object" || tool === "photo" || (tool === "route" && next)) chooseTool("select");
    if (next && next.kind !== "set") setSurveyOpen(false);
    setSelection(next ?? { kind: "set" });
  }

  function chooseTool(next: MapSetTool) {
    items.setPending(null);
    if (next === "object" || next === "room" || next === "connector") setSelection({ kind: "set" });
    if (next === "route" || next === "room" || next === "object" || next === "photo") setSurveyOpen(false);
    setFirstEnd(null);
    setStart(undefined);
    setTarget("");
    setTested(false);
    setTool(tool === next && (tool === "connector" || tool === "route" || tool === "room") ? "select" : next);
  }

  function reset(entryId: number) {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[entryId];
      return next;
    });
  }

  function changePose(entryId: number, pose: Pose4, revisionAtStart: number, keepUnchanged = false) {
    const entry = detail?.entries.find((row) => row.id === entryId);
    if (!canEdit || !entry || entry.is_origin || writing.current) return;
    if (![pose.tx, pose.ty, pose.tz, pose.yaw_deg].every(Number.isFinite)) {
      setError(t("editor3d.mapset.invalidPose"));
      return;
    }
    setDrafts((prev) => {
      const next = { ...prev };
      const draft = stagePoseDraft(pose, prev[entryId], revisionAtStart);
      if (!keepUnchanged && entry.applied && samePose(entry.applied, draft.pose)) delete next[entryId];
      else next[entryId] = draft;
      return next;
    });
  }

  async function write(action: () => Promise<unknown>, entryId?: number, discard = false): Promise<boolean> {
    if (!canEdit || writing.current || draft.saveState !== "saved") return false;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      if (await action() === false) return false;
      if (discard && entryId !== undefined) reset(entryId);
      snapshot.refresh();
      await draft.reload();
      return true;
    } catch (err) {
      if (isStaleRevision(err) && entryId !== undefined) {
        const lostDraft = drafts[entryId] !== undefined;
        reset(entryId);
        snapshot.refresh();
        setError(t(lostDraft ? "editor3d.mapset.staleRevision" : "editor3d.mapset.staleReload"));
        await draft.reload();
      } else if (err instanceof ApiError && err.status === 409) await draft.reload(err);
      else setError((err as Error).message);
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function changeStairGuidance(mode: "text" | "arrows") {
    if (!canEdit || stairGuidanceBusy) return;
    setStairGuidanceBusy(true);
    setError(null);
    try {
      const res = await mapsetContentApi.setStairGuidance(id, mode);
      draft.setStairGuidance(res.stair_guidance);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setStairGuidanceBusy(false);
    }
  }

  function save(entry: MapSetEntry) {
    const draft = drafts[entry.id];
    if (!detail || !canSavePose(entry, !!draft, aloneOnFloor(entry, detail.entries))) return;
    const pose = draft?.pose ?? entry.applied;
    if (!pose) return;
    const { tx, ty, tz, yaw_deg } = pose;
    void write(() => mapsetApi.savePose(entry.id, { tx, ty, tz, yaw_deg }, draft?.revision ?? entry.revision), entry.id, true);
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

  useEffect(() => {
    if (!detail || !data?.managed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="alertdialog"]')) return;
      if (event.key === "Escape") {
        chooseTool("select");
        return;
      }
      if ((event.key === "[" || event.key === "]") && !(event.target instanceof HTMLElement && event.target.closest("input, textarea, select"))) {
        const next = floors[floors.indexOf(active) + (event.key === "[" ? -1 : 1)];
        if (next) switchFloor(next.id);
        return;
      }
      if (!canEdit || busy || flying.current || event.repeat || event.defaultPrevented || event.altKey ||
          (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]"))) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey) return;
        if (key === "z" && draft.canUndo) draft.undo();
        else if (key === "y" && draft.canRedo) draft.redo();
        else if ((key === "c" || key === "x") && (selected || item)) copySelection(key === "x");
        else if (key === "d" && item) duplicate();
        else if (key === "v") pasteSelection();
        else return;
      } else if (key === "q" || key === "escape") {
        chooseTool("select");
        if (selection?.kind === "connector") select({ ...selection, index: null });
      } else if (key === "w") chooseTool("move");
      else if (key === "e" && !poi) chooseTool("rotate");
      else if (key === "r" && object) chooseTool("scale");
      else if (key === "delete" && item) items.remove();
      else if (key === "f" && item) setFocus("center" in item ? [...item.center] : [item.x, item.y, floorZ]);
      else if (key === "delete" && connector) removeConnector(connector);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!detail || !data) return <EditorFrame>
    <div className="editor-empty">
      {draft.error ? <><p role="alert">{draft.error.message}</p><Button onClick={() => void draft.reload()}>{t("editor3d.mapset.retry")}</Button></> :
        snapshot.error ? <p role="alert" className="error">{snapshot.error}</p> : <p role="status">{t("generic.loading")}</p>}
      <Button variant="outline" size="sm" onClick={onBack}>{t("editor3d.mapset.back")}</Button>
    </div>
  </EditorFrame>;

  if (!data.managed) return <SetupPanel data={data} canEdit={canEdit && !busy} onBack={onBack}
    error={draft.error?.message ?? error ?? undefined} onSetup={rows => void write(async () => {
      const response = await mapsetContentApi.setup(id, data.revision, rows);
      const reports = Object.values(response.import);
      setWarning(t("editor3d.mapset.importSummary", {
        merged: reports.flatMap(r => r.merged).join(", ") || "0",
        renamed: reports.flatMap(r => r.renamed.map(n => n.from + " → " + n.to)).join(", ") || "0",
        skipped: reports.flatMap(r => r.skipped.map(s => s.name)).join(", ") || "0",
      }));
    })} />;
  const members: MemberView[] = detail.entries.filter(e => visible.some(m => m.entry_id === e.id)).map((entry, index) => {
    const asset = assets[entry.id], mem = visible.find(m => m.entry_id === entry.id);
    const previewPose = surveyPoseEntry?.entryId === entry.id ? surveyPoseEntry.pose : null;
    const pose = previewPose ?? drafts[entry.id]?.pose ?? entry.applied ?? IDENTITY;
    const ghost = !!previewPose || mem?.floor_id !== floorId;
    return {
      entryId: entry.id, areaId: entry.area_id, mesh: asset?.mesh ?? null, pose,
      color: previewPose ? "#facc15" : memberColor(index), visible: isolated === null ? !hidden.has(entry.id) : isolated === entry.id,
      locked: entry.is_origin, revision: entry.revision, ghost,
      floorZ: asset?.floorZ, cutFloorZ: memberCutFloorZ(asset?.metadata?.floor_z, entry.id, mem?.floor_id, previewPose?.tz ?? mem?.pose?.tz ?? pose.tz, bake.all), pivotG: asset?.pivotG ?? ORIGIN,
    };
  });
  const missing = new Set(detail.entries.filter((entry) => {
    const asset = assets[entry.id];
    return !!asset && (asset.meshError || memberMeshState(asset.metadata) === "missing");
  }).map((entry) => entry.id));
  const registration = watched.data?.find((record) => record.entryId === selected?.id)?.job ?? null;
  const affected = affectedEntries(detail.entries);
  const count = review.issues.length;
  const incomplete = Object.values(bake.all).some(b => b.error || b.result?.skipped.length);

  function assign(entry_id: number, floor_id: string | null) {
    void write(async () => {
      await mapsetContentApi.ops(id, data!.revision, [{ op: "assign", entry_id, floor_id, import_content: !!floor_id }]);
      if (floor_id) switchFloor(floor_id);
    });
  }

  function pickPoint(_entryId: number, pointM: Vec3) {
    if (tool === "room" || tool === "object") {
      items.place(pointM, tool === "room");
      return;
    }
    if (tool === "photo" && selected) {
      const [x, y] = applyPose(inversePose(drafts[selected.id]?.pose ?? selected.applied ?? IDENTITY), pointM);
      setPhoto([x, y]);
      return;
    }
    if (tool === "route") {
      setStart(pointM);
      setTarget("");
      setTested(false);
      return;
    }
    if (!canEdit || tool !== "connector" || writing.current || !walkable || !data) return;
    const { origin, cell_m, width, height } = walkable.grid;
    const [x, y] = pointM;
    const col = Math.floor((x - origin[0]) / cell_m), row = Math.floor((y - origin[1]) / cell_m);
    if (col < 0 || row < 0 || col >= width || row >= height || !cellOn(walkable.bits, row * width + col)) return;
    const stop = { floor_id: floorId, x, y, z: null };
    if (!firstEnd) { setFirstEnd(stop); return; }
    if (firstEnd.floor_id === floorId || !floors.some(f => f.id === firstEnd.floor_id)) return;
    const label = t(`editor3d.mapset.${connectorKind}`);
    let n = 1;
    while (data.connectors.some(c => c.name === `${label} ${n}`)) n++;
    const c = newConnector(crypto.randomUUID(), `${label} ${n}`, connectorKind, firstEnd, stop, heights);
    saveConnector(c, null);
  }

  function saveConnector(c: Connector, index: number | null) {
    if (!canEdit || busy || writing.current) return;
    draft.edit([put("connector", c)], c.name);
    select({ kind: "connector", id: c.id, index });
  }

  function removeConnector(c: Connector) {
    if (!canEdit || busy || !window.confirm(t("editor3d.mapset.removeLinkConfirm", { name: c.name }))) return;
    draft.edit([{ op: "delete", kind: "connector", id: c.id }], c.name);
    select(null);
  }

  async function startSurvey() {
    if (!canEdit || busy || surveySubmitting) return;
    setSurveySubmitting(true);
    setSurveySubmitError(null);
    try {
      const created = await mapsetApi.createStairSurvey(id, {
        upper_floor_id: upperFloorId, lower_floor_id: lowerFloorId, job_ids: surveyJobIds,
      });
      setPendingSurveyId(created.id);
      latestSurvey.refresh();
    } catch (err) {
      setSurveySubmitError((err as Error).message);
    } finally {
      setSurveySubmitting(false);
    }
  }

  function applySurveyPose(row: StairSurvey) {
    if (!detail || row.result_pose_id === null) return;
    const entry = (row.summary.entry_id != null ? detail.entries.find(e => e.id === row.summary.entry_id) : undefined)
      ?? detail.entries.find(e => e.proposed?.id === row.result_pose_id);
    if (!entry) return;
    void write(async () => {
      if (drafts[entry.id] && !window.confirm(t("editor3d.mapset.discardDraft"))) return false;
      await mapsetApi.applyPose(row.result_pose_id!, entry.revision);
    }, entry.id, true);
  }

  function applySurveyShape(row: StairSurvey) {
    if (!canEdit || busy || writing.current || !data || !row.summary.connector?.length) return;
    const existing = matchingConnector(row.summary.connector, data.connectors);
    const label = t("editor3d.mapset.stairs");
    let n = 1;
    while (data.connectors.some(c => c.name === `${label} ${n}`)) n++;
    const next = surveyConnector(row.summary.connector, existing, { id: crypto.randomUUID(), name: `${label} ${n}` });
    setSurveyOpen(false);
    saveConnector(next, null);
  }

  function focusProblem(key: string, point: Vec3, connectorId?: string) {
    if (key !== floorId) switchFloor(key);
    if (connectorId) select({ kind: "connector", id: connectorId, index: null });
    setFocus([...point]);
  }

  function copySelection(cut = false) {
    if (!canEdit || busy || writing.current) return;
    items.clipboard.current = item ? { item, z: floorZ } : null;
    if (item) {
      if (cut) items.remove();
      setClipboardStatus("editor3d.clipboard.copied");
      return;
    }
    let copied: ClipboardItem;
    if (selected) {
      if (cut) {
        setClipboardStatus("editor3d.clipboard.cannotCutMember");
        return;
      }
      const pose = drafts[selected.id]?.pose ?? selected.applied ?? IDENTITY;
      const { tx, ty, tz, yaw_deg } = pose;
      copied = { v: 1, kind: "pose", map_set_id: id, entry_id: selected.id, cut: false, pose: { tx, ty, tz, yaw_deg } };
    } else return;

    if (!writeClipboard(clipboardStorage, copied)) {
      setClipboardStatus("editor3d.clipboard.unavailable");
      return;
    }
    setClipboardStatus("editor3d.clipboard.copied");
  }

  function pasteSelection() {
    if (!canEdit || busy || writing.current || !detail) return;
    if (items.clipboard.current) { items.paste(); return; }
    const item = readClipboard(clipboardStorage);
    if (!item) {
      setClipboardStatus("editor3d.clipboard.empty");
    } else if (item.kind === "pose") {
      if (!selected) setClipboardStatus("editor3d.clipboard.selectMember");
      else if (selected.is_origin) setClipboardStatus("editor3d.clipboard.originLocked");
      else {
        setClipboardStatus(undefined);
        changePose(selected.id, item.pose, selected.revision, true);
        replaceClipboard(clipboardStorage, item, afterPaste(item));
      }
    } else setClipboardStatus("editor3d.clipboard.wrongEditor");
  }

  const building = buildings.data?.find((b) => b.id === detail.building_id);
  const availableAreas = building?.area_ids.filter((area) => !detail.entries.some((entry) => entry.area_id === area) &&
    versions.data?.some((version) => version.area_id === area && version.status === "published")) ?? [];

  return <EditorWorkspace onBack={onBack}
    top={<>
      <Button size="sm" variant="outline" onClick={onBack}>{t("editor3d.mapset.back")}</Button>
      <strong className="truncate">{detail.name}</strong>
      {canEdit && <>
        <div className="flex gap-1">{poseTools.map(({ tool: mode, icon, label, key }) =>
          <IconButton key={mode} icon={icon} label={t(label)} primary={tool === mode} aria-pressed={tool === mode}
            aria-keyshortcuts={key} disabled={busy} onClick={() => chooseTool(mode)} />)}</div>
        <div className="flex gap-1">
          <IconButton icon={MapPinPlus} label={t("editor3d.addRoom")} text={t("editor3d.addRoom")}
            primary={tool === "room"} disabled={busy} onClick={() => chooseTool("room")} />
          <AddObjectMenu disabled={busy} preset={tool === "object" ? items.preset : null}
            onChoose={preset => { items.setPreset(preset); chooseTool("object"); }} />
          {item && <>
            <IconButton icon={CopyPlus} label={t("editor3d.ui.duplicate")} disabled={busy} onClick={duplicate} />
            <IconButton icon={Trash2} label={t("editor3d.delete")} disabled={busy} onClick={items.remove} />
          </>}
          <IconButton icon={Undo2} label={t("editor3d.ui.undo")} disabled={busy || !draft.canUndo} onClick={draft.undo} />
          <IconButton icon={Redo2} label={t("editor3d.ui.redo")} disabled={busy || !draft.canRedo} onClick={draft.redo} />
          <IconButton icon={Copy} label={t("editor3d.clipboard.copy")} aria-keyshortcuts="Control+C Meta+C"
            disabled={busy || !(selected || item)} onClick={() => copySelection()} />
          <IconButton icon={Scissors} label={t("editor3d.clipboard.cut")} aria-keyshortcuts="Control+X Meta+X"
            disabled={busy || !(selected || item)} onClick={() => copySelection(true)} />
          <IconButton icon={ClipboardPaste} label={t("editor3d.clipboard.paste")} aria-keyshortcuts="Control+V Meta+V"
            disabled={busy} onClick={pasteSelection} />
        </div>
      </>}
      <Button size="sm" variant={tool === "route" ? "default" : "ghost"} aria-pressed={tool === "route"}
        onClick={() => chooseTool("route")}>{t("editor3d.ui.route")}</Button>
      <Button variant={tint ? "default" : "ghost"} size="sm" aria-pressed={tint}
        onClick={() => setTint(!tint)}>{t("editor3d.mapset.tint")}</Button>
      {canEdit && <Publishing id={id} data={data} review={review} busy={busy || hasDrafts || draft.saveState !== "saved"}
        write={write} notify={setWarning} focus={focusProblem} />}
      {!canEdit && <Chip tone="idle">{t("editor3d.mapset.readOnly")}</Chip>}
    </>}
    left={<ContentHierarchy data={data} floorId={floorId} canEdit={canEdit && !busy && draft.saveState === "saved"}
      selection={selection} onSelect={(s, f) => { if (f !== floorId) switchFloor(f); select(s); }} onAssign={assign}>
      <MapSetHierarchy detail={{ ...detail, entries: detail.entries.filter(e => members.some(m => m.entryId === e.id && !m.ghost)) }}
        selection={selection} hidden={hidden}
      isolated={isolated} missingMeshes={missing} onSelect={select} onToggle={toggle}
        onIsolate={(entryId) => setIsolated((old) => old === entryId ? null : entryId)} />
    </ContentHierarchy>}
    viewport={<>
      <FloorSwitcher data={data} floors={floors} active={floorId}
        issues={review.marked}
        canEdit={canEdit && !busy} ghosts={ghosts} onGhosts={setGhosts} onSelect={switchFloor} edit={draft.edit} />
      <MapSetViewport key={floorId} members={members} focus={focus} floorZ={floorZ} walkable={walkable} pois={pois} objects={objects}
        route={tool === "route" && start ? {
          start,
          points: result?.status === "ok" ? result.points : [],
          walks: result?.status === "ok" && result.legs
            ? result.legs.flatMap(l => l.kind === "walk" && l.floorId === floorId ? [l.points] : [])
            : undefined,
          rides: result?.status === "ok" && result.legs
            ? result.legs.flatMap(l => l.kind === "ride" ? [l.path] : [])
            : undefined,
          floorZ,
        } : undefined}
        connectors={data.connectors.filter(c => c === connector || touches(c, floorId))} heights={heights}
        surveyPreview={surveyPreview}
        frames={registration?.summary.frames ?? null} selected={selection} tint={tint}
      tool={tool} canEdit={canEdit && !busy} onSelect={select} onFlyingChange={(value) => { flying.current = value; }} onPoseChange={(entryId, pose, _done, revision) => changePose(entryId, pose, revision)}
        onConnectorMove={(key, index, point) => {
          if (connector?.id === key) saveConnector(movePoint(connector, index, point), index);
        }}
        onPoiMove={(key, [x, y]) => { if (poi?.id === key) items.save({ ...poi, x, y }); }}
        hiddenObjects={items.hidden} onObjectChange={items.save} onPick={pickPoint} />
    </>}
    right={surveyOpen ? <StairSurveyPanel floors={floors} entries={detail.entries} connectors={data.connectors}
      scans={stairScans.data ?? null} scansLoading={stairScans.loading} scansError={stairScans.error}
      survey={survey} surveyError={surveySubmitError ?? latestSurvey.error}
      upperFloorId={upperFloorId} lowerFloorId={lowerFloorId} jobIds={surveyJobIds}
      canEdit={canEdit} busy={busy} submitting={surveySubmitting}
      onUpperChange={setSurveyUpper} onLowerChange={setSurveyLower}
      onToggleJob={jobId => setSurveyJobIds(prev => prev.includes(jobId) ? prev.filter(x => x !== jobId) : [...prev, jobId])}
      onStart={() => void startSurvey()} onApplyPose={applySurveyPose} onApplyShape={applySurveyShape}
      onClose={() => setSurveyOpen(false)} /> :
      tool === "photo" && selected ? <MemberPhoto area={selected.area_id} point={photo} /> :
      tool === "route" ? <MapSetRoutePanel start={start} floor={floorId} floors={floors} pois={data.pois}
      target={target} result={result} onStart={key => {
        const p = pois.find(p => p.id === key);
        setStart(p && [p.x, p.y, floorZ]);
        setTested(false);
      }}
      onChange={key => { setTarget(key); setTested(false); }} onTest={() => setTested(true)} /> :
      editing ? <PoiInspector key={JSON.stringify(editing)} poi={editing} pois={data.pois} floors={floors}
        canEdit={canEdit && !busy} cancel={() => chooseTool("select")} remove={items.remove}
        save={row => {
          if (!canEdit || busy) return;
          draft.edit([put("poi", row)], row.name);
          if (row.floor_id !== floorId) switchFloor(row.floor_id);
          select({ kind: "poi", id: row.id });
        }} /> :
      object ? <Inspector key={object.id} object={{ ...object, id: 0 }} pendingRoom={null} canEdit={canEdit && !busy}
        hidden={items.hidden.has(object.id)} onToggleVisibility={items.toggle}
        onEdit={patch => items.save({ ...object, ...patch })} onDelete={items.remove}
        onMoveRoom={() => {}} onCreateRoom={() => null} onRenameRoom={() => null} onCancelRoom={() => {}} /> :
      connector && selection?.kind === "connector" ? <ConnectorInspector key={connector.id}
        connector={connector} floors={floors} heights={heights} index={selection.index} canEdit={canEdit && !busy}
        onSelect={index => select({ ...selection, index })} onEdit={saveConnector}
        onRemove={() => removeConnector(connector)} /> :
      <MapSetInspector key={selected?.id ?? "set"} detail={detail} entry={selected}
      pose={selected ? drafts[selected.id]?.pose ?? selected.applied ?? IDENTITY : IDENTITY}
      pivotG={selected ? assets[selected.id]?.pivotG ?? ORIGIN : ORIGIN}
      dirty={!!selected && drafts[selected.id] !== undefined}
      floors={floors} floorId={floorId} availableAreas={availableAreas} canEdit={canEdit} busy={busy} originLoading={originPending?.entryId === selected?.id && !!originPending}
      stairGuidance={data.stair_guidance} stairGuidanceBusy={stairGuidanceBusy}
      onStairGuidance={(mode) => void changeStairGuidance(mode)}
        actions={canEdit && (selected ? <>
          <select aria-label={t("editor3d.mapset.floor")} className="editor-field" disabled={busy || draft.saveState !== "saved"}
            value={inputs.find(m => m.entry_id === selected.id)?.floor_id ?? ""}
            onChange={e => assign(selected.id, e.target.value || null)}>
            <option value="">{t("editor3d.mapset.unplaced")}</option>
            {floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          {!selected.is_origin && aloneOnFloor(selected, detail.entries)
            ? <p>{t("editor3d.mapset.aloneOnFloor")}</p>
            : <VersionActions key={selected.id} entry={selected} versions={versions.data ?? []}
              disabled={busy || originPending?.entryId === selected.id} onChoose={(target) => chooseVersion(selected, target)} />}</> :
        <Button size="sm" variant="outline" className="mt-2" disabled={busy || affected.length === 0} onClick={() => registerAffected(affected)}>
          {t("editor3d.mapset.registerAffected", { count: number(affected.length) })}
        </Button>)}
      onChange={(pose, revision) => { if (selected) changePose(selected.id, pose, revision); }}
      onReset={() => { if (selected) reset(selected.id); }}
      onSave={() => { if (selected) save(selected); }}
      onRename={(label) => { if (selected) void write(() => mapsetApi.renameEntry(selected.id, label)); }}
      onRemove={() => { if (selected) remove(selected); }}
      onRevert={(pose) => { if (selected) revert(selected, pose); }}
      onPhoto={() => { setPhoto(undefined); chooseTool("photo"); }}
      onExit={() => {
        if (draft.saveState === "saved" && window.confirm(t("editor3d.mapset.exitConfirm", {
          floors: floors.length, pois: data.pois.length, objects: data.objects.length, publications: data.publications.length,
        }))) void write(() => mapsetContentApi.clear(id, data.revision));
      }}
      onAdd={(area_id, label, floor_id) => write(async () => {
        const entry = await mapsetApi.addEntry(id, { area_id, label, floor_id });
        select({ kind: "entry", entryId: entry.id });
      })} />}
    bottom={<MapSetBottom count={count}
      registration={<RegistrationPanel entries={detail.entries} entry={selected} registration={registration} error={watched.error}
        canApply={canEdit && !busy && !!selected && !["queued", "running"].includes(selected.registration?.status ?? "")}
        onApply={() => { if (selected) apply(selected); }} />}
      problems={<ul>
        {incomplete && <li role="alert">{t("editor3d.mapset.incomplete")}</li>}
        {review.error && <li role="alert">{t("editor3d.mapset.checkError")} · {review.error}</li>}
        {!review.check && !incomplete && !review.error && canEdit && <li>{t(hasDrafts ? "editor3d.mapset.route.unsaved_pose" : "editor3d.mapset.checking")}</li>}
        {review.check && !count && <li>{t("editor3d.ui.noProblems")}</li>}
        <Issues data={data} issues={review.issues} inputs={review.floors ?? []}
          focus={focusProblem} />
      </ul>} />}
    status={<>
      {draft.error && <button role="alert" className="error" onClick={draft.dismiss}>
        {t(draft.error.message === "map inputs changed" ? "editor3d.mapset.mapChanged" : "editor3d.mapset.saveFailed")} {draft.error.message} ×
      </button>}
      {draft.saveState === "error" && <Button size="sm" variant="outline" onClick={() => void draft.reload()}>{t("editor3d.mapset.retry")}</Button>}
      {!draft.error && <Chip tone={draft.saveState === "saved" ? "ok" : "warn"}>{t(draft.saveState === "saved" ? "editor3d.mapset.saveDone" : "editor3d.mapset.savePending")}</Chip>}
      <span>{t(draft.saveState === "saved" && !hasDrafts && !review.changed ? "editor3d.mapset.unchanged" : "editor3d.mapset.changed")}</span>
      {bake.result && <span>{number(floorZ, 2)} m · {number(bake.result.ms, 1)} ms</span>}
      {bake.status === "baking" && <span>{t("editor3d.mapset.baking")}</span>}
      {bake.error && <span role="alert">{t(bake.error === "grid too large" ? "editor3d.mapset.tooLarge" : "editor3d.mapset.bakeError")}</span>}
      {tool === "room" && <span>{t("editor3d.placeRoom")}</span>}
      {tool === "object" && <span>{t("editor3d.place", { name: t(`editor3d.preset.${items.preset}`) })}</span>}
      {clipboardStatus && <span role="status">{t(clipboardStatus)}</span>}
      {(error || snapshot.error || service.error) && <p role="alert" className="error whitespace-pre-line">{error || snapshot.error || service.error}</p>}
      {originPending && <Chip tone="warn">{t("editor3d.mapset.originLoading")}</Chip>}
      {warning && <p role="status">{warning}</p>}
      {tool === "connector" && <>
        <select aria-label={t("editor3d.mapset.linkKind")} className="editor-field" value={connectorKind}
          onChange={e => setConnectorKind(e.target.value as Connector["kind"])}>
          <option value="stairs">{t("editor3d.mapset.stairs")}</option>
          <option value="elevator">{t("editor3d.mapset.elevator")}</option>
        </select>
        <p role="status">{firstEnd ? t("editor3d.mapset.connectorSecond") :
          t("editor3d.mapset.connectorFirst", { kind: t(`editor3d.mapset.${connectorKind}`).toLowerCase() })}</p>
        <Button size="sm" variant="outline" disabled={busy}
          onClick={() => { setFirstEnd(null); setSurveyOpen(true); }}>{t("editor3d.mapset.survey.open")}</Button>
      </>}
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
