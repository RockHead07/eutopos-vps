import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { areaApi } from "@/lib/api";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { publishBlock, publishFailure, type RoomChange } from "@/lib/mapset/rooms";

export type RoomBatch = { entryId: number; areaId: string; label: string; change: RoomChange }[];

export function PublishRoomsDialog({ batch, onClose, onFinish, onEdit }: {
  batch: RoomBatch;
  onClose(): void;
  onFinish(): void;
  onEdit(entryId: number): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  const [publishing, setPublishing] = useState(false);
  const [results, setResults] = useState<Record<number, TranslationKey | null>>({});
  const done = batch.every(row => row.entryId in results);

  async function confirm() {
    if (publishing || done) return;
    setPublishing(true);
    for (const { entryId, areaId } of batch) {
      let reason: TranslationKey | null;
      try {
        reason = publishBlock(await areaApi.walkable(areaId));
        if (!reason) await areaApi.publish(areaId);
      } catch (err) {
        reason = publishFailure(err);
      }
      setResults(old => ({ ...old, [entryId]: reason }));
    }
    setPublishing(false);
    onFinish();
  }

  return <AlertDialog open onOpenChange={open => { if (!open && !publishing) onClose(); }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t("editor3d.mapset.publishRooms", { count: number(batch.length) })}</AlertDialogTitle>
        <AlertDialogDescription>{t("editor3d.mapset.roomsPublishNote")}</AlertDialogDescription>
      </AlertDialogHeader>
      <ul className="max-h-[55vh] space-y-3 overflow-auto text-sm" aria-live="polite">
        {batch.map(({ entryId, label, change }) => {
          const reason = results[entryId];
          return <li key={entryId}>
            <strong>{label}</strong>
            <p>{t("editor3d.mapset.roomsDelta", {
              added: number(change.added), changed: number(change.changed), removed: number(change.removed),
            })}</p>
            {reason === null && <p>{t("editor3d.mapset.roomsPublished")}</p>}
            {reason && <>
              <p className="error">{t(reason)}</p>
              <Button variant="outline" size="sm" disabled={publishing} onClick={() => onEdit(entryId)}>
                {t("editor3d.mapset.editLabel", { label })}
              </Button>
            </>}
          </li>;
        })}
      </ul>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={publishing}>{t(done ? "editor3d.mapset.roomsClose" : "editor3d.cancel")}</AlertDialogCancel>
        {!done && <Button disabled={publishing} onClick={() => void confirm()}>
          {t(publishing ? "editor3d.publishing" : "editor3d.publishConfirm")}
        </Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
