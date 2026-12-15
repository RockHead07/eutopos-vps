import { Route } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Room, RouteResult, XY } from "@/lib/api";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { ARRIVE_M } from "@/lib/routeWalk";

export function RouteSummary({ result, error }: { result: RouteResult | null; error: TranslationKey | null }) {
  const t = useT();
  const format = useFormatNumber();
  if (error) return <p role="alert" className="editor-panel-error">{t(error)}</p>;
  if (result?.status === "unreachable") {
    return <p role="alert" className="editor-panel-error">{t("area.unreachable")}</p>;
  }
  if (result?.status !== "ok") return null;
  return <p>{t("area.routeLength", {
    length: format(result.length_m, 1),
    turns: format(Math.max(result.points.length - 2, 0)),
  })}</p>;
}

/** Panel uji rute, dari pemilihan titik mulai sampai simulasi jalan. */
export function RoutePanel({ rooms, start, roomId, result, error, arrived, note, onRoom, onTest, onSimulate }: {
  rooms: Room[];
  start: XY | null;
  roomId: number | null;
  result: RouteResult | null;
  error: TranslationKey | null;
  arrived: boolean;
  note?: string;
  onRoom(roomId: number | null): void;
  onTest(): void;
  onSimulate(): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.route")}>
      <h2 className="editor-panel-heading"><Route aria-hidden="true" />{t("editor3d.ui.route")}</h2>
      <div className="editor-form">
        {note && <p className="text-muted-foreground">{note}</p>}
        <p>{start ? t("area.startPoint", { x: format(start[0], 2), y: format(start[1], 2) }) : t("area.clickMapSetStart")}</p>
        <select aria-label={t("area.pickRoom")} className="editor-field" value={roomId ?? ""}
          onChange={(event) => onRoom(event.target.value ? Number(event.target.value) : null)}>
          <option value="">{t("area.pickRoom")}</option>
          {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
        </select>
        <div className="editor-panel-actions">
          <Button size="sm" onClick={onTest} disabled={!start || roomId === null}>{t("area.testRouteBtn")}</Button>
          <Button size="sm" variant="outline" onClick={onSimulate} disabled={result?.status !== "ok"}>
            {t("area.simulateBtn")}
          </Button>
        </div>
        <RouteSummary result={result} error={error} />
        {arrived && <p role="status">{t("area.toastArrived", { distance: format(ARRIVE_M, 1) })}</p>}
      </div>
    </aside>
  );
}
