"use client";

// Panel log ala terminal untuk uji di lapangan: ringkasan uji di atas (pin, diterima/ditahan/ditolak, waktu
// lokalisasi dipecah server dan jaringan, tiba) lalu baris per entri, terbaru di bawah. Isinya sama dengan berkas
// "Unduh log", hanya diringkas (lib/navcore/logview.ts). Dipakai di HUD AR dan di halaman setelah sesi berakhir.
import { useEffect, useMemo, useRef } from "react";
import { formatLogEntry, formatSummary, summarizeLog, type LogLine, type LogTone } from "@/lib/navcore/logview";

const MAX_LINES = 80;
const TONE_CLASS: Record<LogTone, string> = {
  ok: "text-emerald-300",
  warn: "text-amber-300",
  bad: "text-red-400",
  info: "text-zinc-300",
};

export function NavLogPanel({ entries, version, title, className = "" }: {
  entries: readonly Record<string, unknown>[];
  /** Jumlah entri saat ini; panel menghitung ulang hanya bila berubah (array log sama, isinya bertambah). */
  version: number;
  title: string;
  className?: string;
}) {
  const { summary, lines } = useMemo(() => {
    const first = entries.find((e) => typeof e.time === "string");
    const t0 = first ? Date.parse(first.time as string) : 0;
    const formatted = entries.map((e) => formatLogEntry(e, t0)).filter((l): l is LogLine => l !== null);
    formatted.sort((a, b) => a.atS - b.atS);
    return { summary: formatSummary(summarizeLog(entries)), lines: formatted.slice(-MAX_LINES) };
  }, [entries, version]);

  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [lines]);

  return (
    <section aria-label={title}
      className={`flex flex-col overflow-hidden rounded-md bg-black/85 font-mono text-[11px] leading-snug text-zinc-100 ${className}`}>
      <div className="border-b border-white/15 px-2 py-1.5">
        {summary.map((line, i) => (
          <div key={i} className={i === 0 ? "font-semibold text-white" : "text-zinc-300"}>{line}</div>
        ))}
      </div>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-1" role="log" aria-live="polite">
        {lines.map((line, i) => (
          <div key={i} className="flex gap-2 whitespace-pre-wrap tabular-nums">
            <span className="shrink-0 text-zinc-500">{line.atS.toFixed(1).replace(".", ",").padStart(5)}</span>
            <span className="w-14 shrink-0 text-zinc-400">{line.tag}</span>
            <span className={TONE_CLASS[line.tone]}>{line.text}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
