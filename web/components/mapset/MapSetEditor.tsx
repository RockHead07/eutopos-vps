"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardPaste, Copy, Crosshair, Milestone, Move, MousePointer2, RotateCw, Scissors, Undo2, Redo2, MapPinPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditorFrame, EditorWorkspace } from "@/components/editor3d/EditorWorkspace";
import { Chip } from "@/components/editor3d/ui/Chip";
import { IconButton } from "@/components/editor3d/ui/IconButton";
import { Inspector, type RoomNameError } from "@/components/editor3d/Inspector";
import { PublishRoomsDialog, type RoomBatch } from "./PublishRoomsDialog";
import { roomToG, roomToM, roomChange, hasChange } from "@/lib/mapset/rooms";
import { CommandStack, addRoomCmd, deleteRoomCmd, moveRoomCmd, renameRoomCmd, type RoomRef, type RoomSink } from "@/lib/navbake/commands";
import { roomNameTaken, validRoomName } from "@/lib/navbake/editorLogic";
import { api, areaApi, type XY, ApiError, mapsetApi, type LinkEndpoint, type MapSetEntry, type MapSetPose, type NavLinkData, type Room } from "@/lib/api";
import { afterPaste, clipboardStorage, pasteLink, readClipboard, replaceClipboard, withRecentLink, writeClipboard, type ClipboardItem } from "@/lib/editorClipboard";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { IDENTITY, samePose, stagePoseDraft, type Pose4, type PoseDraft, type Vec3 } from "@/lib/mapset/pose";
import { LINK_SNAP_M, endpointFromM, linkProblems } from "@/lib/mapset/links";
import { affectedEntries, entryStatus, isStaleRevision, memberColor, memberMeshState, originReloadState, readyAfterRemoval, registrationMatchesProposal, versionSwitch } from "@/lib/mapset/status";
import { usePoll } from "@/lib/usePoll";
import { modelFromNavV2 } from "@/lib/navcore/navModel";
import { mapSetProblems, type MapSetProblem } from "@/lib/mapset/problems";
import { routeFloor, testRoute, type RouteTest } from "@/lib/mapset/routeTest";
import { MapSetRoutePanel } from "./MapSetRoutePanel";
import { useMemberAssets } from "./useMemberAssets";
import { LinkInspector, MapSetBottom } from "./LinkInspector";
import { MapSetHierarchy } from "./MapSetHierarchy";
import { MapSetInspector } from "./MapSetInspector";
import { MapSetViewport, type MapSetSelection, type MapSetTool, type MemberView } from "./MapSetViewport";
import { RegistrationPanel, VersionActions } from "./RegistrationPanel";

const EMPTY_ROOMS: Room[] = [];
const ORIGIN: Vec3 = [0, 0, 0];
const poseTools = [
  { tool: "select", icon: MousePointer2, label: "editor3d.mapset.select", key: "Q" },
  { tool: "move", icon: Move, label: "editor3d.mapset.move", key: "W" },
  { tool: "rotate", icon: RotateCw, label: "editor3d.mapset.rotate", key: "E" },
  { tool: "link", icon: Milestone, label: "editor3d.mapset.addLink", key: undefined },
] as const;

function newRoomHistory() {
  return { stack: new CommandStack(), refs: new Map<string, RoomRef>(), owners: new Set<number>() };
}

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
  const router = useRouter();
  const preview = usePoll(async () => {
    const nav = await mapsetApi.nav(id);
    return { nav, model: modelFromNavV2(nav) };
  }, 30000, [id]);
  const [focus, setFocus] = useState<Vec3>();
  const [start, setStart] = useState<{ areaId: string; point: Vec3 }>();
  const [target, setTarget] = useState("");
  const [tested, setTested] = useState(false);
  const [selection, setSelection] = useState<MapSetSelection | null>({ kind: "set" });
  const [tool, setTool] = useState<MapSetTool>("select");
  const [firstEnd, setFirstEnd] = useState<LinkEndpoint | null>(null);
  const [sameArea, setSameArea] = useState(false);
  const [drafts, setDrafts] = useState<Partial<Record<number, PoseDraft>>>({});
  const hasDrafts = Object.keys(drafts).length > 0;
  const model = preview.error ? null : preview.data?.model;
  const floor = start && model ? routeFloor(model, start.areaId) : null;
  const result = useMemo<RouteTest | null>(() => {
    if (tool !== "route") return null;
    if (hasDrafts) return { status: "unsaved_pose" };
    if (!start || !model) return null;
    if (!floor?.grid) return { status: "no_floor" };
    return tested ? testRoute(model, start, target, false) : null;
  }, [tool, hasDrafts, start, model, floor, tested, target]);

  function editMember(entryId: number) {
    if (!canEdit || busy || (hasDrafts && !window.confirm(t("editor3d.mapset.discardDraft")))) return;
    router.push(`/mapset/?id=${id}&edit=${entryId}`);
  }

  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [clipboardStatus, setClipboardStatus] = useState<TranslationKey>();
  const flying = useRef(false);
  const [recentLink, setRecentLink] = useState<NavLinkData | null>(null);
  const [originPending, setOriginPending] = useState<{ entryId: number; areaId: string; id: number; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [isolated, setIsolated] = useState<number | null>(null);
  const [tint, setTint] = useState(false);
  const [batch, setBatch] = useState<RoomBatch | null>(null);
  const [{ stack, refs, owners }, setHistory] = useState(newRoomHistory);
  const [pending, setPending] = useState<{ entryId: number; point: XY } | null>(null);
  const [failedEdit, setFailedEdit] = useState(0);
  const { assets, updateRooms, reload } = useMemberAssets(detail?.entries.map(e => ({ id: e.id, versionId: e.published_version?.id ?? null })) ?? []);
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

  // Riwayat lintas anggota tidak boleh mengubah peta yang sudah keluar dari susunan.
  useEffect(() => {
    if (detail && [...owners].some(id => !detail.entries.some(entry => entry.id === id))) {
      setHistory(newRoomHistory());
    }
  }, [detail, owners]);

  function select(next: MapSetSelection | null) {
    setPending(null);
    if (tool === "room" || (next?.kind === "room" && (tool === "link" || tool === "route"))) chooseTool("select");
    setSelection(next ?? { kind: "set" });
  }

  function chooseTool(next: MapSetTool) {
    setPending(null);
    if (next === "room" || ((next === "link" || next === "route") && selection?.kind === "room")) setSelection({ kind: "set" });
    setFirstEnd(null);
    setSameArea(false);
    setStart(undefined);
    setTarget("");
    setTested(false);
    if (next === "route" && tool !== "route") preview.refresh();
    setTool(tool === next && (tool === "link" || tool === "route" || tool === "room") ? "select" : next);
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
    if (!canEdit || writing.current) return false;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      if (await action() === false) return false;
      if (discard && entryId !== undefined) reset(entryId);
      snapshot.refresh();
      preview.refresh();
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
      if (owners.has(entry.id)) setHistory(newRoomHistory());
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
    if (recentLink && snapshot.data?.links.some((link) => link.id === recentLink.id)) setRecentLink(null);
  }, [recentLink, snapshot.data]);

  useEffect(() => {
    if (!detail || batch) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && tool === "route") {
        chooseTool("select");
        return;
      }
      if (!canEdit || busy || flying.current || event.repeat || event.defaultPrevented || event.altKey ||
          (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]"))) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey) return;
        if (key === "z" && stack.canUndo) void runRoom(() => stack.undo());
        else if (key === "y" && stack.canRedo) void runRoom(() => stack.redo());
        else if ((key === "c" || key === "x") && (activeLink || selected)) copySelection(key === "x");
        else if (key === "v") pasteSelection();
        else return;
      } else if (key === "q" || key === "escape") {
        chooseTool("select");
        if (selection?.kind === "link" && selection.end) select({ ...selection, end: null });
      } else if (key === "w") chooseTool("move");
      else if (key === "e") chooseTool("rotate");
      else if (key === "delete" && tool !== "route" && activeRoom) deleteRoom();
      else if (key === "delete" && activeLink) void removeLink(activeLink);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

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
      walkable: asset?.walkable, floorZ: asset?.floorZ, cutFloorZ: asset?.metadata?.floor_z, pivotG: asset?.pivotG ?? ORIGIN,
    };
  });
  const changes: RoomBatch = detail.entries.flatMap(entry => {
    const asset = assets[entry.id];
    if (!asset?.metadata) return [];
    const change = roomChange(asset.rooms, asset.metadata.walkable);
    return hasChange(change) ? [{ entryId: entry.id, areaId: entry.area_id, label: entry.label, change }] : [];
  });
  const missing = new Set(detail.entries.filter((entry) => {
    const asset = assets[entry.id];
    return !!asset && (asset.meshError || memberMeshState(asset.metadata) === "missing");
  }).map((entry) => entry.id));
  const registration = watched.data?.find((record) => record.entryId === selected?.id)?.job ?? null;
  const affected = affectedEntries(detail.entries);
  const links = withRecentLink(snapshot.data?.links ?? [], recentLink);
  const activeLink = selection?.kind === "link" ? links.find((link) => link.id === selection.linkId) : undefined;
  const grids = new Map(detail.entries.map((entry) => [entry.area_id, assets[entry.id]?.walkable ?? null]));
  const problems = linkProblems(links, grids).flatMap((problem) => {
    const link = links.find((row) => row.id === problem.link_id);
    if (!link || !detail.entries.some((entry) => entry.area_id === link[problem.end].area_id && assets[entry.id])) return [];
    return [{ ...problem, name: link.name }];
  });
  const combined = model && preview.data ? mapSetProblems(preview.data.nav, model, detail.entries) : [];
  const count = problems.length + combined.length;
  const stale = detail.entries.flatMap((entry) => {
    if (model && preview.data?.nav.skipped.some(s => s.area_id === entry.area_id && s.reason === entry.freshness)) return [];
    const { reason } = entryStatus(entry, false);
    return reason ? [{ entry, reason }] : [];
  });

  function problemText({ text, vars }: MapSetProblem) {
    const values = { ...vars };
    for (const key of ["area", "distance"]) {
      if (typeof values[key] === "number") values[key] = number(values[key], 1);
    }
    const reason = values.reason;
    if (reason === "map_unavailable") values.reason = t("editor3d.mapset.registration.map_unavailable");
    if (reason === "member_limit") values.reason = t("editor3d.mapset.memberLimit");
    const entry = detail?.entries.find(e => e.freshness === reason);
    if (entry) values.reason = t(entryStatus(entry, false).reason!);
    return t(text, values);
  }

  const owner = members.find(m => m.entryId === (pending?.entryId ?? (selection?.kind === "room" ? selection.entryId : null)));
  const activeRoom = selection?.kind === "room" ? owner?.rooms.find(r => r.id === selection.roomId) : undefined;
  const pointM = owner && activeRoom ? roomToM(activeRoom, owner.pose) : null;

  // Perintah lama ikut memakai id baru ketika undo membuat ulang POI.
  function roomRef(entryId: number, id: number): RoomRef {
    const key = `${entryId}:${id}`;
    const ref = refs.get(key) ?? { id };
    refs.set(key, ref);
    return ref;
  }

  function roomSink(entryId: number): RoomSink {
    owners.add(entryId);
    return {
      upsert(room, ref) {
        refs.set(`${entryId}:${room.id}`, ref);
        updateRooms(entryId, old => old.some(r => r.id === room.id)
          ? old.map(r => r.id === room.id ? room : r) : [...old, room]);
        setPending(null);
        setSelection({ kind: "room", entryId, roomId: room.id });
      },
      remove(roomId) {
        refs.delete(`${entryId}:${roomId}`);
        updateRooms(entryId, old => old.filter(r => r.id !== roomId));
        setPending(null);
        setSelection({ kind: "set" });
      },
    };
  }

  async function runRoom(action: () => Promise<unknown>) {
    if (!canEdit || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      setTool(old => old === "room" ? "select" : old);
    } catch {
      setError(t("editor3d.failure.save"));
      setFailedEdit(n => n + 1);
      reload();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function saveName(raw: string): RoomNameError | null {
    if (!owner) return null;
    const name = raw.trim();
    if (!validRoomName(name)) return { key: "editor3d.roomNameInvalid", name };
    if (roomNameTaken(owner.rooms, name, activeRoom?.id)) return { key: "editor3d.roomNameTaken", name };
    const { entryId, areaId, pose } = owner;
    if (pending) {
      const [x, y] = roomToG(pending.point, pose);
      void runRoom(() => stack.do(addRoomCmd(areaApi, areaId, { id: -1 }, { name, x, y }, roomSink(entryId))));
    } else if (activeRoom && name !== activeRoom.name) {
      void runRoom(() => stack.do(renameRoomCmd(areaApi, areaId,
        roomRef(entryId, activeRoom.id), activeRoom.name, name, roomSink(entryId))));
    }
    return null;
  }

  function moveRoom(entryId: number, roomId: number, point: XY) {
    const member = members.find(m => m.entryId === entryId);
    const room = member?.rooms.find(r => r.id === roomId);
    if (!member || !room) return;
    const after = roomToG(point, member.pose);
    if (after[0] === room.x && after[1] === room.y) return;
    void runRoom(() => stack.do(moveRoomCmd(areaApi, member.areaId,
      roomRef(entryId, roomId), room, after, roomSink(entryId))));
  }

  function deleteRoom() {
    if (!activeRoom || !owner) return;
    const { entryId, areaId } = owner;
    void runRoom(() => stack.do(deleteRoomCmd(areaApi, areaId,
      roomRef(entryId, activeRoom.id), activeRoom, roomSink(entryId))));
  }

  function pickPoint(entryId: number, pointM: Vec3) {
    if (tool === "room" && canEdit && !writing.current) {
      setPending({ entryId, point: [pointM[0], pointM[1]] });
      return;
    }
    if (tool === "route") {
      const member = members.find(m => m.entryId === entryId);
      if (!member || hasDrafts) return;
      setStart({ areaId: member.areaId, point: pointM });
      setTarget("");
      setTested(false);
      return;
    }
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

  async function removeLink(link: NavLinkData) {
    if (!canEdit || writing.current ||
        !window.confirm(t("editor3d.mapset.removeLinkConfirm", { name: link.name }))) return false;
    return write(async () => {
      await mapsetApi.removeLink(link.id);
      setRecentLink((recent) => recent?.id === link.id ? null : recent);
      select({ kind: "set" });
    });
  }

  async function copySelection(cut = false) {
    if (!canEdit || busy || writing.current) return;
    let item: ClipboardItem;
    if (activeLink) {
      const { id: _id, ...link } = activeLink;
      item = { v: 1, kind: "link", map_set_id: id, cut: false, link };
    } else if (selected) {
      if (cut) {
        setClipboardStatus("editor3d.clipboard.cannotCutMember");
        return;
      }
      const pose = drafts[selected.id]?.pose ?? selected.applied ?? IDENTITY;
      const { tx, ty, tz, yaw_deg } = pose;
      item = { v: 1, kind: "pose", map_set_id: id, entry_id: selected.id, cut: false, pose: { tx, ty, tz, yaw_deg } };
    } else return;

    if (!writeClipboard(clipboardStorage, item)) {
      setClipboardStatus("editor3d.clipboard.unavailable");
      return;
    }
    setClipboardStatus("editor3d.clipboard.copied");
    if (cut && activeLink && await removeLink(activeLink)) {
      const restorable = replaceClipboard(clipboardStorage, item, { ...item, cut: true });
      setClipboardStatus(restorable ? "editor3d.clipboard.cutLink" : undefined);
    }
  }

  function pasteSelection() {
    if (!canEdit || busy || writing.current || !detail) return;
    const item = readClipboard(clipboardStorage);
    if (!item) {
      setClipboardStatus("editor3d.clipboard.empty");
    } else if (item.kind === "link") {
      setClipboardStatus(undefined);
      void write(async () => {
        // Poll belum tentu sudah memuat hasil tempel sebelumnya.
        const currentLinks = item.map_set_id === id ? await mapsetApi.links(id) : [];
        const next = pasteLink(item, id, detail.entries.map((entry) => entry.area_id), currentLinks.map((link) => link.name));
        if (!next.ok) {
          setClipboardStatus(next.reason === "other_map_set" ? "editor3d.clipboard.otherMapSet" : "editor3d.clipboard.notMembers");
          return false;
        }
        const link = await mapsetApi.addLink(id, next.body);
        replaceClipboard(clipboardStorage, item, afterPaste(item));
        setRecentLink(link);
        chooseTool("select");
        select({ kind: "link", linkId: link.id, end: null });
      });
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
            primary={tool === "room"} aria-pressed={tool === "room"} disabled={busy} onClick={() => chooseTool("room")} />
          <IconButton icon={Undo2} label={t("editor3d.ui.undo")} disabled={busy || !stack.canUndo}
            onClick={() => void runRoom(() => stack.undo())} />
          <IconButton icon={Redo2} label={t("editor3d.ui.redo")} disabled={busy || !stack.canRedo}
            onClick={() => void runRoom(() => stack.redo())} />
          <IconButton icon={Copy} label={t("editor3d.clipboard.copy")} aria-keyshortcuts="Control+C Meta+C"
            disabled={busy || !(activeLink || selected)} onClick={() => copySelection()} />
          <IconButton icon={Scissors} label={t("editor3d.clipboard.cut")} aria-keyshortcuts="Control+X Meta+X"
            disabled={busy || !(activeLink || selected)} onClick={() => copySelection(true)} />
          <IconButton icon={ClipboardPaste} label={t("editor3d.clipboard.paste")} aria-keyshortcuts="Control+V Meta+V"
            disabled={busy} onClick={pasteSelection} />
        </div>
      </>}
      <Button size="sm" variant={tool === "route" ? "default" : "ghost"} aria-pressed={tool === "route"}
        onClick={() => chooseTool("route")}>{t("editor3d.ui.route")}</Button>
      <Button variant={tint ? "default" : "ghost"} size="sm" aria-pressed={tint}
        onClick={() => setTint(!tint)}>{t("editor3d.mapset.tint")}</Button>
      {canEdit && <Button size="sm" disabled={busy || !changes.length} onClick={() => setBatch(changes)}>
        {t("editor3d.mapset.publishRooms", { count: number(changes.length) })}
      </Button>}
      {batch && canEdit && <PublishRoomsDialog batch={batch} onClose={() => setBatch(null)}
        onFinish={() => { reload(); preview.refresh(); setTested(false); }}
        onEdit={editMember} />}
      {!canEdit && <Chip tone="idle">{t("editor3d.mapset.readOnly")}</Chip>}
    </>}
    left={<MapSetHierarchy detail={detail} members={members} links={links} selection={selection} hidden={hidden}
      isolated={isolated} missingMeshes={missing} onSelect={select} onToggle={toggle}
      onIsolate={(entryId) => setIsolated((old) => old === entryId ? null : entryId)} />}
    viewport={<MapSetViewport members={members} focus={focus}
      route={tool === "route" && start && !hasDrafts && floor?.floorZ != null
        ? { start: start.point, points: result?.status === "ok" ? result.points : [], floorZ: floor.floorZ } : undefined} links={links} frames={registration?.summary.frames ?? null} selected={selection} tint={tint}
      tool={tool} canEdit={canEdit && !busy} onSelect={select} onFlyingChange={(value) => { flying.current = value; }} onPoseChange={(entryId, pose, _done, revision) => changePose(entryId, pose, revision)} onLinkEndMove={moveEnd}
      onRoomMove={(entryId, roomId, [x, y]) => moveRoom(entryId, roomId, [x, y])} onPick={pickPoint} />}
    right={tool === "route" ? <MapSetRoutePanel error={preview.error} loading={preview.loading}
      start={start?.point} floor={floor} target={target} result={result}
      onChange={key => { setTarget(key); setTested(false); }} onTest={() => setTested(true)} /> :
      owner && (pending || activeRoom) ? <div>
        <h2 className="editor-panel-heading">{detail.entries.find(e => e.id === owner.entryId)?.label}</h2>
        <Inspector key={`${owner.entryId}:${activeRoom?.id}:${failedEdit}`} room={activeRoom && pointM ? { ...activeRoom, x: pointM[0], y: pointM[1] } : undefined}
          pendingRoom={pending?.point ?? null} canEdit={canEdit && !busy} hidden={false} onToggleVisibility={() => {}} onEdit={() => {}}
          onMoveRoom={point => { if (activeRoom) moveRoom(owner.entryId, activeRoom.id, point); }}
          onDelete={deleteRoom} onCreateRoom={saveName} onCancelRoom={() => chooseTool("select")} onRenameRoom={saveName} />
      </div> : activeLink ? <LinkInspector key={activeLink.id} link={activeLink} canEdit={canEdit} busy={busy}
      selectedEnd={selection?.kind === "link" ? selection.end : null}
      onFocus={(end) => select({ kind: "link", linkId: activeLink.id, end })}
      onEdit={(fields) => void write(() => mapsetApi.editLink(activeLink.id, fields))}
      onRemove={() => void removeLink(activeLink)} /> :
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
      onEditContent={() => { if (selected) editMember(selected.id); }}
      onAdd={(area_id, label) => write(async () => {
        const entry = await mapsetApi.addEntry(id, { area_id, label });
        select({ kind: "entry", entryId: entry.id });
      })} />}
    bottom={<MapSetBottom count={count + stale.length}
      registration={<RegistrationPanel entry={selected} registration={registration} error={watched.error}
        canApply={canEdit && !busy && !!selected && !["queued", "running"].includes(selected.registration?.status ?? "")}
        onApply={() => { if (selected) apply(selected); }} />}
      problems={count || stale.length ? <ul>
        {combined.map(row => <li className="editor-problem" key={row.key}>
          <span className="editor-problem-dot" data-level={row.level} aria-hidden="true" />
          <span>{problemText(row)}</span>
          {row.focus && <Button size="sm" variant="ghost" onClick={() => setFocus(row.focus!)}>
            <Crosshair aria-hidden="true" />{t("editor3d.ui.focusProblem")}
          </Button>}
          {canEdit && row.entryIds.map(entryId => <Button key={entryId} size="sm" variant="ghost"
            disabled={busy} onClick={() => editMember(entryId)}>
            {t("editor3d.mapset.editLabel", { label: detail.entries.find(e => e.id === entryId)!.label })}
          </Button>)}
        </li>)}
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
      {changes.length > 0 && <Chip tone="warn">{t("editor3d.mapset.roomsPending", { labels: changes.map(c => c.label).join(", ") })}</Chip>}
      {clipboardStatus && <span role="status">{t(clipboardStatus)}</span>}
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
