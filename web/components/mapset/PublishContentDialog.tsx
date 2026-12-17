import { useEffect, useMemo, useState } from "react";
import { PublicationHistory } from "./PublicationHistory";
import { Crosshair } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ApiError, mapsetApi, mapsetContentApi as api, type ContentData, type ContentCheck,
  type ContentIssue, type FloorInput, type MapSetNav } from "@/lib/api";
import { useT, useFormatNumber } from "@/lib/i18n";
import { connectorChanges, differsFromPublication, floorInputs, issuePoint, publicationDiff } from "@/lib/mapset/problems";
import type { Vec3 } from "@/lib/mapset/pose";
import type { useFloorBake } from "./useFloorBake";

export function useCheck(id: number, data: ContentData | null, all: ReturnType<typeof useFloorBake>["all"],
  enabled: boolean, reload: (e: Error) => Promise<void>) {
  const readyFloors = useMemo(() => data?.managed ? floorInputs(data, all) : null, [data, all]);
  const floors = enabled ? readyFloors : null;
  const pubId = data?.publications.find(p => p.active)?.id ?? null;
  const [publishedNav, setPublishedNav] = useState<{ id: number; pubId: number; nav: MapSetNav } | null>(null);
  useEffect(() => {
    if (pubId == null) return;
    let active = true;
    void mapsetApi.nav(id).then(nav => { if (active) setPublishedNav({ id, pubId, nav }); }, () => {});
    return () => { active = false; };
  }, [id, pubId]);
  const nav = publishedNav && publishedNav.id === id && publishedNav.pubId === pubId ? publishedNav.nav : null;
  const changed = useMemo(() => !data || differsFromPublication(data, readyFloors, nav), [data, readyFloors, nav]);
  const [last, setLast] = useState<{ floors: FloorInput[]; check?: ContentCheck; error?: string }>();
  useEffect(() => {
    if (!data || !floors) return;
    let active = true;
    const timer = setTimeout(() => {
      void api.check(id, data.revision, floors).then(check => {
        if (active) setLast({ floors, check });
      }, e => {
        if (!active) return;
        if (e instanceof ApiError && e.status === 409) void reload(e);
        else setLast({ floors, error: e.message });
      });
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [id, data, floors, reload]);
  const checked = last?.floors === floors ? last : null;
  const issues = checked?.check ? [...checked.check.blocking, ...checked.check.warnings] : [];
  return { floors, check: checked?.check, error: checked?.error, issues, changed,
    marked: new Set(issues.map(i => i.floor_id ?? "")) };
}

export function Issues({ data, issues, inputs, focus }: {
  data: ContentData; issues: ContentIssue[]; inputs: FloorInput[];
  focus?(floor: string, point: Vec3, connectorId?: string): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  function message(i: ContentIssue, label: string) {
    const name = i.name ?? i.area_id ?? "";
    switch (i.kind) {
      case "connector_floor_empty": return t("editor3d.mapset.issueConnectorEmpty", { name });
      case "connector_height_order": return t("editor3d.mapset.issueConnectorHeight", { name });
      case "connector_off_walkable": return t("editor3d.mapset.issueConnectorOff", { name, floor: label });
      case "connector_slope": return t("editor3d.mapset.issueConnectorSlope", { name, deg: number(i.slope_deg!, 1) });
      case "target_far": return t("editor3d.mapset.issueFar", { name, distance: number(i.distance_m!, 1) });
      case "target_disconnected": return t("editor3d.mapset.issueDisconnected", { name });
      case "island": return t("editor3d.mapset.issueIsland", { area: number(i.area_m2!, 1), label });
      case "no_walkable": return t("editor3d.mapset.noWalk");
      case "floor_height_conflict": return t("editor3d.mapset.issueFloorHeight", {
        floor: data.floors.find(f => f.id === i.other_floor_id)?.name ?? i.other_floor_id ?? "",
      });
      case "empty_floor": return t("editor3d.mapset.emptyFloor");
      case "member_unplaced": return name + " · " + t("editor3d.mapset.unplaced");
      case "member_skipped": return t("editor3d.mapset.issueSkipped", {
        label: name, reason: i.reason === "no_mesh" ? t("editor3d.mapset.meshMissing") : i.reason ?? "",
      });
      default: return t("editor3d.mapset.issueUnknown", { kind: i.kind });
    }
  }
  return <>{[...data.floors, { id: null, name: t("editor3d.mapset.unplaced") }].map(f => {
    const rows = issues.filter(i => i.floor_id === f.id);
    if (!rows.length) return null;
    return <li key={f.id ?? "unplaced"}><strong>{f.name}</strong>
      {rows.map((i, index) => {
        const point = issuePoint(data, i, inputs);
        return <div key={index} className="flex items-center gap-2">
          <span>{message(i, f.name)}</span>
          {focus && point && f.id && <Button size="sm" variant="ghost" onClick={() => focus(f.id!, point, i.connector_id)}>
            <Crosshair />{t("editor3d.ui.focusProblem")}
          </Button>}
        </div>;
      })}
    </li>;
  })}</>;
}

export function PublishContentDialog({ id, data, inputs, check, publish, close, focus }: {
  id: number; data: ContentData; inputs: FloorInput[]; check: ContentCheck;
  focus(floor: string, point: Vec3, connectorId?: string): void;
  publish(): void; close(): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  const [nav, setNav] = useState<MapSetNav | null>(null);
  const [error, setError] = useState("");
  const first = !data.publications.length;
  useEffect(() => {
    if (!first) void mapsetApi.nav(id).then(setNav, e => setError(e.message));
  }, [id, first]);
  const rows = useMemo(() => first || nav ? publicationDiff(data, inputs, nav) : [],
    [first, nav, data, inputs]);
  return <AlertDialog open onOpenChange={open => { if (!open) close(); }}>
    <AlertDialogContent>
      <AlertDialogTitle>{t("editor3d.mapset.publishAll")}</AlertDialogTitle>
      <AlertDialogDescription>{first ? t("editor3d.mapset.pubFirst") :
        t("editor3d.publishProblems", { count: check.blocking.length + check.warnings.length })}</AlertDialogDescription>
      {error && <p role="alert" className="error">{error}</p>}
      <ul className="max-h-[55vh] space-y-3 overflow-y-auto text-sm">
        {rows.map(row => <li key={row.id}>
          <strong>{row.name}</strong>
          <p>{t("editor3d.mapset.areaDelta", { added: number(row.area.added, 2), removed: number(row.area.removed, 2) })}</p>
          <p>POI · {t("editor3d.mapset.roomsDelta", row.pois)}</p>
        </li>)}
        {(first || nav) && <li>{t("editor3d.mapset.connectorDelta", connectorChanges(data, nav))}</li>}
        <Issues data={data} inputs={inputs} issues={[...check.blocking, ...check.warnings]}
          focus={(...args) => { close(); focus(...args); }} />
      </ul>
      <AlertDialogFooter>
        <AlertDialogCancel>{t("editor3d.cancel")}</AlertDialogCancel>
        <Button disabled={!rows.length || !!check.blocking.length} onClick={publish}>{t("editor3d.publishConfirm")}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

export function Publishing({ id, data, review, busy, write, notify, focus }: {
  id: number; data: ContentData; review: ReturnType<typeof useCheck>; busy: boolean;
  focus(floor: string, point: Vec3, connectorId?: string): void;
  write(action: () => Promise<unknown>): Promise<boolean>; notify(message: string): void;
}) {
  const t = useT();
  const [confirm, setConfirm] = useState<FloorInput[] | null>(null);
  const { check, floors } = review;
  return <>
    <Button size="sm" disabled={busy || !check || !floors} onClick={() => setConfirm(floors)}>
      {t("editor3d.publishConfirm")}
    </Button>
    {check && floors && confirm === floors && <PublishContentDialog id={id} data={data} focus={focus}
      inputs={floors} check={check} close={() => setConfirm(null)} publish={() => {
        setConfirm(null);
        void write(async () => {
          const { publication } = await api.publish(id, data.revision, floors);
          notify(t("editor3d.mapset.published", { id: publication.id }));
        });
      }} />}
    <PublicationHistory rows={data.publications} disabled={busy} restore={key => void write(async () => {
      await api.revert(id, data.revision, key);
      notify(t("editor3d.mapset.restored", { id: key }));
    })} />
  </>;
}
