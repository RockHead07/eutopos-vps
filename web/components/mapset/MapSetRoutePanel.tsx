import { Route } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFormatNumber, useT } from "@/lib/i18n";
import type { Poi, Floor } from "@/lib/mapset/content";
import type { Vec3 } from "@/lib/mapset/pose";
import type { RouteTest } from "@/lib/mapset/routeTest";

export function MapSetRoutePanel({ start, floor, floors, target, result, pois, onStart, onChange, onTest }: {
  start?: Vec3; floor: string; floors: Floor[]; target: string; result: RouteTest | null; pois: Poi[];
  onStart(id: string): void; onChange(key: string): void; onTest(): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  const here = pois.filter(p => p.floor_id === floor);
  return <aside className="editor-panel-content">
    <h2 className="editor-panel-heading"><Route />{t("editor3d.ui.route")}</h2>
    <div className="editor-form">
      <p>{t("editor3d.mapset.draftRoute")}</p>
      <select className="editor-field" aria-label={t("editor3d.mapset.startPoi")}
        value={here.find(p => p.x === start?.[0] && p.y === start?.[1])?.id ?? ""}
        onChange={e => onStart(e.target.value)}>
        <option value="">{t("editor3d.mapset.startPoi")}</option>
        {here.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <p>{start ? t("area.startPoint", { x: format(start[0], 2), y: format(start[1], 2) }) : t("area.clickMapSetStart")}</p>
      <select className="editor-field" aria-label={t("area.pickRoom")} value={target} onChange={e => onChange(e.target.value)}>
        <option value="">{t("area.pickRoom")}</option>
        {floors.map(f => <optgroup key={f.id} label={f.name}>
          {pois.filter(p => p.floor_id === f.id).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </optgroup>)}
      </select>
      <Button size="sm" disabled={!target || !start} onClick={onTest}>{t("area.testRouteBtn")}</Button>
      {result && <>
        <p role="status">{result.status === "ok" ? t("editor3d.mapset.routeLength", {
          length: format(result.lengthM, 1),
          turns: format(result.legs
            ? result.legs.reduce((sum, leg) => sum + (leg.kind === "walk" ? Math.max(leg.points.length - 2, 0) : 0), 0)
            : Math.max(result.points.length - 2, 0)),
        }) : result.status === "other_floor" ? t("editor3d.mapset.changeFloor") : t(`editor3d.mapset.route.${result.status}`)}</p>
        {result.status === "ok" && result.legs && result.legs.length > 1 && (
          <ul className="space-y-1 text-sm">
            {result.legs.map((leg, index) => (
              <li key={index}>
                {leg.kind === "walk"
                  ? `${floors.find(f => f.id === leg.floorId)?.name ?? leg.floorId}, ${format(leg.lengthM, 1)} m`
                  : leg.connector.name}
              </li>
            ))}
          </ul>
        )}
      </>}
    </div>
  </aside>;
}
