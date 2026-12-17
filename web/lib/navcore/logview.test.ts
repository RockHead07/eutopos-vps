// Panel log ala terminal di /nav/: baris per entri log sesi dan ringkasan uji. Contoh entri diringkas dari uji
// lapangan 5 Des 2026 22.01 (tujuan HCM Lantai 10), saat jaringan ke server lambat padahal server cepat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatLogEntry, formatSeconds, formatSummary, sameViewHint, summarizeLog, type LogEntryLike } from "./logview.ts";

const T0 = Date.parse("2000-01-01T00:01:16.228Z");

const field: LogEntryLike[] = [
  { time: "2000-01-01T00:01:16.228Z", mode: "gaya", status: "default", warnings: [] },
  { time: "2000-01-01T00:01:17.716Z", mode: "sesi", status: "mulai", target: "HCM Lantai 10" },
  { time: "2000-01-01T00:01:20.296Z", mode: "penghalang", status: "dimuat", triangles: 65321 },
  {
    time: "2000-01-01T00:01:22.787Z", mode: "multi", status: "ok", inliers: 454, latencyMs: 4695.8, accepted: true,
    fps: 28.98, serverSeconds: { total: 0.631 }, quality: { ok: true, reason: null },
    guard: { decision: "accepted", jumpM: 0 },
  },
  {
    time: "2000-01-01T00:01:28.300Z", mode: "single", status: "ok", inliers: 75, latencyMs: 932.5, accepted: false,
    fps: 28.05, serverSeconds: { total: 0.303 }, quality: { ok: false, reason: "inlier_rendah" },
  },
  {
    time: "2000-01-01T00:01:31.800Z", mode: "single", status: "ok", inliers: 202, latencyMs: 4690.7, accepted: true,
    fps: 29.94, serverSeconds: { total: 0.261 }, quality: { ok: true, reason: null },
    guard: { decision: "accepted", jumpM: 1.1623 },
  },
  { time: "2000-01-01T00:01:41.300Z", mode: "tracking", status: "loncatan_pose_dicatat" },
  { time: "2000-01-01T00:01:49.200Z", mode: "tiba", target: "HCM Lantai 10", appDistanceM: 0.99 },
  {
    time: "2000-01-01T00:01:46.700Z", mode: "single", status: "ok", inliers: 100, latencyMs: 23765.7, accepted: false,
    fps: 29.96, serverSeconds: { total: 0.298 }, quality: { ok: true, reason: null },
    guard: { decision: "candidate", jumpM: 6.6933 },
  },
  {
    time: "2000-01-01T00:02:10.600Z", mode: "single", status: "failed", inliers: 23, latencyMs: 13139.5,
    accepted: false, fps: 29.86, serverSeconds: { total: 0.263 }, quality: { ok: false, reason: "inlier_rendah" },
  },
  {
    time: "2000-01-01T00:02:34.100Z", mode: "single", status: "sesi_berakhir", inliers: null, latencyMs: 3466.1,
    accepted: false, fps: 29.82,
  },
];

test("formatSecondsUsesOneDecimalWithAComma", () => {
  assert.equal(formatSeconds(4.6958), "4,7 s");
  assert.equal(formatSeconds(0.303), "0,3 s");
  assert.equal(formatSeconds(23.7657), "23,8 s");
  assert.equal(formatSeconds(null), "-");
});

test("acceptedFixShowsInliersRoundTripServerTimeAndCorrection", () => {
  const line = formatLogEntry(field[5], T0)!;
  assert.equal(line.tag, "single");
  assert.equal(line.tone, "ok");
  assert.match(line.text, /202 inl/);
  assert.match(line.text, /4,7 s/);
  assert.match(line.text, /server 0,3 s/);
  assert.match(line.text, /DITERIMA/);
  assert.match(line.text, /geser 1,16 m/);
});

test("localizationLinesAreStampedWhenTheAnswerArrives", () => {
  // Dimulai 00:01:22,787 dan dijawab 4,7 s kemudian: 11,3 s setelah entri pertama.
  const line = formatLogEntry(field[3], T0)!;
  assert.ok(Math.abs(line.atS - 11.2548) < 1e-3, String(line.atS));
});

test("slowNetworkIsFlaggedWhenTheServerItselfWasFast", () => {
  const line = formatLogEntry(field[8], T0)!;
  assert.equal(line.tone, "warn");
  assert.match(line.text, /DITAHAN/);
  assert.match(line.text, /loncat 6,7 m/);
  assert.match(line.text, /jaringan lambat/);
  assert.doesNotMatch(formatLogEntry(field[4], T0)!.text, /jaringan lambat/);
});

test("qualityRejectionNamesTheReason", () => {
  const line = formatLogEntry(field[4], T0)!;
  assert.equal(line.tone, "warn");
  assert.match(line.text, /ditolak: inlier_rendah/);
  assert.match(formatLogEntry(field[9], T0)!.text, /ditolak: inlier_rendah/);
});

test("requestErrorsAreBadAndCancelledRequestsAreQuiet", () => {
  const error = formatLogEntry({ time: "2000-01-01T00:02:00.000Z", mode: "single", status: "galat_permintaan", latencyMs: 30000 }, T0)!;
  assert.equal(error.tone, "bad");
  assert.match(error.text, /permintaan gagal/);
  const cancelled = formatLogEntry(field[10], T0)!;
  assert.equal(cancelled.tone, "info");
  assert.match(cancelled.text, /sesi berakhir/);
});

test("sessionEventsGetReadableLines", () => {
  assert.match(formatLogEntry(field[1], T0)!.text, /mulai ke HCM Lantai 10/);
  assert.match(formatLogEntry(field[2], T0)!.text, /65321 segitiga/);
  const arrived = formatLogEntry(field[7], T0)!;
  assert.equal(arrived.tone, "ok");
  assert.match(arrived.text, /TIBA di HCM Lantai 10, 0,99 m/);
  assert.equal(formatLogEntry(field[6], T0)!.tone, "warn");
});

test("entriesWithoutAValidTimeAreSkipped", () => {
  assert.equal(formatLogEntry({ mode: "sesi", status: "mulai" }, T0), null);
  assert.equal(formatLogEntry({ time: "bukan waktu", mode: "sesi" }, T0), null);
});

test("summaryCountsFixesAndSplitsLatencyIntoServerAndNetwork", () => {
  const s = summarizeLog(field);
  assert.equal(s.target, "HCM Lantai 10");
  assert.equal(s.fixes, 5);
  assert.equal(s.accepted, 2);
  assert.equal(s.held, 1);
  assert.equal(s.rejected, 2);
  // Pin pertama: multi dijawab 00:01:27,483, sesi mulai 00:01:17,716.
  assert.ok(Math.abs(s.firstPinS! - 9.7668) < 1e-3, String(s.firstPinS));
  assert.ok(Math.abs(s.medianLatencyS! - 4.6958) < 1e-3, String(s.medianLatencyS));
  assert.ok(Math.abs(s.medianServerS! - 0.298) < 1e-3, String(s.medianServerS));
  assert.ok(Math.abs(s.medianNetworkS! - 4.4297) < 1e-3, String(s.medianNetworkS));
  assert.deepEqual(s.arrived, { atS: 31.484, distanceM: 0.99 });
  assert.equal(s.fps, 29.82);
});

test("summaryOfAnEmptyLogHasNoNumbers", () => {
  const s = summarizeLog([]);
  assert.equal(s.fixes, 0);
  assert.equal(s.firstPinS, null);
  assert.equal(s.medianLatencyS, null);
  assert.equal(s.arrived, null);
  assert.deepEqual(formatSummary(s), ["belum ada sesi", "lokalisasi - (server -, jaringan -)", "belum tiba"]);
});

test("summaryLinesReadLikeTheFieldReport", () => {
  const lines = formatSummary(summarizeLog(field));
  assert.equal(lines[0], "HCM Lantai 10 | pin 9,8 s | 2/5 diterima, 1 ditahan, 2 ditolak");
  assert.equal(lines[1], "lokalisasi 4,7 s (server 0,3 s, jaringan 4,4 s) | 30 FPS");
  assert.equal(lines[2], "tiba 31,5 s, 0,99 m");
});

test("depthEntryShowsUsageFormatAndCamera", () => {
  const on = formatLogEntry({
    time: "2000-01-01T00:01:17.000Z", mode: "kedalaman", status: "aktif", requested: true, camera: true,
    usage: "cpu-optimized", format: "luminance-alpha",
  }, T0)!;
  assert.match(on.text, /aktif/);
  assert.match(on.text, /cpu-optimized luminance-alpha/);
  assert.match(on.text, /kamera ya/);
  assert.match(on.text, /diminta ya/);
  const off = formatLogEntry({
    time: "2000-01-01T00:01:17.000Z", mode: "kedalaman", status: "tidak didukung", requested: false, camera: true,
    usage: null, format: null,
  }, T0)!;
  assert.match(off.text, /diminta tidak/);
});

test("heldSameViewChallengerSaysWhy", () => {
  const line = formatLogEntry({
    time: "2000-01-01T00:01:17.000Z", mode: "single", status: "ok", inliers: 125, latencyMs: 600, accepted: false,
    guard: { decision: "candidate", jumpM: 3.9, reason: "same_view" },
  }, T0)!;
  assert.match(line.text, /DITAHAN \(candidate, loncat 3,9 m, sudut sama\)/);
});

test("sameViewHint", () => {
  assert.match(sameViewHint("same_view"), /Geser 1 m/);
  assert.equal(sameViewHint(null), "");
  assert.equal(sameViewHint("ambiguous"), "");
});

test("timeoutLineIsBad", () => {
  const line = formatLogEntry({ time: "2000-01-01T00:02:00.000Z", mode: "single", status: "batas_waktu", latencyMs: 6000 }, T0)!;
  assert.equal(line.tone, "bad");
  assert.match(line.text, /batas waktu habis/);
});

test("hitchLineNamesTheSlowWork", () => {
  const line = formatLogEntry({
    time: "2026-12-06T13:00:00.000Z", mode: "macet", frameMs: 1463,
    work: [{ label: "rute_pertama", ms: 1210 }, { label: "chevron", ms: 90 }],
  }, T0)!;
  assert.equal(line.tag, "macet");
  assert.equal(line.tone, "bad");
  assert.match(line.text, /1463 ms/);
  assert.match(line.text, /rute_pertama 1210 ms/);
  assert.match(line.text, /chevron 90 ms/);
});

test("hitchWithoutSlowWorkPointsAtRendering", () => {
  const line = formatLogEntry({
    time: "2026-12-06T13:00:00.000Z", mode: "macet", frameMs: 1463, work: [],
  }, T0)!;
  assert.equal(line.text, "1463 ms | tanpa kerja JS lambat (render/GPU)");
});

test("log shows gate rejection and floor changes", () => {
  const time = new Date(T0).toISOString();
  const fix = { time, mode: "multi", status: "ok", gate: "lantai_lain" };
  assert.match(formatLogEntry(fix, T0)!.text, /ditolak: lantai_lain/);
  assert.equal(summarizeLog([fix]).rejected, 1);
  assert.deepEqual(formatLogEntry({ time, mode: "lantai", status: "Upper" }, T0),
    { atS: 0, tag: "lantai", text: "Upper", tone: "warn" });
});

test("pindah shows placement, duration and the next fix correction", () => {
  const event = { time: new Date(T0).toISOString(), mode: "pindah", status: "Tangga Tengah" };
  const line = formatLogEntry({ ...event, cara: "tombol", penempatan: "keep", durasiS: 38 }, T0);
  assert.deepEqual(line, { atS: 0, tag: "pindah", text: "Tangga Tengah | tombol | keep | 38,0 s", tone: "ok" });
  assert.deepEqual(formatLogEntry({ ...event, penempatan: "reset" }, T0),
    { atS: 0, tag: "pindah", text: "Tangga Tengah | reset", tone: "warn" });
  assert.match(formatLogEntry({ ...field[3], geserSetelahPindahM: 0.42 }, T0)!.text, /geser setelah pindah 0,42 m/);
});

test("tracking recovery shows its duration and displacement", () => {
  const event = { time: new Date(T0).toISOString(), mode: "tracking", status: "tracking_pulih" };
  assert.deepEqual(formatLogEntry({ ...event, putusS: 14, geserM: 0.12 }, T0),
    { atS: 0, tag: "tracking", text: "tracking_pulih | putus 14,0 s | geser 0,12 m", tone: "warn" });
  assert.equal(formatLogEntry({ ...event, status: "tracking_hilang" }, T0)!.text, "tracking_hilang");
});
