import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useT } from "@/lib/i18n";
import type { PresetKind } from "@/lib/navbake/editorLogic";

const presets = ["patch", "obstacle", "no_walk", "ignore", "occluder"] as const;

export function AddObjectMenu({ disabled, preset, onChoose }: {
  disabled: boolean;
  preset: PresetKind | null;
  onChoose(preset: PresetKind): void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant={preset ? "secondary" : "outline"} disabled={disabled}>{t("editor3d.add")}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {presets.map((kind) => (
          <DropdownMenuItem key={kind} onSelect={() => onChoose(kind)}>
            {t(`editor3d.preset.${kind}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
