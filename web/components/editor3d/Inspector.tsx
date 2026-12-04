import { useState } from "react";
import { Box, Eye, EyeOff, MapPin, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Room, XY } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import { allowedRoles, validObject } from "@/lib/navbake/editorLogic";
import type { NavObjectInput } from "@/lib/navbake/commands";
import type { NavObjectData } from "@/lib/navbake/types";
import { AxisField } from "./ui/AxisField";
import { Foldout } from "./ui/Foldout";

export type RoomNameError = {
  key: "editor3d.roomNameInvalid" | "editor3d.roomNameTaken";
  name: string;
};

const axes = ["X", "Y", "Z"] as const;

function NameField({ value, canEdit, onCommit }: { value: string; canEdit: boolean; onCommit(name: string): boolean }) {
  const t = useT();
  return (
    <label className="editor-form-field">
      {t("editor3d.name")}
      <input key={value} className="editor-field" readOnly={!canEdit} defaultValue={value}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onBlur={(event) => {
          const input = event.currentTarget;
          const raw = input.value.trim();
          if (canEdit && raw !== value && !onCommit(raw)) input.value = value;
        }} />
    </label>
  );
}

function NewRoom({ point, canEdit, onSave, onCancel }: {
  point: XY;
  canEdit: boolean;
  onSave(name: string): RoomNameError | null;
  onCancel(): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  const [name, setName] = useState("");
  const [error, setError] = useState<RoomNameError | null>(null);
  return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
      <h2 className="editor-panel-heading"><MapPin aria-hidden="true" />{t("editor3d.newRoom")}</h2>
      <form className="editor-form" onSubmit={(event) => { event.preventDefault(); setError(onSave(name)); }}>
        <p className="text-muted-foreground">{t("area.startPoint", { x: format(point[0], 2), y: format(point[1], 2) })}</p>
        <label className="editor-form-field">
          {t("editor3d.name")}
          <input autoFocus className="editor-field" value={name} aria-invalid={!!error}
            onChange={(event) => setName(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Escape") onCancel(); }} />
        </label>
        {error && <p role="alert" className="editor-panel-error">{t(error.key, { name: error.name })}</p>}
        <div className="editor-panel-actions">
          <Button type="submit" size="sm" disabled={!canEdit}>{t("area.save")}</Button>
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>{t("editor3d.cancel")}</Button>
        </div>
      </form>
    </aside>
  );
}

export function Inspector({
  object, room, pendingRoom, canEdit, hidden, onToggleVisibility,
  onEdit, onMoveRoom, onDelete, onCreateRoom, onCancelRoom, onRenameRoom,
}: {
  object?: NavObjectData;
  room?: Room;
  pendingRoom: XY | null;
  canEdit: boolean;
  hidden: boolean;
  onToggleVisibility(): void;
  onEdit(patch: Partial<NavObjectInput>): void;
  onMoveRoom(point: XY): void;
  onDelete(): void;
  onCreateRoom(name: string): RoomNameError | null;
  onCancelRoom(): void;
  onRenameRoom(name: string): RoomNameError | null;
}) {
  const t = useT();
  const [invalid, setInvalid] = useState(false);
  const [nameError, setNameError] = useState<RoomNameError | null>(null);
  function commit(patch: Partial<NavObjectInput>) {
    if (!canEdit || !object) return false;
    const valid = validObject({ ...object, ...patch });
    setInvalid(!valid);
    if (valid) onEdit(patch);
    return valid;
  }

  const remove = canEdit && (
    <div className="editor-panel-actions">
      <Button size="sm" variant="destructive" onClick={onDelete}>{t("editor3d.delete")}</Button>
    </div>
  );
  const position = t("editor3d.ui.position");
  if (pendingRoom) return <NewRoom point={pendingRoom} canEdit={canEdit} onSave={onCreateRoom} onCancel={onCancelRoom} />;
  if (room) return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
      <h2 className="editor-panel-heading"><MapPin aria-hidden="true" /><span className="truncate">{room.name}</span></h2>
      <p className="editor-panel-type">{t("editor3d.room")}</p>
      <Foldout title={t("editor3d.ui.general")}>
        <NameField value={room.name} canEdit={canEdit} onCommit={(name) => {
          const error = onRenameRoom(name);
          setNameError(error);
          return !error;
        }} />
        {nameError && <p role="alert" className="editor-panel-error">{t(nameError.key, { name: nameError.name })}</p>}
      </Foldout>
      <Foldout title={t("editor3d.ui.transform")}>
        <fieldset className="editor-axis-row">
          <legend>{position}</legend>
          {(["x", "y"] as const).map((axis) => (
            <AxisField key={axis} axis={axis === "x" ? "X" : "Y"}
              label={t("editor3d.axis", { label: position, axis: axis.toUpperCase() })}
              kind="position" value={room[axis]} readOnly={!canEdit} onCommit={(value) => {
                const valid = Number.isFinite(value);
                setInvalid(!valid);
                if (valid) onMoveRoom(axis === "x" ? [value, room.y] : [room.x, value]);
              }} />
          ))}
        </fieldset>
        {invalid && <p role="alert" className="editor-panel-error">{t("editor3d.invalidPosition")}</p>}
      </Foldout>
      {remove}
    </aside>
  );
  if (!object) return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
      <h2 className="editor-panel-heading">{t("editor3d.ui.inspector")}</h2>
      <p className="editor-panel-type">{t("editor3d.ui.inspectorEmpty")}</p>
    </aside>
  );
  const plane = object.shape === "plane";
  const Icon = plane ? Square : Box;
  function vector(field: "center" | "size", title: string) {
    const values = object![field];
    return (
      <fieldset className="editor-axis-row">
        <legend>{title}</legend>
        {axes.map((axis, i) => (
          <AxisField key={axis} axis={axis} label={t("editor3d.axis", { label: title, axis })}
            kind={field === "center" ? "position" : "size"} value={values[i]}
            readOnly={!canEdit || (plane && axis === "Z")} onCommit={(value) => {
              const next: NavObjectData["size"] = [...values];
              next[i] = value;
              commit({ [field]: next });
            }} />
        ))}
      </fieldset>
    );
  }

  const rotation = t("editor3d.ui.rotation");
  const visibility = t(hidden ? "editor3d.ui.show" : "editor3d.ui.hide", { name: object.name });
  return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.inspector")}>
      <h2 className="editor-panel-heading"><Icon aria-hidden="true" /><span className="truncate">{object.name}</span></h2>
      <p className="editor-panel-type">{t(plane ? "editor3d.plane" : "editor3d.box")}</p>
      <Foldout title={t("editor3d.ui.general")}>
        <NameField value={object.name} canEdit={canEdit} onCommit={(name) => commit({ name })} />
        <label className="editor-form-field">
          {t("editor3d.ui.role")}
          <select className="editor-field" disabled={!canEdit} value={object.role}
            onChange={(event) => commit({ role: event.currentTarget.value as NavObjectData["role"] })}>
            {allowedRoles(object.shape).map((role) => <option key={role} value={role}>{t(`editor3d.role.${role}`)}</option>)}
          </select>
        </label>
        <label className="editor-check-field">
          <input type="checkbox" disabled={!canEdit} checked={object.occluder}
            onChange={(event) => commit({ occluder: event.currentTarget.checked })} />
          {t("editor3d.ui.occluder")}
        </label>
      </Foldout>
      <Foldout title={t("editor3d.ui.transform")}>
        {vector("center", position)}
        <fieldset className="editor-axis-row">
          <legend>{rotation}</legend>
          {axes.map((axis) => <AxisField key={axis} axis={axis} label={t("editor3d.axis", { label: rotation, axis })}
            kind="rotation" value={axis === "Z" ? object.yaw_deg : 0} readOnly={!canEdit || axis !== "Z"}
            onCommit={(yaw_deg) => commit({ yaw_deg })} />)}
        </fieldset>
        {vector("size", t("editor3d.ui.size"))}
      </Foldout>
      <Foldout title={t("editor3d.ui.appearance")}>
        <Button size="sm" variant="ghost" title={visibility} onClick={onToggleVisibility}>
          {hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          {t(hidden ? "editor3d.ui.objectHidden" : "editor3d.ui.objectShown")}
        </Button>
      </Foldout>
      {invalid && <p role="alert" className="editor-panel-error">{t("editor3d.invalidObject")}</p>}
      {remove}
    </aside>
  );
}
