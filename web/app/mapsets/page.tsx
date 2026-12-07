"use client";

import { useState, type FormEvent } from "react";
import { Panel } from "@/components/Panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, mapsetApi, type MapSetSummary } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import Link from "@/lib/Link";
import { PageHead } from "@/lib/PageHead";
import { readyAfterRemoval } from "@/lib/mapset/status";
import { usePoll } from "@/lib/usePoll";

const selectClass = "w-full rounded-md border border-input bg-background px-3 py-2 text-sm";

export default function MapSetsPage() {
  const t = useT();
  const number = useFormatNumber();
  const buildings = usePoll(api.buildings, 30000);
  const versions = usePoll(api.versions, 15000);
  const { data: me } = usePoll(api.me, 60000);
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const building = buildings.data?.find((b) => b.id === chosen) ?? buildings.data?.[0];
  const buildingId = building?.id;
  const list = usePoll(async () => ({ id: buildingId, groups: await mapsetApi.list(buildingId!) }), 15000, [buildingId], {
    enabled: buildingId !== undefined, resetOnDepsChange: true,
  });
  const groups = list.data?.id === buildingId ? list.data?.groups : undefined;
  const origins = building?.area_ids.filter((area) =>
    versions.data?.some((v) => v.status === "published" && v.area_id === area)) ?? [];
  const issue = error ?? buildings.error ?? versions.error ?? list.error;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.is_admin || buildingId === undefined || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError(null);
    try {
      await mapsetApi.create(buildingId, {
        name: String(data.get("name")).trim(), slug: String(data.get("slug")).trim(),
        origin_area_id: String(data.get("origin")), origin_label: String(data.get("label")).trim(),
      });
      form.reset();
      list.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(group: MapSetSummary) {
    if (!me?.is_admin || busy) return;
    setBusy(true);
    setError(null);
    try {
      const [detail, latest] = await Promise.all([mapsetApi.get(group.id), api.versions()]);
      const ready = detail.entries.flatMap((entry) =>
        readyAfterRemoval(latest, entry.area_id).map((v) => `${entry.label} v${number(v)}`));
      const warning = ready.length ? `\n\n${t("mapsets.readyAfterRemoval", { versions: ready.join(", ") })}` : "";
      if (!window.confirm(t("mapsets.deleteConfirm", { name: group.name }) + warning)) return;
      await mapsetApi.remove(group.id);
      list.refresh();
      versions.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead crumbs={[{ label: t("nav.mapSets") }]} title={t("mapsets.title")} />
      <Panel>
        {building && <label className="grid max-w-xs gap-1 text-sm">
          {t("mapsets.building")}
          <select className={selectClass} value={building.id} disabled={busy} onChange={(e) => {
            setChosen(Number(e.currentTarget.value));
            setError(null);
          }}>
            {buildings.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>}
        {issue && <p className="error" role="alert">{issue}</p>}
        {(buildings.loading || (building && !groups && list.loading)) && <p role="status">{t("generic.loading")}</p>}
        {!buildings.loading && buildings.data?.length === 0 && <p>{t("mapsets.noBuildings")}</p>}
        {groups?.length === 0 && <p>{t("mapsets.empty")}</p>}
        {!!groups?.length && <Table>
          <TableHeader><TableRow>
            <TableHead>{t("mapsets.name")}</TableHead>
            <TableHead>{t("mapsets.slug")}</TableHead>
            <TableHead>{t("mapsets.origin")}</TableHead>
            <TableHead>{t("mapsets.members")}</TableHead>
            {me?.is_admin && <TableHead><span className="sr-only">{t("dialog.delete")}</span></TableHead>}
          </TableRow></TableHeader>
          <TableBody>{groups.map((group) => <TableRow key={group.id}>
            <TableCell><Link className="underline underline-offset-2" href={`/mapset/?id=${group.id}`}
              aria-label={t("mapsets.open", { name: group.name })}>{group.name}</Link></TableCell>
            <TableCell>{group.slug}</TableCell>
            <TableCell>{group.origin_area_id}</TableCell>
            <TableCell>{number(group.entry_count)}</TableCell>
            {me?.is_admin && <TableCell><Button variant="outline" size="sm" disabled={busy} onClick={() => void remove(group)}>
              {t("mapsets.delete", { name: group.name })}
            </Button></TableCell>}
          </TableRow>)}</TableBody>
        </Table>}
      </Panel>
      {me?.is_admin && building && <Panel className="mt-4 max-w-2xl">
        <h2 className="text-lg font-semibold">{t("mapsets.create")}</h2>
        {versions.data && origins.length === 0 && <p>{t("mapsets.noPublished")}</p>}
        <form key={building.id} onSubmit={(event) => void create(event)} className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">{t("mapsets.name")}<Input name="name" maxLength={100} required /></label>
          <label className="grid gap-1 text-sm">{t("mapsets.slug")}<Input name="slug" pattern="[a-z0-9][a-z0-9\-]{0,39}" maxLength={40} required /></label>
          <label className="grid gap-1 text-sm">{t("mapsets.origin")}
            <select name="origin" className={selectClass} defaultValue="" required>
              <option value="" disabled>{t("mapsets.pickOrigin")}</option>
              {origins.map((area) => <option key={area} value={area}>{area}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t("mapsets.originLabel")}<Input name="label" maxLength={100} required /></label>
          <div><Button disabled={busy || origins.length === 0}>{t("mapsets.create")}</Button></div>
        </form>
      </Panel>}
    </>
  );
}
