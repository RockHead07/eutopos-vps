import { photoUrl, type XY } from "@/lib/api";
import { photoOutcome } from "@/lib/editorUi";
import { PhotoPanel } from "@/components/editor3d/PhotoPanel";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { LockKeyhole } from "lucide-react";
import { AxisField } from "@/components/editor3d/ui/AxisField";
import { Chip } from "@/components/editor3d/ui/Chip";
import { Foldout } from "@/components/editor3d/ui/Foldout";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { mapsetApi, type MapSetDetail, type MapSetEntry, type MapSetPose } from "@/lib/api";
import { useFormatDate, useFormatNumber, useT } from "@/lib/i18n";
import { rotateAboutPivot, type Pose4, type Vec3 } from "@/lib/mapset/pose";
import { aloneOnFloor, canSavePose, entryStatus, stairArrowsAction } from "@/lib/mapset/status";
import { usePoll } from "@/lib/usePoll";

const axes = [
  { field: "tx", axis: "X", label: "editor3d.mapset.positionX" },
  { field: "ty", axis: "Y", label: "editor3d.mapset.positionY" },
  { field: "tz", axis: "Z", label: "editor3d.mapset.positionZ" },
] as const;

function MemberAxisField({ revision, onCommit, ...props }: Omit<ComponentProps<typeof AxisField>, "onCommit"> & {
  revision: number;
  onCommit(value: number, revision: number): void;
}) {
  // AxisField menyimpan ketikan sampai blur. Poll tidak boleh mengganti revisi edit tersebut.
  const typed = useRef<number | null>(null);
  const dragged = useRef<number | null>(null);
  const clearDrag = () => { dragged.current = null; };
  return <div className="contents" onFocusCapture={() => { typed.current = revision; }}
    onBlur={() => { typed.current = null; }}
    onPointerDownCapture={(event) => {
      if (!props.readOnly && event.button === 0 && event.isPrimary &&
          event.target instanceof Element && event.target.closest(".editor-axis-label")) dragged.current = revision;
    }}
    onPointerUp={clearDrag} onPointerCancel={clearDrag} onLostPointerCapture={clearDrag}>
    <AxisField {...props} onCommit={(value) => onCommit(value, dragged.current ?? typed.current ?? revision)} />
  </div>;
}

export function MapSetInspector({
  detail, entry, pose, pivotG, dirty, floors, floorId, availableAreas, canEdit, busy, actions, originLoading,
  stairGuidance, stairGuidanceBusy, onStairGuidance,
  onChange, onSave, onReset, onRename, onRemove, onRevert, onAdd, onPhoto, onExit,
}: {
  detail: MapSetDetail;
  entry?: MapSetEntry;
  pose: Pose4;
  pivotG: Vec3;
  dirty: boolean;
  floors: { id: string; name: string }[];
  floorId: string;
  availableAreas: string[];
  canEdit: boolean;
  busy: boolean;
  actions?: ReactNode;
  originLoading?: boolean;
  stairGuidance?: "text" | "arrows";
  stairGuidanceBusy?: boolean;
  onStairGuidance?(mode: "text" | "arrows"): void;
  onChange(pose: Pose4, revision: number): void;
  onSave(): void;
  onReset(): void;
  onRename(name: string): void;
  onRemove(): void;
  onRevert(pose: MapSetPose): void;
  onAdd(area: string, label: string, floorId?: string): Promise<boolean>;
  onPhoto(): void;
  onExit(): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  const date = useFormatDate();
  const [adding, setAdding] = useState(false);
  const [confirmStairArrows, setConfirmStairArrows] = useState(false);
  const arrowsOn = stairGuidance === "arrows";
  const history = usePoll(() => mapsetApi.poses(entry!.id), 30000, [entry?.id, entry?.revision],
    { enabled: !!entry, resetOnDepsChange: true });
  const eligible = usePoll(async () => {
    const checked = await Promise.all(availableAreas.map(async (area) => ({ area, membership: await mapsetApi.areaMapSet(area) })));
    return checked.filter((x) => !x.membership).map((x) => x.area);
  }, 30000, [availableAreas.join("|")], { enabled: !entry && adding && canEdit, resetOnDepsChange: true });

  if (!entry) return <aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
    <h2 className="editor-panel-heading">{t("editor3d.ui.inspector")}</h2>
    <p className="font-semibold">{detail.name}</p>
    <p className="text-muted-foreground">{detail.slug}</p>
    {canEdit && <div className="mt-3">
      <Button variant="outline" size="sm" aria-expanded={adding} disabled={busy} onClick={() => setAdding(!adding)}>
        {t("editor3d.mapset.addMember")}
      </Button>
      {adding && <form className="editor-form mt-2" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void onAdd(String(data.get("area")), String(data.get("label")).trim(), String(data.get("floor") ?? "") || undefined).then((ok) => {
          if (ok) setAdding(false);
        });
      }}>
        <label className="editor-form-field">{t("editor3d.mapset.memberArea")}
          <select className="editor-field" required defaultValue="" name="area" disabled={busy}>
            <option value="" disabled>{t("mapsets.pickOrigin")}</option>
            {eligible.data?.map((area) => <option key={area} value={area}>{area}</option>)}
          </select>
        </label>
        <label className="editor-form-field">{t("editor3d.mapset.memberLabel")}
          <input className="editor-field" name="label" maxLength={100} required />
        </label>
        <label className="editor-form-field">{t("editor3d.mapset.floor")}
          <select key={floorId} className="editor-field" name="floor" defaultValue={floorId} disabled={busy}>
            <option value="">{t("editor3d.mapset.floorLater")}</option>
            {floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        {eligible.loading && <p role="status">{t("generic.loading")}</p>}
        {eligible.error && <p role="alert" className="editor-panel-error">{eligible.error}</p>}
        {eligible.data?.length === 0 && <p>{t("editor3d.mapset.noEligible")}</p>}
        <Button size="sm" disabled={busy || !eligible.data?.length}>{t("editor3d.mapset.addMember")}</Button>
      </form>}
    </div>}
    {stairGuidance !== undefined && (
      <div className="mt-3 grid gap-1.5 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="mapset-stair-arrows" className="text-xs font-medium">
            {t("editor3d.mapset.stairArrows")}
          </label>
          <button
            id="mapset-stair-arrows"
            type="button"
            role="switch"
            aria-checked={arrowsOn}
            disabled={!canEdit || busy || stairGuidanceBusy || !onStairGuidance}
            onClick={() => {
              const action = stairArrowsAction(stairGuidance, !arrowsOn);
              if (action === "confirm") setConfirmStairArrows(true);
              else if (action === "text") onStairGuidance?.("text");
            }}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
              arrowsOn ? "border-primary bg-primary" : "border-input bg-muted"
            }`}
          >
            <span
              className={`pointer-events-none block h-4 w-4 rounded-full bg-background shadow-xs transition-transform ${
                arrowsOn ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>
        <p className="text-xs text-muted-foreground">{t("editor3d.mapset.stairArrowsHint")}</p>
        <AlertDialog open={confirmStairArrows} onOpenChange={setConfirmStairArrows}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("editor3d.mapset.stairArrowsTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("editor3d.mapset.stairArrowsBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("editor3d.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => {
                setConfirmStairArrows(false);
                onStairGuidance?.("arrows");
              }}>
                {t("editor3d.mapset.stairArrowsOn")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    )}
    {actions}
    {canEdit && <Button size="sm" disabled={busy} variant="outline" onClick={onExit}>{t("editor3d.mapset.exitMode")}</Button>}
  </aside>;

  const status = entryStatus(entry, dirty);
  const editable = canEdit && !entry.is_origin && !busy;
  return <aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
    <h2 className="editor-panel-heading">
      {entry.is_origin && <LockKeyhole aria-hidden="true" />}{t("editor3d.ui.inspector")}
    </h2>
    <form className="editor-form" key={entry.label}
      onSubmit={(event) => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get("label")).trim();
        if (value && value !== entry.label) onRename(value);
      }}>
      <label className="editor-form-field">{t("editor3d.mapset.memberLabel")}
        <input className="editor-field" name="label" defaultValue={entry.label} maxLength={100}
          readOnly={!canEdit || busy} required />
      </label>
      {canEdit && <div><Button size="sm" variant="outline" disabled={busy}>{t("editor3d.mapset.rename")}</Button></div>}
    </form>
    <p>{entry.area_id}{entry.published_version ? ` · v${format(entry.published_version.version)}` : ""}</p>
    <div className="editor-panel-actions flex-wrap">
      {canEdit && entry.published_version && <a className="underline" href={`/calibration/?version=${entry.published_version.id}`}>
        {t("editor3d.ui.calibrate")}
      </a>}
      <Button size="sm" variant="outline" disabled={busy} onClick={onPhoto}>{t("editor3d.ui.photo")}</Button>
    </div>
    <Chip tone={originLoading || status.kind === "stale" || dirty ? "warn" : "ok"}>
      {t(originLoading ? "editor3d.mapset.originLoading" : `editor3d.mapset.poseStatus.${status.kind}`)}
    </Chip>
    {status.reason && <p className="text-destructive">{t(status.reason)}</p>}
    {status.kind === "stale" && dirty && <p>{t("editor3d.mapset.poseStatus.unsaved")}</p>}
    <Foldout title={t("editor3d.mapset.pose")}>
      <fieldset className="editor-axis-row">
        <legend>{t("editor3d.ui.position")}</legend>
        {axes.map(({ field, axis, label }) => <MemberAxisField key={field} axis={axis} label={t(label)} revision={entry.revision}
          kind="position" value={pose[field]} readOnly={!editable}
          onCommit={(value, revision) => onChange({ ...pose, [field]: value }, revision)} />)}
      </fieldset>
      <fieldset className="editor-axis-row">
        <legend>{t("editor3d.ui.rotation")}</legend>
        <MemberAxisField axis="Z" label={t("editor3d.mapset.yaw")} kind="rotation" value={pose.yaw_deg}
          revision={entry.revision} readOnly={!editable}
          onCommit={(value, revision) => onChange(rotateAboutPivot(pose, pivotG, value), revision)} />
      </fieldset>
      {editable && <div className="editor-panel-actions flex-wrap">
        <Button size="sm" disabled={!canSavePose(entry, dirty, aloneOnFloor(entry, detail.entries))} onClick={onSave}>{t("area.save")}</Button>
        <Button size="sm" variant="outline" disabled={!dirty} onClick={onReset}>{t("editor3d.mapset.reset")}</Button>
        <Button size="sm" variant="outline" onClick={onRemove}>{t("editor3d.mapset.removeMember")}</Button>
      </div>}
    </Foldout>
    {actions}
    <Foldout title={t("editor3d.mapset.history")}>
      {history.loading && <p role="status">{t("generic.loading")}</p>}
      {history.error && <p role="alert" className="editor-panel-error">{history.error}</p>}
      {history.data?.length === 0 && <p>{t("editor3d.mapset.noHistory")}</p>}
      <ul className="grid gap-2">{history.data?.map((row) => {
        const revertible = editable && row.status === "superseded" && row.applied_at !== null &&
          row.map_version_id === entry.published_version?.id;
        return <li key={row.id} className="grid gap-1 border-b border-border pb-2">
          <span>{t(`editor3d.mapset.poseSource.${row.source}`)} · {t(`editor3d.mapset.historyStatus.${row.status}`)}</span>
          <time dateTime={row.applied_at ?? row.created_at}>{date(row.applied_at ?? row.created_at)}</time>
          <span>{[row.tx, row.ty, row.tz].map((value) => format(value, 4)).join(", ")} · {format(row.yaw_deg, 4)}°</span>
          {revertible && <div><Button size="sm" variant="outline" onClick={() => onRevert(row)}>
            {t("editor3d.mapset.revert")}
          </Button></div>}
        </li>;
      })}</ul>
    </Foldout>
  </aside>;
}

export function MemberPhoto({ area, point }: { area: string; point?: XY }) {
  const [outcome, setOutcome] = useState<ReturnType<typeof photoOutcome>>();
  useEffect(() => {
    if (!point) return;
    const controller = new AbortController();
    let url: string | undefined;
    setOutcome(undefined);
    void fetch(photoUrl(area, point), { signal: controller.signal }).then(async response => {
      if (!response.ok) return setOutcome(photoOutcome({ ok: false, status: response.status }));
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setOutcome(photoOutcome({ ok: true, url, heading: response.headers.get("x-heading-deg") }));
    }).catch(error => {
      if (!controller.signal.aborted) setOutcome(photoOutcome({ ok: false, error }));
    });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [area, point]);
  return <PhotoPanel photo={outcome?.photo ?? null} error={outcome?.error ?? null} />;
}
