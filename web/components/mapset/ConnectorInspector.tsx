import { Milestone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFormatNumber, useT } from "@/lib/i18n";
import { addPoint, addStop, flat, removePoint, resolvePoints, segments, setKind, touches,
  type Connector, type Heights } from "@/lib/mapset/connector";
import type { Floor } from "@/lib/mapset/content";

export function ConnectorInspector({ connector: c, floors, heights, index, canEdit, onSelect, onEdit, onRemove }: {
  connector: Connector; floors: Floor[]; heights: Heights; index: number | null; canEdit: boolean;
  onSelect(index: number): void; onEdit(c: Connector, index: number | null): void; onRemove(): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  const label = (id: string) => floors.find(f => f.id === id)?.name ?? id;
  const points = resolvePoints(c, heights);
  const parts = segments(c, heights);
  const available = floors.filter(f => !touches(c, f.id));
  const selected = index !== null && c.points[index] ? index : null;
  const after = Math.min(selected ?? 0, c.points.length - 2);
  const removed = selected === null ? null : removePoint(c, selected);
  let flight = 0;

  return <div className="editor-panel-content h-full overflow-auto">
    <h2 className="editor-panel-heading"><Milestone aria-hidden="true" />{t("editor3d.mapset.link")}</h2>
    <div className="editor-form">
      <label className="editor-form-field">{t("editor3d.name")}
        <input key={c.name} className="editor-field" defaultValue={c.name} maxLength={80} readOnly={!canEdit}
          onKeyDown={e => {
            if (e.key === "Escape") e.currentTarget.value = c.name;
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
          onBlur={e => {
            const name = e.target.value.trim();
            if (name && name !== c.name) onEdit({ ...c, name }, selected);
            else e.target.value = c.name;
          }} />
      </label>
      <label className="editor-form-field">{t("editor3d.mapset.linkKind")}
        <select className="editor-field" disabled={!canEdit} value={c.kind}
          onChange={e => onEdit(setKind(c, e.target.value as Connector["kind"], heights), null)}>
          <option value="stairs">{t("editor3d.mapset.stairs")}</option>
          <option value="elevator">{t("editor3d.mapset.elevator")}</option>
        </select>
      </label>
      <strong>{c.points.flatMap(p => p.floor_id ? [label(p.floor_id)] : []).join(" → ")}</strong>
      {points ? <p>{t("editor3d.mapset.connectorHeight", {
        m: number(Math.abs(points[points.length - 1][2] - points[0][2]), 2),
      })}</p> : <p>{t("editor3d.mapset.issueConnectorEmpty", { name: c.name })}</p>}
      <ol className="grid gap-1">
        {c.points.map((p, i) => {
          const part = parts[i];
          return <li key={i}>
            <button className="w-full rounded px-2 py-1 text-left hover:bg-accent aria-pressed:bg-accent"
              aria-pressed={selected === i} onClick={() => onSelect(i)}>
              {t("editor3d.mapset.connectorPoint", { n: i + 1 })} · {p.floor_id ? label(p.floor_id) : number(p.z!, 2) + " m"}
            </button>
            {part && c.kind === "stairs" && <p className="border-l pl-2 ml-3 text-xs">
              {flat(part.riseM) ? t("editor3d.mapset.connectorLanding", { run: number(part.runM, 2) }) :
                t("editor3d.mapset.connectorSegment", { n: ++flight, rise: number(part.riseM, 2), deg: number(part.slopeDeg, 1) })}
            </p>}
          </li>;
        })}
      </ol>
      {canEdit && <>
        {c.kind === "stairs" ? <Button variant="outline" size="sm" disabled={!points || c.points.length >= 20}
          onClick={() => onEdit(addPoint(c, after, heights), after + 1)}>{t("editor3d.mapset.connectorAddPoint")}</Button> :
          <select className="editor-field" value="" aria-label={t("editor3d.mapset.connectorAddStop")}
            disabled={!available.length || c.points.length >= 20}
            onChange={e => { if (e.target.value) onEdit(addStop(c, e.target.value), c.points.length); }}>
            <option value="">{t("editor3d.mapset.connectorAddStop")}</option>
            {available.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>}
        <Button variant="outline" size="sm" disabled={!removed}
          onClick={() => removed && onEdit(removed, null)}>{t("editor3d.mapset.connectorRemovePoint")}</Button>
        <Button variant="ghost" size="sm" onClick={onRemove}>{t("editor3d.mapset.connectorRemove")}</Button>
      </>}
    </div>
  </div>;
}
