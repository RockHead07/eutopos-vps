import { useState, type ReactNode } from "react";
import { Box, MapPin, Milestone } from "lucide-react";
import { TreeRow } from "@/components/editor3d/ui/TreeRow";
import { Foldout } from "@/components/editor3d/ui/Foldout";
import { Button } from "@/components/ui/button";
import type { ContentData } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { touches } from "@/lib/mapset/connector";
import { categories, filterPois } from "@/lib/mapset/poiFilter";
import type { MapSetSelection } from "./MapSetViewport";
import { useSuggestions } from "./SetupPanel";

export function ContentHierarchy({ data, floorId, selection, onSelect, onAssign, canEdit, children }: {
  data: ContentData; floorId: string; selection: MapSetSelection | null; canEdit: boolean; children: ReactNode;
  onSelect(s: MapSetSelection, floor: string): void; onAssign(entry: number, floor: string | null): void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [category, setCategory] = useState("");
  const heights = useSuggestions(data.members);
  const missing = data.members.filter(m => !m.floor_id);
  const pois = filterPois(data.pois, { query, categories: category ? [category] : [], floorId: all ? null : floorId });
  const connectors = data.connectors.filter(c => touches(c, floorId) && c.name.toLowerCase().includes(query.trim().toLowerCase()));
  const objects = data.objects.filter(o => o.floor_id === floorId && o.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="h-full overflow-auto">
    {children}
    <div className="editor-panel-content">
      {!!missing.length && <Foldout title={t("editor3d.mapset.unplaced")}>
        {missing.map(m => {
          const z = heights[m.entry_id];
          const suggestion = data.members.find(row => row.floor_id && row.floor_z != null && Math.abs(row.floor_z - z) <= 1);
          return <div key={m.entry_id} className="grid gap-1 py-2">
            <button className="text-left underline" onClick={() => onSelect({ kind: "entry", entryId: m.entry_id }, floorId)}>{m.label}</button>
            {z != null && <span>{t("editor3d.mapset.suggest", { z: z.toFixed(2) })}</span>}
            {canEdit && <form key={suggestion?.floor_id ?? floorId} className="grid gap-1" onSubmit={e => {
              e.preventDefault();
              onAssign(m.entry_id, String(new FormData(e.currentTarget).get("floor")));
            }}>
              <select className="editor-field" name="floor" aria-label={m.label} defaultValue={suggestion?.floor_id ?? floorId}>
                {data.floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <Button size="sm">{t("editor3d.mapset.place")}</Button>
            </form>}
          </div>;
        })}
      </Foldout>}
      <input type="search" className="editor-field" placeholder={t("editor3d.ui.search")} value={query} onChange={e => setQuery(e.target.value)} />
      <Foldout title={t("editor3d.mapset.connectors", { n: connectors.length })}>
        <ul>{connectors.map(c => <TreeRow key={c.id} name={c.name} icon={Milestone}
          selected={selection?.kind === "connector" && selection.id === c.id}
          onSelect={() => onSelect({ kind: "connector", id: c.id, index: null }, floorId)} />)}</ul>
      </Foldout>
      <Foldout title={t("editor3d.ui.objects", { count: objects.length })}>
        <ul>{objects.map(o => <TreeRow key={o.id} name={o.name} icon={Box}
          selected={selection?.kind === "object" && selection.id === o.id}
          onSelect={() => onSelect({ kind: "object", id: o.id }, floorId)} />)}</ul>
      </Foldout>
      <Foldout title={t("editor3d.mapset.pois", { n: pois.length })}>
        <select className="editor-field" aria-label={t("editor3d.mapset.allCategories")} value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">{t("editor3d.mapset.allCategories")}</option>
          {categories.map(c => <option key={c} value={c}>{t(`editor3d.mapset.cat.${c}`)}</option>)}
        </select>
        <label className="flex gap-2"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} />{t("editor3d.mapset.allFloors")}</label>
        <ul>{pois.map(p => <li key={p.id} style={{ contentVisibility: "auto", containIntrinsicSize: "auto 24px" }}>
          <button className="flex w-full items-center gap-1 truncate rounded px-1 py-1 text-left hover:bg-accent aria-pressed:bg-accent"
            aria-pressed={selection?.kind === "poi" && selection.id === p.id}
            onClick={() => onSelect({ kind: "poi", id: p.id }, p.floor_id)}>
            <MapPin size={13} /><span className="truncate">{p.name}</span>
            {all && <small className="ml-auto">{data.floors.find(f => f.id === p.floor_id)?.name}</small>}
          </button>
        </li>)}</ul>
      </Foldout>
    </div>
  </div>;
}
