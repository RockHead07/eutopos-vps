import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { categories } from "@/lib/mapset/poiFilter";
import { duplicatePoi, put, type Floor, type Poi, type SetObject, type Op } from "@/lib/mapset/content";
import { presetObject, validRoomName, type PresetKind } from "@/lib/navbake/editorLogic";
import type { Vec3 } from "@/lib/mapset/pose";
import type { MapSetSelection } from "./MapSetViewport";

export function PoiInspector({ poi, floors, pois, canEdit, save, cancel, remove }: {
  poi: Poi; floors: Floor[]; pois: Poi[]; canEdit: boolean;
  save(poi: Poi): void; cancel(): void; remove(): void;
}) {
  const t = useT();
  const [error, setError] = useState("");
  return <aside className="editor-panel-content">
    <h2 className="editor-panel-heading">{poi.name || t("editor3d.newRoom")}</h2>
    <form className="editor-form" onSubmit={e => {
      e.preventDefault();
      if (!canEdit) return;
      const form = new FormData(e.currentTarget);
      const value = (key: string) => String(form.get(key)).trim();
      const name = value("name"), floor_id = value("floor");
      const aliases = [...new Map(value("aliases").split("\n").map(v => v.trim()).filter(Boolean)
        .map(s => [s.toLowerCase(), s])).values()];
      if (!validRoomName(name)) return setError(t("editor3d.roomNameInvalid"));
      if (aliases.length > 10 || aliases.some(a => !validRoomName(a))) return setError(t("editor3d.mapset.invalidAliases"));
      if (pois.some(p => p.id !== poi.id && p.floor_id === floor_id && p.name.toLowerCase() === name.toLowerCase())) {
        return setError(t("editor3d.roomNameTaken", { name }));
      }
      save({ ...poi, name, aliases, category: value("category"), featured: form.has("featured"), floor_id, x: Number(value("x")), y: Number(value("y")) });
    }}>
      <fieldset className="grid gap-3" disabled={!canEdit}>
        <label>{t("editor3d.name")}<input className="editor-field" name="name" required autoFocus={!poi.name} defaultValue={poi.name} /></label>
        <label>{t("editor3d.mapset.category")}<select className="editor-field" name="category" defaultValue={poi.category}>
          {categories.map(c => <option value={c} key={c}>{t(`editor3d.mapset.cat.${c}`)}</option>)}
        </select></label>
        <label className="flex items-center gap-2"><input type="checkbox" name="featured" defaultChecked={poi.featured === true} />{t("editor3d.mapset.featured")}</label>
        <label>{t("editor3d.mapset.aliases")}<textarea className="editor-field" rows={3} name="aliases" defaultValue={poi.aliases.join("\n")} /></label>
        <label>{t("editor3d.mapset.floor")}<select className="editor-field" name="floor" defaultValue={poi.floor_id}>
          {floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>
        {(["x", "y"] as const).map(axis => <label key={axis}>{axis.toUpperCase()}
          <input type="number" className="editor-field" name={axis} required step="any" defaultValue={poi[axis]} />
        </label>)}
      </fieldset>
      {error && <p role="alert" className="editor-panel-error">{error}</p>}
      {canEdit && <div className="editor-panel-actions">
        <Button size="sm">{t("area.save")}</Button>
        {poi.name ? <Button size="sm" type="button" variant="destructive" onClick={remove}>{t("editor3d.delete")}</Button> :
          <Button size="sm" type="button" variant="outline" onClick={cancel}>{t("editor3d.cancel")}</Button>}
      </div>}
    </form>
  </aside>;
}

type Item = Poi | SetObject;

export function useItems(floor: string, z: number, pois: Poi[], objects: SetObject[], selection: MapSetSelection | null,
  canEdit: boolean, edit: (ops: Op[], label: string) => void, select: (s: MapSetSelection | null) => void) {
  const t = useT();
  const [pending, setPending] = useState<Poi | null>(null);
  const [preset, setPreset] = useState<PresetKind>("patch");
  const [hidden, setHidden] = useState(new Set<string>());
  const clipboard = useRef<{ item: Item; z: number } | null>(null);
  const poi = pois.find(p => selection?.kind === "poi" && p.id === selection.id);
  const object = objects.find(o => selection?.kind === "object" && o.id === selection.id);
  const item = poi ?? object;

  function save(row: Item) {
    if (!canEdit || row.floor_id !== floor) return;
    const kind = "x" in row ? "poi" : "object";
    edit([put(kind, row)], row.name);
    select({ kind, id: row.id });
    setPending(null);
  }
  function remove() {
    if (!item || !canEdit) return;
    edit([{ op: "delete", kind: poi ? "poi" : "object", id: item.id }], item.name);
    select(null);
  }
  function place([x, y]: Vec3, isPoi: boolean) {
    if (!canEdit) return;
    const common = { id: crypto.randomUUID(), floor_id: floor };
    if (isPoi) setPending({ ...common, x, y, category: "other", name: "", aliases: [], featured: false });
    else {
      const label = t(`editor3d.preset.${preset}`);
      const count = objects.filter(o => o.name.startsWith(label)).length;
      save({ ...common, ...presetObject(preset, [x, y, z], z, count + 1, label) });
    }
  }
  function paste(source = clipboard.current) {
    if (!source || !canEdit) return;
    const { item } = source;
    const common = { id: crypto.randomUUID(), floor_id: floor };
    const delta = floor === item.floor_id ? 0.3 : 0;
    if ("x" in item) {
      let name = item.name, n = 2;
      while (pois.some(p => p.name.toLowerCase() === name.toLowerCase())) {
        const suffix = " " + n++;
        name = Array.from(item.name).slice(0, 80 - suffix.length).join("") + suffix;
      }
      save(duplicatePoi(item, common.id, common.floor_id, name, delta));
    } else {
      const [x, y, height] = item.center;
      save({ ...item, ...common, center: [x + delta, y + delta, item.shape === "plane" ? z : z + (height - source.z)] });
    }
  }
  function toggle() {
    if (!object) return;
    const next = new Set(hidden);
    if (!next.delete(object.id)) next.add(object.id);
    setHidden(next);
  }
  return { pending, setPending, preset, setPreset, hidden, toggle, clipboard, object, poi, item, save, remove, place, paste };
}
