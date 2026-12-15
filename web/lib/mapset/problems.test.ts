import assert from "node:assert/strict";
import test from "node:test";
import type { MapSetEntry } from "../api.ts";
import { modelFromNavV2 } from "../navcore/navModel.ts";
import { mapSetProblems } from "./problems.ts";

test("mapSetProblems orders skipped, global and floor issues with actionable focus", () => {
  const entries = ["a", "b", "c"].map((area_id, i) =>
    ({ id: i + 1, area_id, label: area_id.toUpperCase() } as MapSetEntry));
  const nav = {
    contract_version: 2, members: [], skipped: [{ area_id: "c", label: "C", reason: "no_pose" }],
    issues: [{ kind: "no_walkable", area_id: "a" }],
    floors: [{ floor_id: "a", area_ids: ["a", "b"], floor_z: 2,
      walkable: { targets: [{ id: "R2", area_id: "b", name: "Store", x: 3, y: 4 }] },
      issues: [
        { kind: "island", area_ids: ["b", "a"], x: 1, y: 2, area_m2: 6.7 },
        { kind: "target_disconnected", name: "Store", target_id: "R2" },
        { kind: "new_kind" },
      ],
    }],
  };
  const rows = mapSetProblems(nav, modelFromNavV2(nav), entries);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map(row => row.entryIds), [[3], [1], [2, 1], [2], []]);
  assert.deepEqual(rows[2].focus, [1, 2, 2]);
  assert.equal(rows[2].vars.area, 6.7);
  assert.equal(rows[3].level, "error");
  assert.deepEqual(rows[3].focus, [3, 4, 2]);
  assert.equal(rows[4].text, "editor3d.mapset.issueUnknown");
  assert.equal(rows[4].focus, null);
});
