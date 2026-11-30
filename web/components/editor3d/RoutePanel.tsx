import { Button } from "@/components/ui/button";
import type { Room, RouteResult, XY } from "@/lib/api";
import { useT } from "@/lib/i18n";

/** Panel uji rute editor 3D: titik mulai dari klik viewport, tujuan POI, hasil `/route`, dan simulasi jalan. */
export function RoutePanel({ rooms, start, roomId, result, error, message, onRoom, onTest, onSimulate }: {
  rooms: Room[];
  start: XY | null;
  roomId: number | null;
  result: RouteResult | null;
  error: string | null;
  message: string | null;
  onRoom(roomId: number | null): void;
  onTest(): void;
  onSimulate(): void;
}) {
  const t = useT();
  return (
    <aside aria-label={t("area.testRouteCard")} className="min-w-0 space-y-3 rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{t("area.testRouteCard")}</h2>
      <p className="text-xs">{start ? t("area.startPoint", { x: start[0], y: start[1] }) : t("area.clickMapSetStart")}</p>
      <select aria-label={t("area.pickRoom")} className="w-full rounded-md border border-border bg-background p-2 text-xs"
        value={roomId ?? ""} onChange={(event) => onRoom(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{t("area.pickRoom")}</option>
        {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
      </select>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onTest} disabled={!start || roomId === null}>{t("area.testRouteBtn")}</Button>
        <Button size="sm" variant="outline" onClick={onSimulate} disabled={result?.status !== "ok"}>
          {t("area.simulateBtn")}
        </Button>
      </div>
      {result?.status === "unreachable" && <p role="alert" className="error text-xs">{t("area.unreachable")}</p>}
      {result?.status === "ok" && <p className="text-xs">
        {t("area.routeLength", { length: result.length_m.toFixed(1), turns: Math.max(result.points.length - 2, 0) })}
      </p>}
      {error && <p role="alert" className="error text-xs">{error}</p>}
      {message && <p role="status" className="text-xs">{message}</p>}
    </aside>
  );
}
