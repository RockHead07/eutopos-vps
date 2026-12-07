import { useState, type ReactNode } from "react";
import { Crosshair, Milestone } from "lucide-react";
import { useWorkspacePanels } from "@/components/editor3d/EditorWorkspace";
import { Tabs } from "@/components/editor3d/ui/Tabs";
import { Button } from "@/components/ui/button";
import type { NavLinkData } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";

export type LinkFields = Pick<NavLinkData, "name" | "kind" | "bidirectional" | "cost_factor">;

export function LinkInspector({ link, selectedEnd, canEdit, busy, onFocus, onEdit, onRemove }: {
  link: NavLinkData;
  selectedEnd: "a" | "b" | null;
  canEdit: boolean;
  busy: boolean;
  onFocus(end: "a" | "b"): void;
  onEdit(fields: LinkFields): void;
  onRemove(): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  const [invalid, setInvalid] = useState(false);

  return <aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
    <h2 className="editor-panel-heading"><Milestone aria-hidden="true" />{t("editor3d.mapset.link")}</h2>
    <form className="editor-form" key={JSON.stringify([link.name, link.kind, link.bidirectional, link.cost_factor])}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canEdit || busy) return;
        const data = new FormData(event.currentTarget);
        const name = String(data.get("name")).trim();
        const cost_factor = Number(data.get("cost"));
        if (!name || !(cost_factor > 0) || !Number.isFinite(cost_factor)) {
          setInvalid(true);
          return;
        }
        setInvalid(false);
        onEdit({ name, kind: data.get("kind") === "elevator" ? "elevator" : "stairs",
          bidirectional: data.has("bidirectional"), cost_factor });
      }}>
      <label className="editor-form-field">{t("editor3d.name")}
        <input className="editor-field" name="name" defaultValue={link.name} maxLength={100} required readOnly={!canEdit || busy} />
      </label>
      <label className="editor-form-field">{t("editor3d.mapset.linkKind")}
        <select className="editor-field" name="kind" defaultValue={link.kind} disabled={!canEdit || busy}>
          <option value="stairs">{t("editor3d.mapset.stairs")}</option>
          <option value="elevator">{t("editor3d.mapset.elevator")}</option>
        </select>
      </label>
      <label className="flex items-center gap-2">
        <input name="bidirectional" type="checkbox" defaultChecked={link.bidirectional} disabled={!canEdit || busy} />
        {t("editor3d.mapset.bidirectional")}
      </label>
      <label className="editor-form-field">{t("editor3d.mapset.cost")}
        <input className="editor-field" type="number" step="any" name="cost" defaultValue={link.cost_factor}
          required readOnly={!canEdit || busy} />
      </label>
      {invalid && <p role="alert" className="editor-panel-error">{t("editor3d.mapset.invalidLink")}</p>}
      {canEdit && <div className="editor-panel-actions">
        <Button size="sm" disabled={busy}>{t("area.save")}</Button>
        <Button size="sm" type="button" variant="outline" disabled={busy} onClick={onRemove}>
          {t("editor3d.delete")}
        </Button>
      </div>}
    </form>
    <dl className="grid gap-2">
      {(["a", "b"] as const).map((end) => <div key={end}>
        <dt><Button size="sm" variant={selectedEnd === end ? "default" : "ghost"} aria-pressed={selectedEnd === end}
          onClick={() => onFocus(end)}>
          <Crosshair aria-hidden="true" />{t("editor3d.mapset.linkEnd", { end: end.toUpperCase() })}
        </Button></dt>
        <dd>{link[end].area_id} · {[link[end].x, link[end].y, link[end].z].map((value) => number(value, 3)).join(", ")}</dd>
      </div>)}
    </dl>
  </aside>;
}

export function MapSetBottom({ registration, problems, count }: { registration: ReactNode; problems: ReactNode; count: number }) {
  const t = useT();
  const number = useFormatNumber();
  const panels = useWorkspacePanels();
  return <Tabs label={t("editor3d.ui.bottom")} collapsed={panels?.collapsed.bottom ?? false}
    onReveal={() => panels?.open("bottom")} tabs={[
      { id: "registration", label: t("editor3d.mapset.registrationTab"), content: registration },
      { id: "problems", label: t("editor3d.ui.problems", { count: number(count) }), content: problems },
    ]} />;
}
