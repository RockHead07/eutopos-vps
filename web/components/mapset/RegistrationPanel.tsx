import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { MapSetEntry, Registration, Version } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import { originNeedsAcknowledge, proposalFromOtherFloor, registrationMatchesProposal, registrationMessage, versionChoices } from "@/lib/mapset/status";

export function VersionActions({ entry, versions, disabled, onChoose }: {
  entry: MapSetEntry; versions: Version[]; disabled: boolean; onChoose(id: number): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  const choices = versionChoices(versions, entry.area_id);
  const active = entry.registration?.status === "queued" || entry.registration?.status === "running";
  const canChoose = !disabled && !active;
  const current = entry.published_version;
  const acknowledge = originNeedsAcknowledge(entry) && current;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = Number(new FormData(event.currentTarget).get("version"));
    if (canChoose && choices.some((version) => version.id === id)) onChoose(id);
  }
  return <div className="grid gap-2 border-t border-border pt-2">
    {!entry.is_origin && <div><Button size="sm" variant="outline" disabled={!canChoose || !current} onClick={() => { if (current) onChoose(current.id); }}>
      {t("editor3d.mapset.registerAgain")}
    </Button></div>}
    {acknowledge && <div><Button size="sm" variant="outline" disabled={disabled} onClick={() => onChoose(current.id)}>
      {t("editor3d.mapset.acknowledge")}
    </Button></div>}
    <form className="editor-form" onSubmit={submit}>
      <label className="editor-form-field">{t("editor3d.mapset.versionChoice")}
        <select name="version" className="editor-field" defaultValue="" required disabled={!canChoose}>
          <option value="" disabled>{t("editor3d.mapset.pickVersion")}</option>
          {choices.map((v) => <option key={v.id} value={v.id}>v{number(v.version)} · {
            t(v.status === "ready" ? "status.ready" : v.status === "retired" ? "status.retired" : "status.candidate")
          }</option>)}
        </select>
      </label>
      <div><Button size="sm" variant="outline" disabled={!canChoose || choices.length === 0}>{t("editor3d.mapset.switchVersion")}</Button></div>
    </form>
  </div>;
}

export function RegistrationPanel({ entries, entry, registration, error, canApply, onApply }: {
  entries: MapSetEntry[]; entry?: MapSetEntry; registration: Registration | null; error: string | null; canApply: boolean; onApply(): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  if (!entry || entry.is_origin) return <p className="text-muted-foreground">{t("editor3d.mapset.selectRegistration")}</p>;
  const job = registration ?? entry.registration;
  const summary = registration?.summary;
  const problem = registrationMessage(job?.error ?? null);
  const metrics = [
    { label: "editor3d.mapset.pairs", value: summary?.pairs, digits: 0 },
    { label: "editor3d.mapset.inliers", value: summary?.inliers, digits: 0 },
    { label: "editor3d.mapset.residual", value: summary?.median_residual_m, digits: 3 },
    { label: "editor3d.mapset.spread", value: summary?.spread_m, digits: 2 },
    { label: "editor3d.mapset.tilt", value: summary?.tilt_deg_median, digits: 2 },
  ] as const;
  return <div className="grid gap-2">
    {error && <p role="alert" className="editor-panel-error">{error}</p>}
    {job ? <p role="status">
      {t(`editor3d.mapset.job.${job.status}`)}
      {(job.status === "running" || job.status === "queued") && <> · {number(job.progress * 100)}%</>}
    </p> : <p>{t("editor3d.mapset.noRegistration")}</p>}
    {problem && <p role="alert" className="editor-panel-error">
      {t(problem)}{problem === "editor3d.mapset.registration.unknown" && job?.error && <> ({job.error})</>}
    </p>}
    {summary && <dl className="flex flex-wrap gap-x-4 gap-y-1">
      {metrics.map(({ label, value, digits }) => value != null && <div key={label}><dt>{t(label)}</dt><dd>{number(value, digits)}</dd></div>)}
    </dl>}
    {summary?.warnings?.includes("tilt") && <p>{t("editor3d.mapset.tiltWarning")}</p>}
    {!!summary?.skipped?.length && <ul className="list-disc pl-4">
      {summary.skipped.map(({ area_id, freshness }) => <li key={area_id}>
        {area_id} · {freshness !== "ok" ? t(`editor3d.mapset.freshness.${freshness}`) : t("editor3d.mapset.poseStatus.saved")}
      </li>)}
    </ul>}
    {proposalFromOtherFloor(entry, entries)
      ? <p>{t("editor3d.mapset.proposalOtherFloor")}</p>
      : canApply && registrationMatchesProposal(entry, registration) && <div>
        <Button size="sm" onClick={onApply}>{t("editor3d.mapset.applyProposal")}</Button>
      </div>}
  </div>;
}
