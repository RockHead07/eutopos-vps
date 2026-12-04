import { useMemo } from "react";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import type { BakeOutput } from "@/lib/navbake/bake";
import { countCells, decodeBits } from "@/lib/walkable";
import type { WalkableData } from "@/lib/api";

export type MeshDownloadProgress = {
  loaded: number;
  total: number | null;
};

export type SaveState = "saving" | "saved" | "saveError";

export function StatusBar({ result, error, baking, bakeState, download, revision, cameraSpeed, saveState, published }: {
  result?: BakeOutput;
  error?: TranslationKey;
  baking?: boolean;
  bakeState?: WalkableData["bake_state"];
  download?: MeshDownloadProgress | null;
  revision?: number;
  cameraSpeed?: number | null;
  saveState?: SaveState;
  published?: string | null;
}) {
  const t = useT();
  const format = useFormatNumber();
  const grid = result?.grid;
  const cells = useMemo(() => grid && countCells(decodeBits(grid.bits), grid.width * grid.height), [grid]);
  let progress = t("editor3d.updating");
  if (download) {
    const loadedMb = format(download.loaded / (1024 * 1024), 1);
    progress = download.total !== null
      ? t("editor3d.downloading", { loaded: loadedMb, total: format(download.total / (1024 * 1024), 1) })
      : t("editor3d.downloadingUnknown", { loaded: loadedMb });
  }
  if (revision === undefined) {
    return error !== undefined
      ? <p className="editor-panel-error" role="alert">{t(error)}</p>
      : <p role="status">{progress}</p>;
  }
  const bakeLabel = error !== undefined ? "bakeError" : baking ? "baking"
    : bakeState === "fresh" ? "bakeFresh" : bakeState === "stale" ? "bakeStale" : "bakeMissing";
  return (
    <div className="editor-status-items">
      <span role={error !== undefined ? "alert" : "status"} data-tone={error !== undefined ? "error" : undefined}
        title={error && t(error)}>{t(`editor3d.ui.${bakeLabel}`)}</span>
      <span>{t("editor3d.ui.revision", { revision: format(revision) })}</span>
      {grid && result && cells !== undefined && (
        <>
          <span>{t("editor3d.ui.grid", { width: format(grid.width), height: format(grid.height) })}</span>
          <span title={t("editor3d.baked", {
            cells: format(cells), area: format(cells * grid.cell_m ** 2, 2), floor: format(result.floorZ, 4), ms: format(result.ms),
          })}>{t("editor3d.ui.walkableCells", { count: format(cells) })}</span>
        </>
      )}
      {cameraSpeed != null && <span role="status">{t("editor3d.ui.speed", { speed: format(cameraSpeed, 1) })}</span>}
      {saveState && <span role="status" data-tone={saveState === "saveError" ? "error" : undefined}>
        {t(`editor3d.ui.${saveState}`)}
      </span>}
      {published && <span role="status">{published}</span>}
    </div>
  );
}
