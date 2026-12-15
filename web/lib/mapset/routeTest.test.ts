import assert from "node:assert/strict";
import test from "node:test";
import { modelFromNavV2 } from "../navcore/navModel.ts";
import { routeFloor, testRoute } from "./routeTest.ts";

const start = { areaId: "a", point: [0.5, 0.5, 0] as [number, number, number] };
function fixture(bits = "Hw==") {
  const walkable = { frame: "building", units: "m", origin: [0, 0], cell_m: 1, width: 5, height: 1, bits,
    targets: [{ area_id: "b", id: "R2", name: "B", x: 4.5, y: 0.5 }] };
  return modelFromNavV2({ contract_version: 2, members: [], floors: [
    { floor_id: "a", area_ids: ["a", "b"], floor_z: 0.1, walkable },
    { floor_id: "c", area_ids: ["c"], floor_z: 4, walkable: {
      ...walkable, targets: [{ area_id: "c", id: "R3", name: "C", x: 2, y: 0.5 }],
    } },
  ] });
}

test("testRoute crosses the shared cell of two members on the merged floor", () => {
  const model = fixture();
  assert.equal(routeFloor(model, "b"), model.floors[0]);
  const result = testRoute(model, start, "a/b/R2", false);
  assert.ok(result.status === "ok");
  assert.equal(result.floorZ, 0.1);
  assert.equal(result.lengthM, 4);
  assert.deepEqual(result.points[0], [0.5, 0.5]);
  assert.deepEqual(result.points.at(-1), [4.5, 0.5]);
});

test("testRoute explains missing floor, other floor, disconnection and draft priority", () => {
  const model = fixture("Gw==");
  const missing = { ...start, areaId: "none" };
  assert.equal(testRoute(model, missing, "a/b/R2", false).status, "no_floor");
  assert.equal(testRoute(model, start, "c/c/R3", false).status, "other_floor");
  assert.equal(testRoute(model, start, "a/b/R2", false).status, "unreachable");
  assert.equal(testRoute(model, missing, "", true).status, "unsaved_pose");
  assert.equal(testRoute(fixture(), start, "a/b/R2", true).status, "unsaved_pose");
});
