import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ApiError, navApi, type NavGrid } from "@/lib/api";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { reportEditorError } from "@/lib/editorUi";
import { publishSummary } from "@/lib/navbake/editorLogic";

export function PublishDialog({ areaId, grid, source, problems, onClose, onPublish, onReload }: {
  areaId: string;
  grid: NavGrid;
  source: "scan" | "mesh";
  problems: number;
  onClose(): void;
  onPublish(): Promise<void>;
  onReload(): void;
}) {
  const t = useT();
  const number = useFormatNumber();
  const [summary, setSummary] = useState<ReturnType<typeof publishSummary>>();
  const [error, setError] = useState<TranslationKey>();
  const [conflict, setConflict] = useState(false);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    let disposed = false;
    void navApi.published(areaId).then(({ walkable }) => {
      if (!disposed) setSummary(publishSummary(walkable, grid));
    }).catch((err) => {
      if (!disposed) setError(reportEditorError("preview", err));
    });
    return () => { disposed = true; };
  }, [areaId, grid]);

  async function confirm() {
    if (!summary || publishing || conflict || source === "scan") return;
    setPublishing(true);
    setError(undefined);
    try {
      await onPublish();
      onClose();
    } catch (err) {
      setConflict(err instanceof ApiError && err.status === 409);
      setError(reportEditorError("publish", err));
    } finally {
      setPublishing(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !publishing) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("editor3d.publishTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("editor3d.publishProblems", { count: number(problems) })}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2 text-sm">
          {summary?.kind === "diff" ? (
            <p>{t("editor3d.publishDelta", { added: number(summary.added), removed: number(summary.removed) })}</p>
          ) : summary ? <p>{t(`editor3d.publish.${summary.kind}`)}</p>
            : !error && <p>{t("generic.loading")}</p>}
          {source === "scan" && <p>{t("editor3d.publishScanWarning")}</p>}
          {error && <p className="error" role="alert">{t(error)}</p>}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={publishing}>{t("editor3d.cancel")}</AlertDialogCancel>
          {conflict && <Button variant="outline" onClick={onReload}>{t("editor3d.reload")}</Button>}
          <Button disabled={!summary || publishing || conflict || source === "scan"} onClick={() => void confirm()}>
            {t(publishing ? "editor3d.publishing" : "editor3d.publishConfirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
