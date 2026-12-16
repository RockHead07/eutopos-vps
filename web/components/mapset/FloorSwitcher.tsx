import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { IconButton } from "@/components/editor3d/ui/IconButton";
import type { ContentData } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { put, type Floor, type Op } from "@/lib/mapset/content";

export function FloorSwitcher({ data, floors, active, issues, canEdit, ghosts, onGhosts, onSelect, edit }: {
  data: ContentData; floors: Floor[]; active: string; issues: Set<string>; canEdit: boolean;
  ghosts: boolean; onGhosts(show: boolean): void; onSelect(id: string): void; edit(ops: Op[], label: string): void;
}) {
  const t = useT();
  const index = floors.findIndex(f => f.id === active);
  const floor = floors[index];
  const occupied = [...data.members, ...data.objects, ...data.pois].some(row => row.floor_id === active);
  function rename(f?: Floor) {
    const name = window.prompt(t("editor3d.mapset.floor"),
      f?.name ?? t("editor3d.mapset.floorN", { n: floors.length + 1 }))?.trim();
    if (!name || name.length > 80) return;
    const row = f ?? { id: crypto.randomUUID(), order_index: floors.at(-1)!.order_index + 1, floor_z: null };
    edit([put("floor", { ...row, name })], name);
    if (!f) onSelect(row.id);
  }
  function move(delta: number) {
    const next = floors.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    edit(next.map((f, order_index) => put("floor", { ...f, order_index })), floor.name);
  }
  return <div className="flex flex-wrap items-center gap-1 px-2 py-1">
    <select className="editor-field max-w-44" aria-label={t("editor3d.mapset.floor")} value={active}
      onChange={e => onSelect(e.target.value)}>
      {floors.map(f => <option key={f.id} value={f.id}>{issues.has(f.id) ? "! " : ""}{f.name}</option>)}
    </select>
    {canEdit && <>
      <IconButton icon={Plus} label={t("editor3d.mapset.addFloor")} onClick={() => rename()} />
      <IconButton icon={Pencil} label={t("editor3d.mapset.rename")} onClick={() => rename(floor)} />
      <IconButton icon={ArrowUp} label={t("editor3d.mapset.up")} disabled={!index} onClick={() => move(-1)} />
      <IconButton icon={ArrowDown} label={t("editor3d.mapset.down")} disabled={index === floors.length - 1} onClick={() => move(1)} />
      <IconButton icon={Trash2} label={t("editor3d.mapset.removeFloor")} disabled={occupied || floors.length === 1}
        onClick={() => edit([{ op: "delete", kind: "floor", id: active }], floor.name)} />
    </>}
    <label className="ml-auto flex items-center gap-2"><input type="checkbox" checked={ghosts}
      onChange={e => onGhosts(e.target.checked)} />{t("editor3d.mapset.otherFloors")}</label>
  </div>;
}
