// Bangku replay log lapangan /nav/ dan spike WebXR (lihat docs/research/2026-12-06-bangku-replay.md).
// Pakai: node scripts/replay-logs.ts <log.json>... [--guard kunci=nilai]... [--quality kunci=nilai]...
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { normalizeLog, replaySession } from "../lib/navcore/replay.ts";

const files: string[] = [];
const guard: Record<string, number> = {};
const quality: Record<string, number> = {};
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const target = args[i] === "--guard" ? guard : args[i] === "--quality" ? quality : null;
  if (!target) {
    files.push(args[i]);
    continue;
  }
  const [key, value] = (args[++i] ?? "").split("=");
  if (!key || !Number.isFinite(Number(value))) throw new Error(`argumen tidak sah: ${args[i]}`);
  target[key] = Number(value);
}
if (!files.length) throw new Error("berikan paling sedikit satu berkas log");

const header = ["log", "fix", "terima", "tahan", "tolak", "pin s", "lompat>3m", "ganti anchor", "konten pindah"];
console.log(header.join("	"));
for (const file of files) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const entries = Array.isArray(raw) ? raw : raw.entries ?? [];
  const { metrics: m } = replaySession(normalizeLog(entries), { guard, quality });
  const name = `${basename(dirname(file))}/${basename(file)}`;
  console.log([
    name, m.fixes, m.accepted, m.held, m.rejected, m.firstPinS === null ? "-" : m.firstPinS.toFixed(1),
    m.confirmedJumps, m.anchorSwitches, m.contentMoves,
  ].join("	"));
}
