import type { ReactNode } from "react";
import { useWorkspacePanels } from "@/components/editor3d/EditorWorkspace";
import { Tabs } from "@/components/editor3d/ui/Tabs";
import { useFormatNumber, useT } from "@/lib/i18n";

export function MapSetBottom({ registration, problems, count }: { registration: ReactNode; problems: ReactNode; count: number }) {
  const t = useT();
  const number = useFormatNumber();
  const panels = useWorkspacePanels();
  return <Tabs label={t("editor3d.ui.bottom")} collapsed={panels?.collapsed.bottom ?? false}
    onReveal={() => panels?.open("bottom")} tabs={[
      { id: "registration", label: t("editor3d.mapset.registrationTab"), content: registration },
      { id: "problems", label: t("editor3d.ui.problems", { count: number(count) }), content: problems },
    ]} />;
}
