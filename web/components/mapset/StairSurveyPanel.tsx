import { Milestone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MapSetEntry, StairScan, StairScanResult, StairSurvey } from "@/lib/api";
import { useFormatNumber, useLocale, useT } from "@/lib/i18n";
import type { Connector } from "@/lib/mapset/connector";
import type { Floor } from "@/lib/mapset/content";
import {
  canSurvey, matchingConnector, surveyActions, surveyErrorKey, surveyScanKey, surveyWarningKey,
} from "@/lib/mapset/stairSurvey";

function shortDate(iso: string, locale: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { day: "numeric", month: "short" }).format(d);
  } catch {
    return "";
  }
}

export function StairSurveyPanel({
  floors, entries, connectors, scans, scansLoading, scansError, survey, surveyError,
  upperFloorId, lowerFloorId, jobIds, canEdit, busy, submitting,
  onUpperChange, onLowerChange, onToggleJob, onStart, onApplyPose, onApplyShape, onClose,
}: {
  floors: Floor[];
  entries: MapSetEntry[];
  connectors: Connector[];
  scans: StairScan[] | null;
  scansLoading: boolean;
  scansError: string | null;
  survey: StairSurvey | null;
  surveyError: string | null;
  upperFloorId: string;
  lowerFloorId: string;
  jobIds: number[];
  canEdit: boolean;
  busy: boolean;
  submitting: boolean;
  onUpperChange(floorId: string): void;
  onLowerChange(floorId: string): void;
  onToggleJob(jobId: number): void;
  onStart(): void;
  onApplyPose(survey: StairSurvey): void;
  onApplyShape(survey: StairSurvey): void;
  onClose(): void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const number = useFormatNumber();

  const floorName = (id: string | null | undefined) => (id ? floors.find(f => f.id === id)?.name ?? id : "");
  const active = survey?.status === "queued" || survey?.status === "running";
  const readyToRun = canEdit && !busy && !submitting && !active && canSurvey(upperFloorId, lowerFloorId, jobIds);
  const actions = survey ? surveyActions(survey, entries) : { pose: false, shape: false };
  const errorKey = survey ? surveyErrorKey(survey.error) : null;
  const summary = survey?.summary;
  const resultScans = summary?.scans ?? [];
  const okScans = resultScans.filter(s => s.status === "ok");
  const upperName = survey ? floorName(survey.upper_floor_id) : "";
  const lowerName = survey ? floorName(survey.lower_floor_id) : "";

  const targetEntry = survey && summary?.entry_id != null
    ? entries.find(e => e.id === summary.entry_id)
    : survey?.result_pose_id != null ? entries.find(e => e.proposed?.id === survey.result_pose_id) : undefined;
  const targetFloorName = survey
    ? floorName(targetEntry?.floor_id ?? (summary?.reference_floor_id === survey.upper_floor_id ? survey.lower_floor_id : survey.upper_floor_id))
    : "";

  const existingConnector = survey?.status === "done" && summary?.connector?.length
    ? matchingConnector(summary.connector, connectors) : null;

  const spread = okScans.reduce<[number, number, number] | null>((acc, s) => {
    if (!s.offset) return acc;
    if (!acc) return [...s.offset];
    return [Math.max(acc[0], s.offset[0]), Math.max(acc[1], s.offset[1]), Math.max(acc[2], s.offset[2])];
  }, null);

  const upperAgreed = okScans.reduce((best, s) => Math.max(best, s.upper?.agreed ?? 0), 0);
  const lowerAgreed = okScans.reduce((best, s) => Math.max(best, s.lower?.agreed ?? 0), 0);

  function scanReason(scan: StairScanResult): string | null {
    const key = surveyScanKey(scan.status);
    if (!key) return null;
    if (scan.status === "floor_not_recognized") {
      const side = scan.floor_id === survey?.upper_floor_id ? scan.upper : scan.lower;
      return t(key, { floor: floorName(scan.floor_id), n: number(side?.agreed ?? 0) });
    }
    return t(key);
  }

  function scanLabel(jobId: number): string {
    const meta = scans?.find(s => s.job_id === jobId);
    if (!meta) return `#${jobId}`;
    const d = shortDate(meta.created_at, locale);
    return d ? `#${jobId} · ${d}, ${meta.area_id}` : `#${jobId} · ${meta.area_id}`;
  }

  return <aside className="editor-panel-content h-full overflow-auto" aria-label={t("editor3d.mapset.survey.title")}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="editor-panel-heading"><Milestone aria-hidden="true" />{t("editor3d.mapset.survey.title")}</h2>
      <Button size="sm" variant="ghost" aria-label={t("editor3d.mapset.survey.close")} onClick={onClose}>
        <X className="size-4" aria-hidden="true" />
      </Button>
    </div>

    <div className="editor-form">
      <label className="editor-form-field">{t("editor3d.mapset.survey.upperFloor")}
        <select aria-label={t("editor3d.mapset.survey.upperFloor")} className="editor-field"
          value={upperFloorId} disabled={!canEdit || busy || active}
          onChange={e => onUpperChange(e.target.value)}>
          <option value="">{t("editor3d.mapset.survey.pickFloor")}</option>
          {floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </label>

      <label className="editor-form-field">{t("editor3d.mapset.survey.lowerFloor")}
        <select aria-label={t("editor3d.mapset.survey.lowerFloor")} className="editor-field"
          value={lowerFloorId} disabled={!canEdit || busy || active}
          onChange={e => onLowerChange(e.target.value)}>
          <option value="">{t("editor3d.mapset.survey.pickFloor")}</option>
          {floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </label>

      <fieldset className="grid gap-1.5">
        <legend className="text-xs font-medium text-muted-foreground">{t("editor3d.mapset.survey.scans")}</legend>
        {scansLoading && !scans && <p role="status">{t("generic.loading")}</p>}
        {scansError && <p role="alert" className="editor-panel-error">{scansError}</p>}
        {scans && scans.length === 0 && <p className="text-xs text-muted-foreground">{t("editor3d.mapset.survey.noScans")}</p>}
        {scans && scans.length > 0 && <ul className="grid gap-0.5 max-h-44 overflow-auto">
          {scans.map(scan => {
            const checked = jobIds.includes(scan.job_id);
            const dateText = shortDate(scan.created_at, locale);
            return <li key={scan.job_id}>
              <label className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-xs hover:bg-accent cursor-pointer">
                <span className="flex items-center gap-1.5 min-w-0">
                  <input type="checkbox" checked={checked} disabled={!canEdit || busy || active}
                    onChange={() => onToggleJob(scan.job_id)} />
                  <span className="truncate">#{scan.job_id}{dateText ? ` · ${dateText}` : ""}, {scan.area_id}</span>
                </span>
                <span className="shrink-0 text-muted-foreground">{t("editor3d.mapset.survey.rise", { m: number(scan.rise_m, 1) })}</span>
              </label>
            </li>;
          })}
        </ul>}
        {jobIds.length > 5 && <p role="alert" className="text-xs text-destructive">{t("editor3d.mapset.survey.maxScans")}</p>}
      </fieldset>

      {surveyError && <p role="alert" className="editor-panel-error">{surveyError}</p>}

      <div>
        <Button size="sm" disabled={!readyToRun} onClick={onStart}>
          {t("editor3d.mapset.survey.run")}
        </Button>
      </div>
    </div>

    {survey && <section className="mt-4 grid gap-2 border-t border-border pt-3" aria-label={t("editor3d.mapset.survey.result")}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("editor3d.mapset.survey.result")}</h3>
        <span className="text-xs text-muted-foreground" role="status">
          {active ? `${t(`editor3d.mapset.job.${survey.status}`)} · ${number(Math.round(survey.progress * 100))}%`
            : survey.status === "done"
              ? (okScans.length >= 2 ? t("editor3d.mapset.survey.agreed", { n: number(okScans.length) }) : t("editor3d.mapset.survey.oneUsed"))
              : t(`editor3d.mapset.job.${survey.status}`)}
        </span>
      </div>

      {errorKey && <p role="alert" className="editor-panel-error">{t(errorKey)}</p>}

      {survey.status === "done" && okScans.length > 0 && <dl className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-muted-foreground">{upperName}</dt>
          <dd>{t("editor3d.mapset.survey.photosMatched", { n: number(upperAgreed) })}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{lowerName}</dt>
          <dd>{t("editor3d.mapset.survey.photosMatched", { n: number(lowerAgreed) })}</dd>
        </div>
      </dl>}

      {survey.status === "done" && summary?.rise_m != null && (
        <p className="text-xs">{t("editor3d.mapset.survey.below", { lower: lowerName, m: number(summary.rise_m, 2), upper: upperName })}</p>
      )}

      {spread && okScans.length >= 2 && (
        <p className="text-xs text-muted-foreground">{t("editor3d.mapset.survey.spread", {
          h: number(spread[0], 2), v: number(spread[1], 2), deg: number(spread[2], 1),
        })}</p>
      )}

      {survey.status === "done" && summary?.current_offset && (
        <p className="text-xs">{t("editor3d.mapset.survey.currentOffset", {
          floor: targetFloorName,
          h: number(summary.current_offset[0], 2),
          v: number(summary.current_offset[1], 2),
          deg: number(summary.current_offset[2], 1),
        })}</p>
      )}

      {(summary?.warnings ?? []).map(w => {
        const key = surveyWarningKey(w);
        return key ? <p key={w} className="text-xs text-amber-500">{t(key)}</p> : null;
      })}

      {resultScans.length > 0 && <ul className="grid gap-1.5 text-xs">
        {resultScans.map(scan => {
          const reason = scanReason(scan);
          return <li key={scan.job_id} className="rounded border border-border/60 px-2 py-1.5 grid gap-0.5">
            <span className="font-medium">{scanLabel(scan.job_id)}</span>
            {scan.upper && scan.lower && <span className="text-muted-foreground">
              {upperName}: {t("editor3d.mapset.survey.photosMatched", { n: number(scan.upper.agreed) })} · {lowerName}: {t("editor3d.mapset.survey.photosMatched", { n: number(scan.lower.agreed) })}
            </span>}
            {scan.offset && <span className="text-muted-foreground">
              {t("editor3d.mapset.survey.scanOffset", {
                h: number(scan.offset[0], 2), v: number(scan.offset[1], 2), deg: number(scan.offset[2], 1),
              })}
            </span>}
            {reason && <span className="text-destructive">{reason}</span>}
          </li>;
        })}
      </ul>}

      {survey.status === "done" && <div className="grid gap-2 pt-1">
        <div className="flex flex-wrap gap-2">
          {survey.result_pose_id !== null && (
            <Button size="sm" disabled={!canEdit || busy || !actions.pose} onClick={() => onApplyPose(survey)}>
              {t("editor3d.mapset.survey.applyPose", { floor: targetFloorName })}
            </Button>
          )}
          {summary?.connector && summary.connector.length >= 2 && (
            <Button size="sm" variant="outline" disabled={!canEdit || busy || !actions.shape} onClick={() => onApplyShape(survey)}>
              {existingConnector
                ? t("editor3d.mapset.survey.replaceShape", { name: existingConnector.name })
                : t("editor3d.mapset.survey.applyShape")}
            </Button>
          )}
        </div>
        {summary?.connector && summary.connector.length >= 2 && !actions.shape && (
          <p className="text-xs text-muted-foreground">{t("editor3d.mapset.survey.needBothPoses")}</p>
        )}
      </div>}
    </section>}
  </aside>;
}
