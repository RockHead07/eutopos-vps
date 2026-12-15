import { useState } from "react";
import { Ban, Box, Eye, EyeOff, Grid2X2, Layers, MapPin, Scan, Search, Shield, Square } from "lucide-react";
import type { Room } from "@/lib/api";
import { filterTree } from "@/lib/editorUi";
import { useFormatNumber, useT } from "@/lib/i18n";
import { roomKey } from "@/lib/navbake/editorLogic";
import type { NavObjectData } from "@/lib/navbake/types";
import { Foldout } from "./ui/Foldout";
import { IconButton } from "./ui/IconButton";
import { TreeRow } from "./ui/TreeRow";

export const editorLayers = [
  { key: "mesh", label: "editor3d.ui.layerMesh", icon: Scan },
  { key: "walkable", label: "editor3d.ui.layerWalkable", icon: Grid2X2 },
] as const;

export const backdropLayers = [
  { key: "backdrop-mesh", label: "editor3d.mapset.layerBackdropMesh", icon: Scan },
  { key: "backdrop-walkable", label: "editor3d.mapset.layerBackdropWalkable", icon: Grid2X2 },
] as const;

const roleIcons = { walkable: Layers, obstacle: Box, no_walk: Ban, ignore: Scan, none: Square };

export function Hierarchy({ objects, rooms, selected, hidden, showBackdropLayers, onSelect, onFocus, onToggle }: {
  objects: ReadonlyMap<string, NavObjectData>;
  rooms: Room[];
  selected: string | null;
  hidden: ReadonlySet<string>;
  showBackdropLayers?: boolean;
  onSelect(key: string): void;
  onFocus(key: string): void;
  onToggle(key: string): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  const [query, setQuery] = useState("");
  const visible = new Set(filterTree([
    ...[...objects].map(([key, object]) => ({ key, name: object.name, group: "object" as const })),
    ...rooms.map((room) => ({ key: roomKey(room.id), name: room.name, group: "room" as const })),
  ], query).map(({ key }) => key));

  function visibility(key: string, name: string) {
    const shown = !hidden.has(key);
    return <IconButton icon={shown ? Eye : EyeOff} label={t(shown ? "editor3d.ui.hide" : "editor3d.ui.show", { name })}
      onClick={() => onToggle(key)} />;
  }

  return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.hierarchy")}>
      <h2 className="editor-panel-heading">{t("editor3d.ui.hierarchy")}</h2>
      <label className="editor-tree-search">
        <Search aria-hidden="true" />
        <input className="editor-field" type="search" aria-label={t("editor3d.ui.search")}
          placeholder={t("editor3d.ui.search")} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      </label>
      <Foldout title={t("editor3d.ui.layers")}>
        <ul>{(showBackdropLayers ? [...editorLayers, ...backdropLayers] : editorLayers).map(({ key, label, icon }) => (
          <TreeRow key={key} name={t(label)} icon={icon} action={visibility(key, t(label))} />
        ))}</ul>
      </Foldout>
      <Foldout title={t("editor3d.ui.objects", { count: format(objects.size) })}>
        <ul>{[...objects].filter(([key]) => visible.has(key)).map(([key, object]) => (
          <TreeRow key={key} name={object.name} icon={object.occluder && object.role === "none" ? Shield : roleIcons[object.role]}
            selected={selected === key} onSelect={() => onSelect(key)} onFocus={() => onFocus(key)}
            action={visibility(key, object.name)} />
        ))}</ul>
      </Foldout>
      <Foldout title={t("editor3d.ui.rooms", { count: format(rooms.length) })} action={visibility("rooms", t("editor3d.room"))}>
        <ul>{rooms.map((room) => {
          const key = roomKey(room.id);
          return visible.has(key) && <TreeRow key={key} name={room.name} icon={MapPin}
            selected={selected === key} onSelect={() => onSelect(key)} onFocus={() => onFocus(key)} />;
        })}</ul>
      </Foldout>
    </aside>
  );
}
