import {
  ArrowLeft, Camera, ClipboardPaste, Copy, CopyPlus, Ellipsis, Focus, MapPinPlus, MousePointer2, Move, Redo2, RotateCw, Route,
  Scaling, Scan, Scissors, Trash2, Undo2, Upload, View,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { WalkableData } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import Link from "@/lib/Link";
import { AddObjectMenu } from "./AddObjectMenu";
import type { ClickTool } from "@/lib/editorUi";
import { useWorkspacePanels } from "./EditorWorkspace";
import type { CameraAction, TransformMode, View as CameraView } from "./Viewport";
import { Chip } from "./ui/Chip";
import { IconButton } from "./ui/IconButton";
import { ToolGroup } from "./ui/ToolGroup";

const tools = [
  { mode: "select", icon: MousePointer2, key: "Q" },
  { mode: "move", icon: Move, key: "W" },
  { mode: "rotate", icon: RotateCw, key: "E" },
  { mode: "scale", icon: Scaling, key: "R" },
] as const;

const panelNames = {
  left: "editor3d.ui.hierarchy",
  right: "editor3d.ui.inspector",
  bottom: "editor3d.ui.bottom",
} as const;

type ToolbarProps = {
  areaId: string;
  servedVersion: number | null;
  calibrationHref: string | null;
  canEdit: boolean;
  available: boolean;
  disabled: boolean;
  canPlace: boolean;
  hasSelection: boolean;
  roomSelected: boolean;
  canPublish: boolean;
  undo: boolean;
  redo: boolean;
  mode: TransformMode;
  view: CameraView;
  tool: ClickTool;
  baking: boolean;
  bakeState: WalkableData["bake_state"];
  showUseMesh: boolean;
  onBack(): void;
  onUseMesh(): void;
  onMode(mode: TransformMode): void;
  onTool(tool: ClickTool): void;
  onCamera(action: CameraAction): void;
  onUndo(): void;
  onRedo(): void;
  onCopy(): void;
  onCut(): void;
  onPaste(): void;
  onDuplicate(): void;
  onDelete(): void;
  onPublish(): void;
};

export function Toolbar({
  areaId, servedVersion, calibrationHref, canEdit, available, disabled, canPlace, hasSelection,
  roomSelected, canPublish, undo, redo, mode, view, tool, baking, bakeState, showUseMesh, onBack,
  onUseMesh, onMode, onTool, onCamera, onUndo, onRedo, onCopy, onCut, onPaste, onDuplicate, onDelete, onPublish,
}: ToolbarProps) {
  const t = useT();
  const format = useFormatNumber();
  const panels = useWorkspacePanels();
  const canUseMesh = canEdit && showUseMesh;
  const calibration = canEdit ? calibrationHref : null;
  const hasMenuActions = canUseMesh || !!calibration;
  const state = baking ? "baking" : bakeState === "fresh" ? "bakeFresh"
    : bakeState === "stale" ? "bakeStale" : "bakeMissing";
  const tone = state === "bakeFresh" ? "ok" : state === "bakeStale" ? "warn" : "idle";

  function toggleTool(kind: "room" | "route" | "photo") {
    const next = tool?.kind === kind ? null : { kind };
    if (next && panels?.collapsed.right) panels.toggle("right");
    onTool(next);
  }

  return (
    <div role="toolbar" aria-label={t("editor3d.toolbar")} className="editor-toolbar">
      <ToolGroup>
        <IconButton icon={ArrowLeft} label={t("editor3d.ui.back")} onClick={onBack} />
        <div className="editor-identity">
          <strong className="truncate" title={areaId}>{areaId}</strong>
          {servedVersion !== null && <span>{t("editor3d.ui.areaVersion", { version: format(servedVersion) })}</span>}
        </div>
      </ToolGroup>
      {canEdit && <>
        <ToolGroup>
          {tools.map(({ mode: item, icon, key }) => (
            <IconButton key={item} icon={icon} label={t(`editor3d.ui.${item}`)} aria-keyshortcuts={key}
              aria-pressed={mode === item} disabled={!available || disabled || (roomSelected && item !== "move" && item !== "select")}
              onClick={() => onMode(item)} />
          ))}
        </ToolGroup>
        <ToolGroup>
          <AddObjectMenu disabled={!available || disabled || !canPlace} preset={tool?.kind === "object" ? tool.preset : null}
            onChoose={(preset) => onTool({ kind: "object", preset })} />
          <IconButton icon={MapPinPlus} label={t("editor3d.ui.addPoi")} text={t("editor3d.addRoom")}
            aria-pressed={tool?.kind === "room"} disabled={!available || disabled} onClick={() => toggleTool("room")} />
        </ToolGroup>
        <ToolGroup>
          <IconButton icon={Undo2} label={t("editor3d.ui.undo")} aria-keyshortcuts="Control+Z"
            disabled={disabled || !undo} onClick={onUndo} />
          <IconButton icon={Redo2} label={t("editor3d.ui.redo")} aria-keyshortcuts="Control+Y"
            disabled={disabled || !redo} onClick={onRedo} />
        </ToolGroup>
        <ToolGroup>
          <IconButton icon={Copy} label={t("editor3d.clipboard.copy")} aria-keyshortcuts="Control+C Meta+C"
            disabled={!available || disabled || !hasSelection} onClick={onCopy} />
          <IconButton icon={Scissors} label={t("editor3d.clipboard.cut")} aria-keyshortcuts="Control+X Meta+X"
            disabled={!available || disabled || !hasSelection} onClick={onCut} />
          <IconButton icon={ClipboardPaste} label={t("editor3d.clipboard.paste")} aria-keyshortcuts="Control+V Meta+V"
            disabled={!available || disabled} onClick={onPaste} />
          <IconButton icon={CopyPlus} label={t("editor3d.ui.duplicate")} aria-keyshortcuts="Control+D"
            disabled={disabled || !hasSelection || roomSelected} onClick={onDuplicate} />
          <IconButton icon={Trash2} label={t("editor3d.ui.delete")} aria-keyshortcuts="Delete"
            disabled={disabled || !hasSelection} onClick={onDelete} />
        </ToolGroup>
      </>}
      <ToolGroup className="editor-view-tools">
        <IconButton icon={View} label={t("editor3d.ui.perspective")} text={t("editor3d.ui.perspective")}
          aria-pressed={view === "iso"} disabled={!available} onClick={() => onCamera("iso")} />
        <IconButton icon={Scan} label={t("editor3d.ui.top")} text={t("editor3d.ui.top")}
          aria-pressed={view === "top"} disabled={!available} onClick={() => onCamera("top")} />
        <IconButton icon={Focus} label={t("editor3d.ui.focus")} aria-keyshortcuts="F"
          disabled={!hasSelection} onClick={() => onCamera("focus")} />
      </ToolGroup>
      <ToolGroup className="editor-end-tools">
        <Chip tone={tone}>{t(`editor3d.ui.${state}`)}</Chip>
        <IconButton icon={Route} label={t("editor3d.ui.route")} text={t("editor3d.ui.route")} className="editor-optional-text"
          aria-pressed={tool?.kind === "route"} disabled={!available} onClick={() => toggleTool("route")} />
        <IconButton icon={Camera} label={t("editor3d.ui.photo")} text={t("editor3d.ui.photo")} className="editor-optional-text"
          aria-pressed={tool?.kind === "photo"} disabled={!available} onClick={() => toggleTool("photo")} />
        {(hasMenuActions || panels) && <DropdownMenu>
          <DropdownMenuTrigger asChild><IconButton icon={Ellipsis} label={t("editor3d.ui.more")} /></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canUseMesh && <DropdownMenuItem disabled={disabled} onSelect={onUseMesh}>{t("editor3d.ui.useMesh")}</DropdownMenuItem>}
            {calibration && <DropdownMenuItem asChild><Link href={calibration}>{t("editor3d.ui.calibrate")}</Link></DropdownMenuItem>}
            {hasMenuActions && panels && <DropdownMenuSeparator />}
            {panels && (Object.keys(panelNames) as (keyof typeof panelNames)[]).map((panel) => (
              <DropdownMenuCheckboxItem key={panel} checked={!panels.collapsed[panel]}
                onCheckedChange={() => panels.toggle(panel)}>{t(panelNames[panel])}</DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>}
        {canEdit && <IconButton icon={Upload} label={t("editor3d.ui.publish")} text={t("editor3d.ui.publish")}
          primary disabled={disabled || !canPublish} onClick={onPublish} />}
      </ToolGroup>
    </div>
  );
}
