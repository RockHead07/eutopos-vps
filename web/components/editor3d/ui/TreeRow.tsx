import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function TreeRow({ name, icon: Icon, selected, onSelect, onFocus, action }: {
  name: string;
  icon: LucideIcon;
  selected?: boolean;
  onSelect?(): void;
  onFocus?(): void;
  action?: ReactNode;
}) {
  const label = <><Icon aria-hidden="true" /><span className="truncate" title={name}>{name}</span></>;
  return (
    <li className="editor-tree-row" data-selected={selected || undefined}>
      {onSelect
        ? <button type="button" aria-pressed={selected} className="editor-tree-label"
            onClick={onSelect} onDoubleClick={onFocus}>{label}</button>
        : <span className="editor-tree-label">{label}</span>}
      {action}
    </li>
  );
}
