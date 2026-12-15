"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { Editor3D, type EditorMapSetContext } from "@/components/editor3d/Editor3D";
import { EditorFrame } from "@/components/editor3d/EditorWorkspace";
import type { Backdrop } from "@/components/editor3d/Viewport";
import { Button } from "@/components/ui/button";
import { api, mapsetApi } from "@/lib/api";
import { useT, type TranslationKey } from "@/lib/i18n";
import Link from "@/lib/Link";
import { poseUsable, relativePose, sameFloor } from "@/lib/mapset/context";
import type { Pose4 } from "@/lib/mapset/pose";
import { usePoll } from "@/lib/usePoll";
import { useMemberAssets } from "./useMemberAssets";

// Tanpa biru dan jingga: keduanya dipakai area jalan dan ruangan peta yang sedang disunting.
const BACKDROP_COLORS = ["#6bcba3", "#d19ced", "#d3ca73", "#f683a1"];

export function MapSetMemberEditor({ mapSetId, entryId, onBack }: {
  mapSetId: number;
  entryId: number;
  onBack(): void;
}) {
  const t = useT();
  const router = useRouter();
  const { data: me } = usePoll(api.me, 60000);
  const { data: detail, error } = usePoll(() => mapsetApi.get(mapSetId), 30000, [mapSetId]);
  const active = detail?.entries.find((entry) => entry.id === entryId);
  const activeUsable = !!active && poseUsable(active);

  // Lantai anggota aktif diambil dari metadata asetnya tanpa mengunduh mesh ganda.
  const activeVersionId = active?.published_version?.id ?? null;
  const { data: activeMeta, refresh: refreshActiveMeta } = usePoll(
    () => mapsetApi.assets(entryId),
    30000,
    [entryId, activeVersionId],
    { enabled: !!active },
  );
  const activeFloorZ = activeMeta?.floor_z ?? null;

  // useMemberAssets hanya dipanggil untuk anggota LAIN yang posenya berlaku.
  const otherSpecs = useMemo(
    () => detail && activeUsable
      ? detail.entries
        .filter((entry) => entry.id !== entryId && poseUsable(entry))
        .map((entry) => ({ id: entry.id, versionId: entry.published_version?.id ?? null }))
      : [],
    [detail, activeUsable, entryId],
  );
  const { assets: otherAssets } = useMemberAssets(otherSpecs);

  const toActive = useMemo(() => {
    const map = new Map<string, Pose4>();
    if (!detail || !activeUsable || !active?.applied) return map;
    for (const entry of detail.entries) {
      if (entry.id !== entryId && poseUsable(entry) && entry.applied) {
        map.set(entry.area_id, relativePose(active.applied, entry.applied));
      }
    }
    return map;
  }, [detail, activeUsable, active, entryId]);

  const backdrop = useMemo<Backdrop[]>(() => {
    if (!detail || !activeUsable || activeFloorZ === null) return [];
    const list: Backdrop[] = [];
    detail.entries.forEach((entry, index) => {
      if (entry.id === entryId) return;
      const rel = toActive.get(entry.area_id);
      const asset = otherAssets[entry.id];
      if (!rel || !asset || !sameFloor(activeFloorZ, asset.floorZ, rel)) return;
      list.push({
        entryId: entry.id,
        label: entry.label,
        color: BACKDROP_COLORS[index % BACKDROP_COLORS.length],
        toActive: rel,
        mesh: asset.mesh,
        walkable: asset.walkable,
        rooms: asset.rooms,
      });
    });
    return list;
  }, [detail, activeUsable, activeFloorZ, entryId, toActive, otherAssets]);

  const othersLoaded = otherSpecs.every(({ id }) => otherAssets[id] !== undefined);
  let emptyReason: TranslationKey | null = null;
  if (active && backdrop.length === 0) {
    if (!activeUsable) emptyReason = "editor3d.mapset.backdropNoPose";
    else if (activeMeta !== null && activeFloorZ === null) emptyReason = "editor3d.mapset.backdropNoFloor";
    else if (activeMeta !== null && othersLoaded) emptyReason = "editor3d.mapset.backdropNoSameFloor";
  }

  if (!detail) {
    return (
      <EditorFrame>
        <div className="editor-empty">
          {error ? <p role="alert" className="error">{error}</p> : <p role="status">{t("generic.loading")}</p>}
          <Button variant="outline" size="sm" onClick={onBack}>{t("editor3d.mapset.layoutLink")}</Button>
        </div>
      </EditorFrame>
    );
  }

  if (!active) {
    return (
      <EditorFrame>
        <div className="editor-empty">
          <p role="alert" className="error">{t("editor3d.mapset.memberNotFound")}</p>
          <Link className="font-medium underline" href={`/mapset/?id=${mapSetId}`}>
            {t("editor3d.mapset.layoutLink")}
          </Link>
        </div>
      </EditorFrame>
    );
  }

  const admin = !!me?.is_admin;
  const published = active.published_version;
  const calibrationHref = admin && published ? `/calibration/?version=${published.id}` : null;
  const notice = (
    <div className="flex flex-wrap items-center gap-2 rounded bg-accent px-2 py-1 text-xs leading-tight">
      <strong className="font-semibold">{detail.name}</strong>
      <select
        className="editor-field w-auto"
        aria-label={t("editor3d.mapset.switchMember")}
        value={String(entryId)}
        onChange={(event) => router.push(`/mapset/?id=${mapSetId}&edit=${event.target.value}`)}
      >
        {detail.entries.map((entry) => (
          <option key={entry.id} value={String(entry.id)}>{entry.label}</option>
        ))}
      </select>
      <Link className="font-medium underline" href={`/mapset/?id=${mapSetId}`}>
        {t("editor3d.mapset.layoutLink")}
      </Link>
      {emptyReason && <span className="text-muted-foreground">{t(emptyReason)}</span>}
    </div>
  );

  const context: EditorMapSetContext = {
    mapSetId,
    entryId,
    backdrop,
    notice,
    toActive,
    onPublished: refreshActiveMeta,
  };

  return (
    <Editor3D
      areaId={active.area_id}
      canEdit={admin}
      servedVersion={published?.version ?? null}
      calibrationHref={calibrationHref}
      onBack={onBack}
      context={context}
    />
  );
}
