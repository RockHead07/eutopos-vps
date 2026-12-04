import type { ReactNode } from "react";

export function ToolGroup({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`editor-tool-group ${className}`}>{children}</div>;
}
