import { useRef, useState, type PointerEvent } from "react";
import { dragAxis } from "@/lib/editorUi";

type AxisKind = Parameters<typeof dragAxis>[2];

export function AxisField({ axis, label, kind, value, readOnly, onCommit }: {
  axis: "X" | "Y" | "Z";
  label: string;
  kind: AxisKind;
  value: number;
  readOnly?: boolean;
  onCommit(value: number): void;
}) {
  const drag = useRef<{ id: number; x: number; start: number }>(null);
  const [draft, setDraft] = useState<string | null>(null);

  function start(event: PointerEvent<HTMLSpanElement>) {
    if (readOnly || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, start: value };
    setDraft(null);
  }

  function move(event: PointerEvent<HTMLSpanElement>) {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    setDraft(String(dragAxis(current.start, event.clientX - current.x, kind)));
  }

  function end(event: PointerEvent<HTMLSpanElement>) {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
    // Simpan sekali saat seretan selesai agar undo mencatat satu perintah.
    if (!readOnly && event.type === "pointerup" && event.clientX !== current.x) {
      const next = dragAxis(current.start, event.clientX - current.x, kind);
      if (next !== value) onCommit(next);
    }
  }

  return (
    <label data-axis={axis} className="editor-axis-field" data-readonly={readOnly || undefined}>
      <span className="editor-axis-label" onPointerDown={start} onPointerMove={move}
        onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>{axis}</span>
      <input aria-label={label} type="number" step="any" className="editor-field" readOnly={readOnly}
        value={draft ?? value} onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onBlur={() => {
          if (drag.current) return;
          setDraft(null);
          if (!readOnly && draft !== null) {
            const next = draft.trim() ? Number(draft) : NaN;
            if (next !== value) onCommit(next);
          }
        }} />
    </label>
  );
}
