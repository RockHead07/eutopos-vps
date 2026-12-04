import type { ReactNode } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";

type Tab = { id: string; label: string; content: ReactNode };

export function Tabs({ label, tabs, collapsed, onReveal }: {
  label: string;
  tabs: Tab[];
  collapsed: boolean;
  onReveal(): void;
}) {
  return (
    <TabsPrimitive.Root className="editor-tabs" defaultValue={tabs[0]?.id} onValueChange={onReveal}>
      <TabsPrimitive.List aria-label={label} className="editor-tab-list">
        {tabs.map(({ id, label: title }) => (
          <TabsPrimitive.Trigger key={id} value={id} onClick={onReveal}>{title}</TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      <div className="editor-tab-body" hidden={collapsed}>
        {tabs.map(({ id, content }) => (
          <TabsPrimitive.Content className="editor-tab-content" key={id} value={id}>{content}</TabsPrimitive.Content>
        ))}
      </div>
    </TabsPrimitive.Root>
  );
}
