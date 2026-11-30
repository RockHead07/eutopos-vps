import { Button } from "@/components/ui/button";
import type { NavCheck } from "@/lib/api";
import { useFormatNumber, useT } from "@/lib/i18n";
import type { Problem } from "@/lib/navbake/editorLogic";

export function ProblemsPanel({ check, problems, onFocus }: {
  check?: NavCheck;
  problems: Problem[];
  onFocus(problem: Problem): void;
}) {
  const t = useT();
  const format = useFormatNumber();
  return (
    <section aria-label={t("editor3d.problemPanel")} className="space-y-1 border-b border-border pb-2">
      <h3 className="text-xs font-semibold">
        {check ? t("editor3d.problems", { count: problems.length }) : t("editor3d.problemPanel")}
      </h3>
      <ul>
        {problems.map((problem, index) => {
          const issue = check?.room_issues[index];
          const label = problem.kind === "island"
            ? t("editor3d.island", { area: format(problem.areaM2 ?? null, 2) })
            : issue && t(`editor3d.issue.${issue.kind}`, { name: issue.name, distance: format(issue.distance_m, 1) });
          return (
            <li key={problem.key}>
              <Button variant="ghost" size="sm" className="h-auto w-full justify-start whitespace-normal px-1 py-1 text-left text-xs"
                disabled={problem.roomId === undefined && problem.center === null} onClick={() => onFocus(problem)}>
                <span aria-hidden="true">{problem.kind === "island" ? "◇" : "⚠"}</span>
                <span>{label}</span>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
