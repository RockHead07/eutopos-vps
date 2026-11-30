import { useT } from "@/lib/i18n";
import { allowedRoles, validObject } from "@/lib/navbake/editorLogic";
import type { NavObjectInput } from "@/lib/navbake/commands";
import type { NavObjectData } from "@/lib/navbake/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useState } from "react";
import type { Room, XY } from "@/lib/api";

function NewRoom({ point, canEdit, onSave, onCancel }: {
  point: XY;
  canEdit: boolean;
  onSave(name: string): string | null;
  onCancel(): void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <aside aria-label={t("editor3d.inspector")} className="min-w-0 space-y-3 rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{t("editor3d.newRoom")}</h2>
      <p className="text-xs text-muted-foreground">X {point[0]}, Y {point[1]}</p>
      <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        setError(onSave(name));
      }}>
        <label className="grid gap-1 text-xs">
          {t("editor3d.name")}
          <Input autoFocus className="h-8 px-2 text-xs" value={name} aria-invalid={!!error}
            onChange={(event) => setName(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Escape") onCancel(); }} />
        </label>
        {error && <p role="alert" className="error text-xs">{error}</p>}
        <div className="flex gap-2">
          <Button size="sm" type="submit" disabled={!canEdit}>{t("area.save")}</Button>
          <Button size="sm" type="button" variant="outline" onClick={onCancel}>{t("editor3d.cancel")}</Button>
        </div>
      </form>
    </aside>
  );
}

export function Inspector({
  object, room, pendingRoom, canEdit, onEdit, onMoveRoom, onDelete, onCreateRoom, onCancelRoom, onRenameRoom,
}: {
  object?: NavObjectData;
  room?: Room;
  pendingRoom: XY | null;
  canEdit: boolean;
  onEdit(patch: Partial<NavObjectInput>): void;
  onMoveRoom(point: XY): void;
  onDelete(): void;
  onCreateRoom(name: string): string | null;
  onCancelRoom(): void;
  onRenameRoom(name: string): string | null;
}) {
  const t = useT();
  const [invalid, setInvalid] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const commit = (patch: Partial<NavObjectInput>) => {
    if (!canEdit || !object) return false;
    if (!validObject({ ...object, ...patch })) {
      setInvalid(true);
      return false;
    }
    setInvalid(false);
    onEdit(patch);
    return true;
  };
  function field(
    label: string, value: string | number, onCommit: (input: string) => boolean,
    locked = false,
  ) {
    const numeric = typeof value === "number";
    return (
      <label key={label} className="grid min-w-0 gap-1 text-xs">
        {label}
        <Input className="h-8 min-w-0 px-2 text-xs"
          type={numeric ? "number" : "text"} step={numeric ? "any" : undefined}
          readOnly={!canEdit || locked} defaultValue={value}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          onBlur={(event) => {
            const input = event.currentTarget;
            const raw = input.value.trim();
            if (!canEdit || locked || raw === String(value)) return;
            if (!onCommit(raw)) input.value = String(value);
          }} />
      </label>
    );
  }
  if (pendingRoom) return <NewRoom point={pendingRoom} canEdit={canEdit} onSave={onCreateRoom} onCancel={onCancelRoom} />;
  if (room) return (
    <aside aria-label={t("editor3d.inspector")} className="min-w-0 space-y-3 rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{t("editor3d.inspector")}</h2>
      <p className="text-xs text-muted-foreground">{t("editor3d.room")}</p>
      {field(t("editor3d.name"), room.name, (raw) => {
        const error = onRenameRoom(raw);
        setNameError(error);
        return !error;
      })}
      {nameError && <p role="alert" className="error text-xs">{nameError}</p>}
      <div className="grid grid-cols-2 gap-2">
        {(["x", "y"] as const).map((axis) => field(
          t("editor3d.axis", { label: t("editor3d.position"), axis: axis.toUpperCase() }), room[axis], (raw) => {
            const value = raw ? Number(raw) : NaN;
            if (!Number.isFinite(value)) {
              setInvalid(true);
              return false;
            }
            setInvalid(false);
            onMoveRoom(axis === "x" ? [value, room.y] : [room.x, value]);
            return true;
          },
        ))}
      </div>
      {invalid && <p role="alert" className="error text-xs">{t("editor3d.invalidPosition")}</p>}
      {canEdit && <Button size="sm" variant="destructive" onClick={onDelete}>{t("editor3d.delete")}</Button>}
    </aside>
  );
  if (!object) return (
    <aside aria-label={t("editor3d.inspector")} className="rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{t("editor3d.inspector")}</h2>
      <p className="mt-2 text-xs text-muted-foreground">{t("editor3d.noSelection")}</p>
    </aside>
  );
  const plane = object.shape === "plane";
  function vector(fieldName: "center" | "size", label: string) {
    return (
      <fieldset className="grid grid-cols-3 gap-1">
        <legend className="mb-1 text-xs font-semibold">{label}</legend>
        {(["X", "Y", "Z"] as const).map((axis, i) => field(
          t("editor3d.axis", { label, axis }),
          object![fieldName][i],
          (raw) => {
            const values = [...object![fieldName]] as NavObjectData["size"];
            values[i] = raw ? Number(raw) : NaN;
            return commit({ [fieldName]: values });
          }, plane && i === 2,
        ))}
      </fieldset>
    );
  }
  return (
    <aside aria-label={t("editor3d.inspector")} className="min-w-0 space-y-3 rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{t("editor3d.inspector")}</h2>
      <p className="text-xs text-muted-foreground">{t(plane ? "editor3d.plane" : "editor3d.box")}</p>
      {field(t("editor3d.name"), object.name, (name) => commit({ name }))}
      {vector("center", t("editor3d.position"))}
      {vector("size", t("editor3d.size"))}
      {field(t("editor3d.yaw"), object.yaw_deg, (raw) => commit({ yaw_deg: raw ? Number(raw) : NaN }))}
      <fieldset className="space-y-1 text-xs" disabled={!canEdit}>
        <legend className="mb-1 font-semibold">{t("editor3d.role")}</legend>
        {allowedRoles(object.shape).map((role) => (
          <label key={role} className="flex items-center gap-2">
            <input type="radio" name="editor3d-role" checked={object.role === role} onChange={() => commit({ role })} />
            {t(`editor3d.role.${role}`)}
          </label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" disabled={!canEdit} checked={object.occluder} onChange={(event) => commit({ occluder: event.target.checked })} />
        {t("editor3d.occluder")}
      </label>
      {invalid && <p role="alert" className="error text-xs">{t("editor3d.invalidObject")}</p>}
      {canEdit && <Button size="sm" variant="destructive" onClick={onDelete}>{t("editor3d.delete")}</Button>}
    </aside>
  );
}
