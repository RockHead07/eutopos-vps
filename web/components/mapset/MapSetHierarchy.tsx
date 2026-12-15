import { Eye, EyeOff, Focus, Layers, LockKeyhole, Map, MapPin, Milestone } from "lucide-react";
import { Foldout } from "@/components/editor3d/ui/Foldout";
import { IconButton } from "@/components/editor3d/ui/IconButton";
import { TreeRow } from "@/components/editor3d/ui/TreeRow";
import type { MapSetDetail, NavLinkData } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import { entryStatus } from "@/lib/mapset/status";
import type { MapSetSelection, MemberView } from "./MapSetViewport";

export function MapSetHierarchy({ detail, members, links, selection, hidden, isolated, missingMeshes, onSelect, onToggle, onIsolate }: {
  detail: MapSetDetail;
  members: MemberView[];
  links: NavLinkData[];
  selection: MapSetSelection | null;
  hidden: ReadonlySet<number>;
  isolated: number | null;
  missingMeshes: ReadonlySet<number>;
  onSelect(selection: MapSetSelection): void;
  onToggle(entryId: number): void;
  onIsolate(entryId: number): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.hierarchy")}>
      <h2 className="editor-panel-heading">{t("editor3d.ui.hierarchy")}</h2>
      <ul><TreeRow icon={Layers} name={detail.name} selected={selection?.kind === "set"}
        onSelect={() => onSelect({ kind: "set" })} /></ul>
      <Foldout title={t("editor3d.mapset.members")}>
        <ul>{detail.entries.map((entry) => {
          const select = () => onSelect({ kind: "entry", entryId: entry.id });
          const version = entry.published_version;
          const visible = isolated === null ? !hidden.has(entry.id) : isolated === entry.id;
          const status = entryStatus(entry, false);
          const name = `${entry.label} · ${entry.area_id}${version ? ` · v${number(version.version)}` : ""}`;
          return <li key={entry.id} className="mb-2">
            <ul><TreeRow name={name} icon={entry.is_origin ? LockKeyhole : Map}
              selected={selection?.kind === "entry" && selection.entryId === entry.id} onSelect={select}
              action={<>
                <IconButton icon={visible ? Eye : EyeOff}
                  label={t(visible ? "editor3d.ui.hide" : "editor3d.ui.show", { name: entry.label })}
                  onClick={() => onToggle(entry.id)} />
                <IconButton icon={Focus}
                  label={t(isolated === entry.id ? "editor3d.mapset.exitIsolation" : "editor3d.mapset.isolate", { name: entry.label })}
                  onClick={() => { select(); onIsolate(entry.id); }} />
              </>} /></ul>
            {status.reason && <p className="text-destructive pl-5">{t(status.reason)}</p>}
            {missingMeshes.has(entry.id) && <p className="text-muted-foreground pl-5">{t("editor3d.mapset.meshMissing")}</p>}
            <ul className="ml-4">{members.find(m => m.entryId === entry.id)?.rooms.map(room =>
              <TreeRow key={room.id} icon={MapPin} name={room.name}
                selected={selection?.kind === "room" && selection.entryId === entry.id && selection.roomId === room.id}
                onSelect={() => onSelect({ kind: "room", entryId: entry.id, roomId: room.id })} />)}</ul>
            <ul className="ml-4">{links.filter(({ a, b }) => [a.area_id, b.area_id].includes(entry.area_id))
              .map((link) => <TreeRow key={link.id} icon={Milestone} name={link.name}
                selected={selection?.kind === "link" && selection.linkId === link.id}
                onSelect={() => onSelect({ kind: "link", linkId: link.id, end: null })} />)}</ul>
          </li>;
        })}</ul>
      </Foldout>
    </aside>
  );
}
