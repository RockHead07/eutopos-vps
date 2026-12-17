// Panel log ala terminal di /nav/: mengubah entri log sesi (sama dengan isi "Unduh log") menjadi baris pendek dan
// ringkasan uji, supaya hasil uji terbaca langsung di HP tanpa menarik berkas lewat adb. Waktu bolak-balik
// lokalisasi dipecah menjadi waktu server (t_s.total dari respons) dan sisanya (jaringan dan antrean), karena uji
// 5 Des 2026 menunjukkan server hanya 0,3 s padahal bolak-balik sampai 23,8 s.

export type LogEntryLike = Record<string, unknown>;
export type LogTone = "ok" | "warn" | "bad" | "info";
export type LogLine = { atS: number; tag: string; text: string; tone: LogTone };
export type LogSummary = {
  target: string | null;
  firstPinS: number | null;
  fixes: number;
  accepted: number;
  held: number;
  rejected: number;
  medianLatencyS: number | null;
  medianServerS: number | null;
  medianNetworkS: number | null;
  arrived: { atS: number; distanceM: number } | null;
  fps: number | null;
};

/** Selisih bolak-balik dan waktu server di atas ini ditandai "jaringan lambat". */
export const SLOW_NETWORK_S = 2;

const LOCALIZE_MODES = new Set(["single", "multi"]);

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
const obj = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const comma = (value: number, digits: number) => value.toFixed(digits).replace(".", ",");

/** Petunjuk HUD saat lompatan ditahan karena dikonfirmasi dari sudut pandang yang sama (guard reason same_view). */
export function sameViewHint(reason: string | null): string {
  return reason === "same_view" ? " Geser 1 m atau putar HP 30 derajat untuk memastikan." : "";
}

export function formatSeconds(seconds: number | null): string {
  return seconds === null ? "-" : `${comma(seconds, 1)} s`;
}

function timeMs(entry: LogEntryLike): number | null {
  const raw = str(entry.time);
  const ms = raw === null ? NaN : Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function latencyS(entry: LogEntryLike): number | null {
  const ms = num(entry.latencyMs);
  return ms === null ? null : ms / 1000;
}

function serverS(entry: LogEntryLike): number | null {
  return num(obj(entry.serverSeconds)?.total);
}

function networkS(entry: LogEntryLike): number | null {
  const total = latencyS(entry), server = serverS(entry);
  return total === null || server === null ? null : Math.max(0, total - server);
}

/** Entri lokalisasi dicap saat jawabannya tiba (pin bergeser saat itu); entri lain saat dicatat. */
function eventMs(entry: LogEntryLike): number | null {
  const start = timeMs(entry);
  if (start === null) return null;
  return LOCALIZE_MODES.has(String(entry.mode)) ? start + (num(entry.latencyMs) ?? 0) : start;
}

type Verdict = "accepted" | "held" | "rejected" | "error" | "cancelled";

function verdictOf(entry: LogEntryLike): { verdict: Verdict; text: string } {
  const status = str(entry.status) ?? "tanpa_status";
  const guard = obj(entry.guard), quality = obj(entry.quality);
  if (status === "sesi_berakhir") return { verdict: "cancelled", text: "dibatalkan, sesi berakhir" };
  if (status === "batas_waktu") return { verdict: "error", text: "batas waktu habis" };
  if (status === "galat_permintaan" || status.startsWith("http_") || status === "respons_tidak_valid") {
    return { verdict: "error", text: `permintaan gagal (${status})` };
  }
  if (status === "basi_tracking") return { verdict: "rejected", text: "diabaikan, tracking direset" };
  if (typeof entry.gate === "string") return { verdict: "rejected", text: `ditolak: ${entry.gate}` };
  if (entry.accepted === true) {
    const jump = num(guard?.jumpM) ?? 0;
    return { verdict: "accepted", text: jump >= 0.01 ? `DITERIMA, geser ${comma(jump, 2)} m` : "DITERIMA" };
  }
  if (guard) {
    const jump = num(guard.jumpM);
    const decision = str(guard.decision) ?? "ditahan";
    const why = guard.reason === "same_view" ? ", sudut sama" : "";
    return { verdict: "held", text: `DITAHAN (${decision}${jump !== null ? `, loncat ${comma(jump, 1)} m` : ""}${why})` };
  }
  if (quality && quality.ok === false) return { verdict: "rejected", text: `ditolak: ${str(quality.reason) ?? status}` };
  if (entry.strongestAgrees === false) return { verdict: "rejected", text: "ditolak: frame terkuat tidak sepakat" };
  return { verdict: "rejected", text: `ditolak: ${str(entry.reason) ?? status}` };
}

const TONE: Record<Verdict, LogTone> = { accepted: "ok", held: "warn", rejected: "warn", error: "bad", cancelled: "info" };

export function formatLogEntry(entry: LogEntryLike, t0Ms: number): LogLine | null {
  const at = eventMs(entry);
  if (at === null) return null;
  const atS = (at - t0Ms) / 1000;
  const mode = str(entry.mode) ?? "?";
  const status = str(entry.status) ?? "";
  if (LOCALIZE_MODES.has(mode)) {
    const { verdict, text } = verdictOf(entry);
    const inliers = num(entry.inliers);
    const server = serverS(entry), network = networkS(entry);
    const parts = [
      `${inliers ?? "-"} inl`,
      `${formatSeconds(latencyS(entry))}${server !== null ? ` (server ${formatSeconds(server)})` : ""}`,
      text,
    ];
    if (network !== null && network > SLOW_NETWORK_S) parts.push("jaringan lambat");
    const shift = num(entry.geserSetelahPindahM);
    if (shift !== null) parts.push(`geser setelah pindah ${comma(shift, 2)} m`);
    return { atS, tag: mode, text: parts.join(" | "), tone: TONE[verdict] };
  }
  switch (mode) {
    case "pindah": {
      const placement = str(entry.penempatan), duration = num(entry.durasiS);
      const parts = [status, str(entry.cara), placement, duration === null ? null : formatSeconds(duration)];
      return { atS, tag: mode, text: parts.filter(Boolean).join(" | "), tone: placement === "reset" ? "warn" : "ok" };
    }
    case "lantai":
      return { atS, tag: "lantai", text: status, tone: "warn" };
    case "sesi":
      return { atS, tag: "sesi", text: status === "mulai" ? `mulai ke ${str(entry.target) ?? "?"}` : status, tone: "info" };
    case "tiba": {
      const d = num(entry.appDistanceM);
      return { atS, tag: "tiba", text: `TIBA di ${str(entry.target) ?? "?"}${d !== null ? `, ${comma(d, 2)} m` : ""}`, tone: "ok" };
    }
    case "penghalang": {
      const triangles = num(entry.triangles);
      return { atS, tag: "oklusi", text: triangles !== null ? `${status}, ${triangles} segitiga` : status, tone: "info" };
    }
    case "kedalaman": {
      const depthMode = [str(entry.usage), str(entry.format)].filter(Boolean).join(" ");
      const yesNo = (value: unknown) => (value === true ? "ya" : "tidak");
      const parts = [status, depthMode || "-"];
      if ("camera" in entry) parts.push(`kamera ${yesNo(entry.camera)}`);
      if ("requested" in entry) parts.push(`diminta ${yesNo(entry.requested)}`);
      return { atS, tag: "depth", text: parts.join(" | "), tone: status === "aktif" ? "ok" : "info" };
    }
    case "macet": {
      const frameMs = num(entry.frameMs);
      const work = Array.isArray(entry.work) ? entry.work.flatMap((value: unknown) => {
        const item = obj(value);
        const label = str(item?.label), ms = num(item?.ms);
        return label !== null && ms !== null ? [`${label} ${ms} ms`] : [];
      }) : [];
      const frame = frameMs !== null ? `${frameMs} ms` : status || "-";
      return { atS, tag: "macet", text: `${frame} | ${work.join(", ") || "tanpa kerja JS lambat (render/GPU)"}`, tone: "bad" };
    }
    case "tracking": {
      const lost = num(entry.putusS), moved = num(entry.geserM);
      const parts = [status, lost === null ? null : `putus ${formatSeconds(lost)}`, moved === null ? null : `geser ${comma(moved, 2)} m`];
      return { atS, tag: "tracking", text: parts.filter(Boolean).join(" | "), tone: "warn" };
    }
    case "aset":
      return { atS, tag: "aset", text: status, tone: "warn" };
    case "gaya":
      return { atS, tag: "gaya", text: status, tone: "info" };
    default:
      return { atS, tag: mode, text: status, tone: "info" };
  }
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeLog(entries: readonly LogEntryLike[]): LogSummary {
  const start = entries.find((e) => e.mode === "sesi" && e.status === "mulai");
  const startMs = start ? timeMs(start) : null;
  const fixes = entries.filter((e) => LOCALIZE_MODES.has(String(e.mode)) && e.status !== "sesi_berakhir");
  const verdicts = fixes.map((e) => verdictOf(e).verdict);
  const firstAccepted = fixes.find((e) => e.accepted === true);
  const pinMs = firstAccepted ? eventMs(firstAccepted) : null;
  const arrival = entries.find((e) => e.mode === "tiba");
  const arrivalMs = arrival ? timeMs(arrival) : null;
  const arrivalD = arrival ? num(arrival.appDistanceM) : null;
  const lastFps = [...entries].reverse().map((e) => num(e.fps)).find((v) => v !== null) ?? null;
  const collect = (pick: (e: LogEntryLike) => number | null) =>
    fixes.map(pick).filter((v): v is number => v !== null);
  return {
    target: (start && str(start.target)) ?? null,
    firstPinS: pinMs !== null && startMs !== null ? (pinMs - startMs) / 1000 : null,
    fixes: fixes.length,
    accepted: verdicts.filter((v) => v === "accepted").length,
    held: verdicts.filter((v) => v === "held").length,
    rejected: verdicts.filter((v) => v === "rejected" || v === "error").length,
    medianLatencyS: medianOf(collect(latencyS)),
    medianServerS: medianOf(collect(serverS)),
    medianNetworkS: medianOf(collect(networkS)),
    arrived: arrivalMs !== null && startMs !== null && arrivalD !== null
      ? { atS: Math.round(arrivalMs - startMs) / 1000, distanceM: arrivalD } : null,
    fps: lastFps,
  };
}

export function formatSummary(s: LogSummary): string[] {
  const head = s.target === null ? "belum ada sesi"
    : `${s.target} | pin ${formatSeconds(s.firstPinS)} | ${s.accepted}/${s.fixes} diterima, ${s.held} ditahan, ${s.rejected} ditolak`;
  const timing = `lokalisasi ${formatSeconds(s.medianLatencyS)} (server ${formatSeconds(s.medianServerS)}, jaringan ${formatSeconds(s.medianNetworkS)})`;
  return [
    head,
    s.fps !== null ? `${timing} | ${s.fps.toFixed(0)} FPS` : timing,
    s.arrived ? `tiba ${formatSeconds(s.arrived.atS)}, ${comma(s.arrived.distanceM, 2)} m` : "belum tiba",
  ];
}
