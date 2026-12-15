import { Crosshair } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { NavCheck } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import type { Problem } from "@/lib/navbake/editorLogic";

export type ExtraProblem = {
  key: string;
  text: string;
  onFocus(): void;
};

export function ProblemsPanel({ check, problems, extra, onFocus }: {
  check?: NavCheck;
  problems: Problem[];
  extra?: ExtraProblem[];
  onFocus(problem: Problem): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  const total = problems.length + (extra?.length ?? 0);
  if (!total) {
    return <p className="text-muted-foreground">{t(check ? "editor3d.ui.noProblems" : "editor3d.ui.checkPending")}</p>;
  }
  return (
    <ul aria-label={t("editor3d.ui.problems", { count: format(total) })}>
      {problems.map((problem, index) => {
        const issue = check?.room_issues[index];
        const label = problem.kind === "island"
          ? t("editor3d.island", { area: format(problem.areaM2 ?? null, 2) })
          : issue && t(`editor3d.issue.${issue.kind}`, { name: issue.name, distance: format(issue.distance_m, 1) });
        return (
          <li key={problem.key} className="editor-problem">
            <span className="editor-problem-dot" aria-hidden="true"
              data-level={problem.kind === "disconnected" ? "error" : "warning"} />
            <span>{label}</span>
            <Button variant="ghost" size="sm"
              disabled={problem.roomId === undefined && problem.center === null} onClick={() => onFocus(problem)}>
              <Crosshair aria-hidden="true" />{t("editor3d.ui.focusProblem")}
            </Button>
          </li>
        );
      })}
      {extra?.map((item) => (
        <li key={item.key} className="editor-problem">
          <span className="editor-problem-dot" aria-hidden="true" data-level="warning" />
          <span>{item.text}</span>
          <Button variant="ghost" size="sm" onClick={item.onFocus}>
            <Crosshair aria-hidden="true" />{t("editor3d.ui.focusProblem")}
          </Button>
        </li>
      ))}
    </ul>
  );
}
