import { Route } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFormatNumber, useT } from "@/lib/i18n";
import type { NavFloor } from "@/lib/navcore/navModel";
import type { Vec3 } from "@/lib/mapset/pose";
import type { RouteTest } from "@/lib/mapset/routeTest";

export function MapSetRoutePanel({ error, loading, start, floor, target, result, onChange, onTest }: {
  error: string | null;
  loading: boolean;
  start?: Vec3;
  floor: NavFloor | null;
  target: string;
  result: RouteTest | null;
  onChange(key: string): void;
  onTest(): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  return <aside className="editor-panel-content" aria-label={t("editor3d.ui.route")}>
    <h2 className="editor-panel-heading"><Route aria-hidden="true" />{t("editor3d.ui.route")}</h2>
    <div className="editor-form">
      <p>{t("editor3d.mapset.routeNote")}</p>
      {error ? <p role="alert" className="editor-panel-error">{t("editor3d.mapset.previewError", { error })}</p>
        : loading ? <p role="status">{t("generic.loading")}</p>
        : result && result.status !== "ok" ? <p role="alert" className="editor-panel-error">
          {t(`editor3d.mapset.route.${result.status}`)}
        </p> : null}
      {result?.status !== "unsaved_pose" && !loading && !error && <>
        <p>{start ? t("area.startPoint", { x: format(start[0], 2), y: format(start[1], 2) }) : t("area.clickMapSetStart")}</p>
        <select className="editor-field" aria-label={t("area.pickRoom")} disabled={!floor?.grid}
          value={target} onChange={e => onChange(e.target.value)}>
          <option value="">{t("area.pickRoom")}</option>
          {floor?.targets.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}
        </select>
        <Button size="sm" disabled={!target || !floor?.grid} onClick={onTest}>{t("area.testRouteBtn")}</Button>
        {result?.status === "ok" && <p role="status">{t("editor3d.mapset.routeLength", {
          length: format(result.lengthM, 1), turns: format(Math.max(result.points.length - 2, 0)),
        })}</p>}
      </>}
    </div>
  </aside>;
}
