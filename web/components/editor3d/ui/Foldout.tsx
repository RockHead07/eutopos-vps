import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

export function Foldout({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="editor-foldout">
      <details open>
        <summary className={action ? "editor-foldout-with-action" : undefined}>
          <ChevronRight aria-hidden="true" />
          <span className="truncate">{title}</span>
        </summary>
        <div className="editor-foldout-content">{children}</div>
      </details>
      {action && <div className="editor-foldout-action">{action}</div>}
    </div>
  );
}
