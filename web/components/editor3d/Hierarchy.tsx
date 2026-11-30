import { useT } from "@/lib/i18n";
import type { NavObjectData } from "@/lib/navbake/types";
import { Button } from "@/components/ui/button";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import type { Room } from "@/lib/api";
import { roomKey } from "@/lib/navbake/editorLogic";
import type { ReactNode } from "react";

export function Hierarchy({ objects, rooms, problems, selected, hidden, onSelect, onToggle }: {
  objects: ReadonlyMap<string, NavObjectData>;
  rooms: Room[];
  problems: ReactNode;
  selected: string | null;
  hidden: ReadonlySet<string>;
  onSelect(key: string): void;
  onToggle(key: string): void;
}) {
  const t = useT();
  const markers = { walkable: "▱", obstacle: "▧", no_walk: "⊘", ignore: "✕", none: "□" };
  function visibility(key: string, name: string) {
    const visible = !hidden.has(key);
    return (
      <Button size="icon-sm" variant="ghost" aria-pressed={!visible}
        aria-label={t(visible ? "editor3d.hide" : "editor3d.show", { name })}
        onClick={() => onToggle(key)}>
        {visible ? <Eye /> : <EyeOff />}
      </Button>
    );
  }
  return (
    <aside aria-label={t("editor3d.hierarchy")} className="min-w-0 space-y-2 rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{t("editor3d.hierarchy")}</h2>
      {problems}
      <div className="flex items-center justify-between gap-1 text-xs">
        <span className="flex items-center gap-1"><LockKeyhole size={13} />{t("editor3d.layerMesh")}</span>
        {visibility("mesh", t("editor3d.layerMesh"))}
      </div>
      <div className="flex items-center justify-between gap-1 text-xs">
        <span>{t("editor3d.layerWalkable")}</span>
        {visibility("walkable", t("editor3d.layerWalkable"))}
      </div>
      <h3 className="border-t border-border pt-2 text-xs font-semibold">
        {t("editor3d.objects", { count: objects.size })}
      </h3>
      <ul>
        {[...objects].map(([key, object]) => (
          <li key={key} className="flex items-center gap-1">
            <Button variant={selected === key ? "secondary" : "ghost"} size="sm"
              aria-pressed={selected === key} className="min-w-0 flex-1 justify-start"
              onClick={() => onSelect(key)}>
              <span aria-hidden="true">{object.occluder && object.role === "none" ? "◩" : markers[object.role]}</span>
              <span className="truncate" title={object.name}>{object.name}</span>
            </Button>
            {visibility(key, object.name)}
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-1 border-t border-border pt-2">
        <h3 className="text-xs font-semibold">{t("editor3d.rooms", { count: rooms.length })}</h3>
        {visibility("rooms", t("editor3d.room"))}
      </div>
      <ul>
        {rooms.map((room) => {
          const key = roomKey(room.id);
          return (
            <li key={key}>
              <Button variant={selected === key ? "secondary" : "ghost"} size="sm" aria-pressed={selected === key}
                className="w-full min-w-0 justify-start" onClick={() => onSelect(key)}>
                <span aria-hidden="true">◉</span><span className="truncate" title={room.name}>{room.name}</span>
              </Button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
