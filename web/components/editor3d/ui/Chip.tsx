import type { ReactNode } from "react";

export function Chip({ tone, children }: { tone: "ok" | "warn" | "idle"; children: ReactNode }) {
  return <span className="editor-chip" data-tone={tone} role="status">{children}</span>;
}
