import { useFormatNumber, useT } from "@/lib/i18n";
import type { BakeOutput } from "@/lib/navbake/bake";
import { countCells, decodeBits } from "@/lib/walkable";
import type { WalkableData } from "@/lib/api";

export function StatusBar({ result, error, bakeState }: {
  result?: BakeOutput;
  error?: string;
  bakeState?: WalkableData["bake_state"];
}) {
  const t = useT();
  const format = useFormatNumber();
  let label = t("editor3d.updating");
  if (result) {
    const { grid } = result;
    const cells = countCells(decodeBits(grid.bits), grid.width * grid.height);
    label = t("editor3d.baked", {
      cells: format(cells),
      area: format(cells * grid.cell_m ** 2, 2),
      floor: format(result.floorZ, 4),
      ms: format(result.ms),
    });
  }
  return error !== undefined ? (
    <p className="error" role="alert">{t("editor3d.error", { message: error })}</p>
  ) : (
    <div className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
      <p role="status">{label}</p>
      {bakeState && <p role="status">{t(`editor3d.bakeState.${bakeState}`)}</p>}
    </div>
  );
}
