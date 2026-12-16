import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Layers, Plus, X } from "lucide-react";
import { EditorFrame } from "@/components/editor3d/EditorWorkspace";
import { IconButton } from "@/components/editor3d/ui/IconButton";
import { Button } from "@/components/ui/button";
import { navApi, type ContentData, type ContentMember, type SetupFloor } from "@/lib/api";
import { useT } from "@/lib/i18n";

export function useSuggestions(members: ContentMember[]) {
  const [heights, setHeights] = useState<Record<number, number>>({});
  useEffect(() => {
    let active = true;
    const pending = members.filter(m => !m.floor_id);
    void Promise.all(pending.map(async m => {
      if (m.floor_z !== null) return [m.entry_id, m.floor_z];
      if (!m.pose) return [];
      try {
        const z = (await navApi.settings(m.area_id)).camera_z_median;
        if (z !== null) return [m.entry_id, z + m.pose.tz - 1.3];
      } catch { /* Pengguna tetap bisa menempatkan peta secara manual. */ }
      return [];
    })).then(rows => { if (active) setHeights(Object.fromEntries(rows.filter(r => r.length))); });
    return () => { active = false; };
  }, [members]);
  return heights;
}

export function SetupPanel({ data, canEdit, onSetup, onBack, error }: {
  data: ContentData; canEdit: boolean; onSetup(floors: SetupFloor[]): void; onBack(): void; error?: string;
}) {
  const t = useT();
  const setup = data.setup!;
  const heights = useSuggestions(data.members);
  const [floors, setFloors] = useState(() => setup.floors.map((f, i) => ({
    id: crypto.randomUUID() as string, name: t("editor3d.mapset.floorN", { n: i + 1 }),
    entry_ids: f.entry_ids, order_index: i,
  })));

  function move(i: number, delta: number) {
    const next = floors.slice();
    next.splice(i + delta, 0, ...next.splice(i, 1));
    setFloors(next);
  }
  function add(entry_ids: number[]) {
    setFloors([...floors, { id: crypto.randomUUID(), name: t("editor3d.mapset.floorN", { n: floors.length + 1 }),
      order_index: floors.length, entry_ids }]);
  }

  return <EditorFrame><div className="h-screen overflow-auto p-8">
    <section className="mx-auto grid max-w-2xl gap-4 rounded-xl border border-border p-6">
      <h1 className="flex items-center gap-2 text-lg font-semibold"><Layers />{t("editor3d.mapset.setup")}</h1>
      <p>{t("editor3d.mapset.setupCount", setup.counts)}</p>
      <fieldset disabled={!canEdit} className="grid gap-3">
        {floors.map((f, i) => <div key={f.id} className="flex items-center gap-2 border-b border-border pb-2">
          <input className="editor-field" aria-label={t("editor3d.mapset.floor")} value={f.name} maxLength={80}
            onChange={e => setFloors(floors.map(row => row === f ? { ...row, name: e.target.value } : row))} />
          <IconButton label={t("editor3d.mapset.up")} icon={ArrowUp} disabled={!i} onClick={() => move(i, -1)} />
          <IconButton label={t("editor3d.mapset.down")} icon={ArrowDown} disabled={i === floors.length - 1} onClick={() => move(i, 1)} />
          <IconButton label={t("editor3d.mapset.removeFloor")} icon={X} disabled={!!f.entry_ids.length}
            onClick={() => setFloors(floors.filter(row => row !== f))} />
        </div>)}
        <Button size="sm" variant="outline" onClick={() => add([])}><Plus />{t("editor3d.mapset.addFloor")}</Button>
        {data.members.map(m => {
          const key = m.entry_id;
          const current = floors.find(f => f.entry_ids.includes(key));
          return <label key={key} className="grid grid-cols-2 items-center gap-2">
            <span>{m.label}</span>
            <select className="editor-field" value={current?.id ?? ""} onChange={e => setFloors(floors.map(f => ({
              ...f, entry_ids: f.id === e.target.value ? [...f.entry_ids, key] : f.entry_ids.filter(id => id !== key),
            })))}>
              <option value="">{t("editor3d.mapset.unplaced")}</option>
              {floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
            {!current && heights[key] != null && <>
              <span>{t("editor3d.mapset.suggest", { z: heights[key].toFixed(2) })}</span>
              <Button size="sm" variant="outline" onClick={() => add([key])}>{t("editor3d.mapset.newFloor")}</Button>
            </>}
          </label>;
        })}
      </fieldset>
      <p>{t("editor3d.mapset.setupSafe")}</p>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack}>{t("editor3d.mapset.back")}</Button>
        {canEdit && <Button disabled={!floors.length || floors.some(f => !f.name.trim())}
          onClick={() => onSetup(floors.map((f, order_index) => ({ ...f, order_index, name: f.name.trim() })))}>
          {t("editor3d.mapset.setup")}
        </Button>}
      </div>
    </section>
  </div></EditorFrame>;
}
