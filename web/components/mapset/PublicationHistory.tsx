import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogTitle } from "@/components/ui/alert-dialog";
import type { Publication } from "@/lib/api";
import { useFormatDate, useT } from "@/lib/i18n";

export function PublicationHistory({ rows, disabled, restore }: {
  rows: Publication[]; disabled: boolean; restore(id: number): void;
}) {
  const [open, setOpen] = useState(false);
  const t = useT();
  const date = useFormatDate();
  if (!rows.length) return null;
  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t("editor3d.mapset.pubHistory")}</Button>
    {!rows[0].active && <strong>{t("editor3d.mapset.older")}</strong>}
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent>
        <AlertDialogTitle>{t("editor3d.mapset.pubHistory")}</AlertDialogTitle>
        <AlertDialogDescription>{t("editor3d.mapset.restoredNote")}</AlertDialogDescription>
        <ul className="max-h-[60vh] overflow-auto text-sm">
          {rows.map(p => <li key={p.id} className="flex items-center justify-between gap-3 border-b py-2">
            <span>#{p.id} · {date(p.published_at)}</span>
            {p.active ? <strong>{t("editor3d.mapset.activePub")}</strong> :
              <Button size="sm" disabled={disabled} onClick={() => { setOpen(false); restore(p.id); }}>
                {t("editor3d.mapset.restore")}
              </Button>}
          </li>)}
        </ul>
        <AlertDialogCancel>{t("editor3d.mapset.roomsClose")}</AlertDialogCancel>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
