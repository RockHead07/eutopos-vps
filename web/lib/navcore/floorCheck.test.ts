import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { floorFields, nextFloorCheck, startFloorCheck, suggestedFloor, type FloorEvent } from "./floorCheck.ts";
import { modelFromNavgraph, modelFromNavV2 } from "./navModel.ts";

const raw = JSON.parse(readFileSync(new URL("../../../tests/fixtures/nav_v2_response.json", import.meta.url), "utf8"));
const oneFloor = modelFromNavV2(raw);
raw.members.push({ ...raw.members[0], area_id: "upper", floor_id: "upper", label: "Upper", floor_z: 4 },
  { ...raw.members[0], area_id: "empty", floor_id: null, label: "Empty", floor_z: null });
raw.floors.push({ ...raw.floors[0], floor_id: "upper", label: "Upper", area_ids: ["upper"], floor_z: 4 });
const model = modelFromNavV2(raw);
const v1 = modelFromNavgraph({});

const run = (...events: FloorEvent[]) => events.reduce(nextFloorCheck, startFloorCheck());
const other = (floorId: string | null): FloorEvent => ({ kind: "other", floorId });

test("asks after two of the last three answers point to the same floor", () => {
  assert.equal(suggestedFloor(run(other("upper"))), null);
  assert.equal(suggestedFloor(run(other("upper"), other("upper"))), "upper");
  assert.equal(suggestedFloor(run(other("upper"), { kind: "answer" }, other("upper"))), "upper");
  assert.equal(suggestedFloor(run(other("upper"), { kind: "answer" }, { kind: "answer" }, other("upper"))), null);
  assert.equal(suggestedFloor(run(other("upper"), other("third"))), null);
  assert.equal(suggestedFloor(run(other(null), other(null))), null);
});

test("comparison stops after two fixes and returns after a low inlier streak", () => {
  const fix: FloorEvent = { kind: "fix" };
  const once = run(other("upper"), fix);
  assert.equal(once.comparing, true);
  assert.equal(suggestedFloor(nextFloorCheck(once, other("upper"))), "upper");
  const fixed = nextFloorCheck(once, fix);
  assert.deepEqual(fixed, { comparing: false, denied: false, fixes: 2, history: [] });
  const again = nextFloorCheck(fixed, { kind: "low_streak" });
  assert.equal(again.comparing, true);
  assert.equal(nextFloorCheck(again, fix).comparing, true);
});

test("denying keeps the comparison off until a new check starts", () => {
  const denied = run(other("upper"), other("upper"), { kind: "deny" });
  assert.equal(suggestedFloor(denied), null);
  assert.equal(nextFloorCheck(denied, { kind: "low_streak" }).comparing, false);
});

test("form fields list the active floor only when there is a choice", () => {
  assert.deepEqual(floorFields(model, "origin", startFloorCheck()),
    [["area_ids", "origin"], ["area_ids", "member"], ["compare_floors", "true"]]);
  assert.deepEqual(floorFields(model, "origin", run({ kind: "fix" }, { kind: "fix" })), [["area_ids", "origin"], ["area_ids", "member"]]);
  assert.deepEqual(floorFields(oneFloor, "origin", startFloorCheck()), []);
  assert.deepEqual(floorFields(v1, "v1", startFloorCheck()), []);
});
