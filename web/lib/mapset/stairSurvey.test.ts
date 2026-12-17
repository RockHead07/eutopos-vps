import assert from "node:assert/strict";
import { test } from "node:test";
import type { MapSetEntry } from "../api.ts";
import type { Connector, ConnectorPoint } from "./connector.ts";
import {
  canSurvey, matchingConnector, surveyActions, surveyConnector, surveyErrorKey, surveyPreviewHeights,
  surveyScanKey, surveyWarningKey, type StairSurvey,
} from "./stairSurvey.ts";

const pt = (floor_id: string | null, x: number, y: number, z: number | null = null): ConnectorPoint => ({ floor_id, x, y, z });
const entry = (id: number, floor_id: string | null, extra = {}) =>
  ({ id, floor_id, is_origin: false, freshness: "ok", applied: null, proposed: null, ...extra }) as unknown as MapSetEntry;

test("matchingConnector recognizes reversed order and rejects 3.1 m or elevators", () => {
  const points = [pt("top", 0, 0), pt(null, 0, 2, 2), pt("bot", 2, 0)];
  const forward: Connector = { id: "c1", name: "Tangga 1", kind: "stairs", points: [pt("top", 2.9, 0), pt("bot", 2, 2.9)] };
  const reversed: Connector = { id: "c2", name: "Tangga 2", kind: "stairs", points: [pt("bot", 2, 1), pt("top", 1, 0)] };
  const tooFar: Connector = { id: "c3", name: "Jauh", kind: "stairs", points: [pt("top", 3.1, 0), pt("bot", 2, 0)] };
  const lift: Connector = { id: "c4", name: "Lift 1", kind: "elevator", points: [pt("top", 0, 0), pt("bot", 2, 0)] };
  const otherFloor: Connector = { id: "c5", name: "Lain", kind: "stairs", points: [pt("top", 0, 0), pt("mid", 2, 0)] };

  assert.equal(matchingConnector(points, [tooFar, lift, otherFloor]), null);
  assert.equal(matchingConnector(points, [tooFar, forward])?.id, "c1");
  assert.equal(matchingConnector(points, [lift, reversed])?.id, "c2");
  assert.equal(matchingConnector([pt("top", 0, 0)], [forward]), null);
});

test("surveyConnector preserves existing id and name or uses fresh ones", () => {
  const points = [pt("top", 1, 2), pt(null, 1, 4, 2), pt("bot", 3, 2)];
  const existing: Connector = { id: "old-id", name: "Tangga Timur", kind: "stairs", points: [pt("top", 0, 0), pt("bot", 0, 0)] };
  const replaced = surveyConnector(points, existing, { id: "new-id", name: "Tangga 1" });
  assert.deepEqual(replaced, { id: "old-id", name: "Tangga Timur", kind: "stairs", points });

  const created = surveyConnector(points, null, { id: "new-id", name: "Tangga 1" });
  assert.deepEqual(created, { id: "new-id", name: "Tangga 1", kind: "stairs", points });
});

test("canSurvey rejects empty or equal floors and 0 or 6 scans", () => {
  assert.equal(canSurvey("top", "bot", [101]), true);
  assert.equal(canSurvey("top", "bot", [101, 102, 103, 104, 105]), true);
  assert.equal(canSurvey("", "bot", [101]), false);
  assert.equal(canSurvey("top", "", [101]), false);
  assert.equal(canSurvey("top", "top", [101]), false);
  assert.equal(canSurvey("top", "bot", []), false);
  assert.equal(canSurvey("top", "bot", [1, 2, 3, 4, 5, 6]), false);
  assert.equal(canSurvey("top", "bot", [101, 101]), false);
});

test("surveyActions enables pose only for the latest proposal and shape only when both floors are posed", () => {
  const connector = [pt("top", 0, 0), pt("bot", 2, 0)];
  const survey: StairSurvey = {
    id: 7, status: "done", progress: 1, error: null,
    upper_floor_id: "top", lower_floor_id: "bot", job_ids: [101, 102], result_pose_id: 55,
    summary: { entry_id: 2, connector, scans: [], trace: [], warnings: [] },
  };
  const topPosed = entry(1, "top", { applied: { id: 10 } });
  const botProposed = entry(2, "bot", { proposed: { id: 55, source: "stairs" } });
  const botPosed = entry(2, "bot", { applied: { id: 55, source: "stairs" }, proposed: null });
  const botSuperseded = entry(2, "bot", { proposed: { id: 99, source: "stairs" } });

  // Lantai bawah belum punya pose terpasang, tetapi usulan 55 masih yang terbaru.
  assert.deepEqual(surveyActions(survey, [topPosed, botProposed]), { pose: true, shape: false });
  // Setelah pose diterapkan, tombol pose mati dan tombol bentuk tangga aktif.
  assert.deepEqual(surveyActions(survey, [topPosed, botPosed]), { pose: false, shape: true });
  // Usulan lama sudah digantikan usulan baru di anggota itu.
  assert.deepEqual(surveyActions(survey, [topPosed, botSuperseded]), { pose: false, shape: false });
  // Perhitungan belum selesai atau tanpa bentuk tangga.
  assert.deepEqual(surveyActions({ ...survey, status: "running" }, [topPosed, botProposed]), { pose: false, shape: false });
  assert.deepEqual(surveyActions({ ...survey, summary: { ...survey.summary, connector: null } }, [topPosed, botPosed]), { pose: false, shape: false });
});

test("survey message keys cover every error, scan status and warning", () => {
  for (const code of ["no_reference_floor", "no_usable_scan", "scans_disagree", "map_unavailable", "interrupted", "error"]) {
    assert.equal(surveyErrorKey(code), `editor3d.mapset.survey.error.${code}`);
  }
  assert.equal(surveyErrorKey("something_new"), "editor3d.mapset.survey.error.unknown");
  assert.equal(surveyErrorKey(null), null);

  for (const status of ["no_level_change", "floor_not_recognized", "tracking_lost", "no_crossing"] as const) {
    assert.equal(surveyScanKey(status), `editor3d.mapset.survey.scan.${status}`);
  }
  assert.equal(surveyScanKey("ok"), null);

  for (const warn of ["single_scan", "no_landing", "tracking_gap"]) {
    assert.equal(surveyWarningKey(warn), `editor3d.mapset.survey.warning.${warn}`);
  }
  assert.equal(surveyWarningKey("other"), null);
});

test("surveyPreviewHeights estimates the unposed floor height from rise_m", () => {
  const base: StairSurvey = {
    id: 1, status: "done", progress: 1, error: null,
    upper_floor_id: "top", lower_floor_id: "bot", job_ids: [101], result_pose_id: 2,
    summary: { rise_m: 4.06 },
  };
  const fromBottom = surveyPreviewHeights(base, new Map([["bot", 0]]));
  assert.equal(fromBottom.get("top"), 4.06);
  assert.equal(fromBottom.get("bot"), 0);

  const fromTop = surveyPreviewHeights(base, new Map([["top", 8]]));
  assert.ok(Math.abs(fromTop.get("bot")! - 3.94) < 1e-9);

  const known = surveyPreviewHeights(base, new Map([["top", 5], ["bot", 1]]));
  assert.equal(known.get("top"), 5);
  assert.equal(known.get("bot"), 1);
});
