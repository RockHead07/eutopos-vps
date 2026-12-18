import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, type MapSetEntry, type Version } from "../api.ts";
import {
  affectedEntries, aloneOnFloor, canSavePose, entryStatus, proposalFromOtherFloor, isStaleRevision, memberMeshState, originNeedsAcknowledge,
  originReloadState, readyAfterRemoval, registrationMatchesProposal, registrationMessage, residualClass, stairArrowsAction, versionChoices, versionSwitch,
} from "./status.ts";

test("only the current successful registration report can apply its own proposal", () => {
  const entry = { registration: { id: 11 }, proposed: { id: 21 } };
  const job = { id: 11, status: "done" as const, result_pose_id: 21 };
  assert.equal(registrationMatchesProposal(entry, job), true);
  assert.equal(registrationMatchesProposal(entry, { ...job, id: 10 }), false);
  assert.equal(registrationMatchesProposal(entry, { ...job, status: "failed" }), false);
  assert.equal(registrationMatchesProposal(entry, { ...job, result_pose_id: 20 }), false);
  assert.equal(registrationMatchesProposal(entry, null), false);
});

test("entryStatus", () => {
  assert.deepEqual(entryStatus({ is_origin: true, freshness: "ok" }, false), { kind: "locked", reason: null });
  assert.deepEqual(entryStatus({ is_origin: false, freshness: "ok" }, false), { kind: "saved", reason: null });
  assert.deepEqual(entryStatus({ is_origin: false, freshness: "ok" }, true), { kind: "unsaved", reason: null });
  assert.deepEqual(entryStatus({ is_origin: false, freshness: "reference_changed" }, false),
    { kind: "stale", reason: "editor3d.mapset.freshness.reference_changed" });
  assert.equal(entryStatus({ is_origin: true, freshness: "alignment_changed" }, false).kind, "stale");
});

test("registrationMessage covers known codes and falls back", () => {
  for (const code of ["no_overlap", "no_ready_target", "too_few_inliers", "spread_too_small",
    "residual_too_large", "map_unavailable", "no_alignment", "interrupted"]) {
    assert.equal(registrationMessage(code), `editor3d.mapset.registration.${code}`);
  }
  assert.equal(registrationMessage("something_new"), "editor3d.mapset.registration.unknown");
  assert.equal(registrationMessage(null), null);
});

test("residualClass", () => {
  assert.equal(residualClass({ name: "a", position_m: [0, 0, 0], residual_m: 0.05, inlier: true }), "good");
  assert.equal(residualClass({ name: "a", position_m: [0, 0, 0], residual_m: 0.25, inlier: true }), "fair");
  assert.equal(residualClass({ name: "a", position_m: [0, 0, 0], residual_m: 0.05, inlier: false }), "outlier");
});

test("versionSwitch and readyAfterRemoval", () => {
  const versions = [
    { id: 5, version: 2, area_id: "a", status: "published" },
    { id: 7, version: 3, area_id: "a", status: "ready" },
    { id: 8, version: 4, area_id: "a", status: "candidate" },
    { id: 9, version: 8, area_id: "b", status: "ready" },
  ] as Version[];
  assert.deepEqual(versionSwitch(5, 8, versions), { from: 2, to: 4 });
  assert.equal(versionSwitch(5, 5, versions), null);
  assert.deepEqual(readyAfterRemoval(versions, "a"), [3]);
  assert.deepEqual(versionChoices(versions, "a").map((v) => v.id), [8, 7]);
});

test("affectedEntries and originNeedsAcknowledge", () => {
  const entries = [
    { id: 1, is_origin: true, freshness: "version_changed" },
    { id: 2, is_origin: false, freshness: "reference_changed" },
    { id: 3, is_origin: false, freshness: "alignment_changed" },
    { id: 4, is_origin: false, freshness: "version_changed" },
    { id: 5, is_origin: false, freshness: "ok" },
  ] as MapSetEntry[];
  assert.deepEqual(affectedEntries(entries), [2, 3, 4]);
  assert.ok(originNeedsAcknowledge(entries[0]));
  assert.ok(!originNeedsAcknowledge(entries[3]));
});

test("isStaleRevision", () => {
  assert.ok(isStaleRevision(new ApiError("stale revision", 409)));
  assert.ok(!isStaleRevision(new ApiError("origin is locked", 409)));
});

test("memberMeshState and originReloadState", () => {
  assert.equal(memberMeshState(null), "missing");
  assert.equal(memberMeshState({ mesh: { available: false } }), "missing");
  assert.equal(originReloadState({ reloading: true, reload_error: null }), "loading");
  assert.equal(originReloadState({ reloading: false, reload_error: "x" }), "failed");
  assert.equal(originReloadState({ reloading: false, reload_error: null }), "done");
});

const at = (id: number, floor_id: string | null, extra = {}) =>
  ({ id, floor_id, is_origin: false, freshness: "ok", applied: { id: id * 10 }, proposed: null, ...extra }) as unknown as MapSetEntry;

test("floor rules for members", () => {
  const a = at(1, "A"), b = at(2, "A"), c = at(3, "B"), d = at(4, null);
  const all = [a, b, c, d];
  assert.deepEqual(all.map(e => aloneOnFloor(e, all)), [false, false, true, false]);
  const proposal = (floor: string | null, reference: number) =>
    proposalFromOtherFloor(at(9, floor, { proposed: { stats: { reference_entry_id: reference } } }), all);
  assert.deepEqual([proposal("B", 1), proposal("A", 1), proposal(null, 1), proposal("A", 4), proposal("A", 99)],
    [true, false, false, false, false]);
  assert.equal(proposalFromOtherFloor(c, all), false);
});

test("a lone member can save its pose again when it is stale", () => {
  const stale = at(3, "B", { freshness: "alignment_changed" });
  assert.equal(canSavePose(stale, false, true), true);
  assert.equal(canSavePose(stale, false, false), false);
  assert.equal(canSavePose(at(3, "B"), false, true), false);
  assert.equal(canSavePose(at(3, "B"), true, false), true);
  assert.equal(canSavePose({ ...stale, applied: null }, false, true), false);
});

test("bulk registration skips lone members and explains missing targets", () => {
  const stale = { freshness: "reference_changed" };
  assert.deepEqual(affectedEntries([at(1, "A", stale), at(2, "A"), at(3, "B", stale)]), [1]);
  assert.equal(registrationMessage("no_same_floor_target"), "editor3d.mapset.registration.no_same_floor_target");
});

test("proposalFromOtherFloor allows stairs proposals across floors", () => {
  const all = [at(1, "A"), at(2, "B")];
  const stairs = at(2, "B", { proposed: { source: "stairs", stats: { reference_entry_id: 1 } } });
  const reg = at(2, "B", { proposed: { source: "registration", stats: { reference_entry_id: 1 } } });
  assert.equal(proposalFromOtherFloor(stairs, all), false);
  assert.equal(proposalFromOtherFloor(reg, all), true);
});

test("stairArrowsAction confirms turning on and turns off directly", () => {
  assert.equal(stairArrowsAction("text", true), "confirm");
  assert.equal(stairArrowsAction("arrows", false), "text");
  assert.equal(stairArrowsAction("text", false), null);
  assert.equal(stairArrowsAction("arrows", true), null);
});
