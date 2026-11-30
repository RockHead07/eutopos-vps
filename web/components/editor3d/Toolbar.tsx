import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { AddObjectMenu } from "./AddObjectMenu";
import type { ClickTool } from "./Editor3D";
import type { CameraAction, TransformMode, View } from "./Viewport";

export function Toolbar({ canEdit, disabled, canPlace, hasSelection, undo, redo, mode, view,
  roomSelected, canPublish, tool, onMode, onTool, onCamera, onUndo, onRedo, onDuplicate, onDelete, onPublish }: {
  canEdit: boolean;
  disabled: boolean;
  canPlace: boolean;
  hasSelection: boolean;
  roomSelected: boolean;
  canPublish: boolean;
  undo: boolean;
  redo: boolean;
  mode: TransformMode;
  view: View;
  tool: ClickTool;
  onMode(mode: TransformMode): void;
  onTool(tool: ClickTool): void;
  onCamera(action: CameraAction): void;
  onUndo(): void;
  onRedo(): void;
  onDuplicate(): void;
  onDelete(): void;
  onPublish(): void;
}) {
  const t = useT();
  return (
    <div role="toolbar" aria-label={t("editor3d.toolbar")} className="flex flex-wrap items-center gap-1.5">
      {canEdit && (
        <>
          {(["move", "rotate", "scale"] as const).map((item, index) => (
            <Button key={item} size="sm" aria-pressed={mode === item} aria-keyshortcuts={["W", "E", "R"][index]}
              variant={mode === item ? "default" : "outline"} disabled={disabled || (roomSelected && item !== "move")} onClick={() => onMode(item)}>
              {t(`editor3d.${item}`)}
            </Button>
          ))}
          <AddObjectMenu disabled={disabled || !canPlace} preset={tool?.kind === "object" ? tool.preset : null}
            onChoose={(preset) => onTool({ kind: "object", preset })} />
          <Button size="sm" variant={tool?.kind === "room" ? "secondary" : "outline"} aria-pressed={tool?.kind === "room"}
            disabled={disabled} onClick={() => onTool(tool?.kind === "room" ? null : { kind: "room" })}>
            {t("editor3d.addRoom")}
          </Button>
          <Button size="sm" variant="outline" aria-keyshortcuts="Control+Z" disabled={disabled || !undo} onClick={onUndo}>{t("editor3d.undo")}</Button>
          <Button size="sm" variant="outline" aria-keyshortcuts="Control+Y" disabled={disabled || !redo} onClick={onRedo}>{t("editor3d.redo")}</Button>
          <Button size="sm" variant="outline" aria-keyshortcuts="Control+D" disabled={disabled || !hasSelection || roomSelected} onClick={onDuplicate}>{t("editor3d.duplicate")}</Button>
          <Button size="sm" variant="outline" aria-keyshortcuts="Delete" disabled={disabled || !hasSelection} onClick={onDelete}>{t("editor3d.delete")}</Button>
        </>
      )}
      <Button size="sm" variant={tool?.kind === "route" ? "secondary" : "outline"} aria-pressed={tool?.kind === "route"}
        onClick={() => onTool(tool?.kind === "route" ? null : { kind: "route" })}>
        {t("area.testRouteBtn")}
      </Button>
      <Button size="sm" variant={tool?.kind === "photo" ? "secondary" : "outline"} aria-pressed={tool?.kind === "photo"}
        onClick={() => onTool(tool?.kind === "photo" ? null : { kind: "photo" })}>
        {t("area.scanPhoto")}
      </Button>
      <div className="ml-auto flex gap-1.5">
        <Button size="sm" variant={view === "top" ? "default" : "outline"} aria-pressed={view === "top"} onClick={() => onCamera("top")}>{t("editor3d.top")}</Button>
        <Button size="sm" variant={view === "iso" ? "default" : "outline"} aria-pressed={view === "iso"} onClick={() => onCamera("iso")}>{t("editor3d.iso")}</Button>
        <Button size="sm" variant="outline" aria-keyshortcuts="F" disabled={!hasSelection} onClick={() => onCamera("focus")}>{t("editor3d.focus")}</Button>
      </div>
      {canEdit && <Button size="sm" disabled={disabled || !canPublish} onClick={onPublish}>{t("editor3d.publishOpen")}</Button>}
    </div>
  );
}
