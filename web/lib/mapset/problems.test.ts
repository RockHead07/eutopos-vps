import assert from "node:assert/strict";
import test from "node:test";
import type { ContentData, FloorInput, MapSetEntry, MapSetNav, NavGrid } from "../api.ts";
import { modelFromNavV2 } from "../navcore/navModel.ts";
import { encodeBits } from "../walkable.ts";
import { newConnector } from "./connector.ts";
import { connectorChanges, differsFromPublication, mapSetProblems } from "./problems.ts";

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

test("differsFromPublication detects revision change, missing bake/nav, and area shift from pose change", () => {
  const grid = (ox: number): NavGrid => ({
    frame: "building", units: "m", cell_m: 1, origin: [ox, 0], width: 2, height: 1, bits: encodeBits(new Uint8Array([1, 1])),
  });
  const poi = { id: "p1", floor_id: "f1", name: "Lift", category: "lift", aliases: [], x: 0.5, y: 0.5 };
  const base = {
    managed: true, revision: 4,
    floors: [{ id: "f1", name: "L1", order_index: 0, floor_z: 0 }],
    pois: [poi], objects: [], members: [],
    publications: [{ id: 1, content_revision: 4, active: true, published_at: "2026-12-16T00:00:00Z", published_by: "a" }],
  } as unknown as ContentData;
  const nav = {
    floors: [{ floor_id: "f1", label: "L1", walkable: { ...grid(0), targets: [poi] } }],
  } as unknown as MapSetNav;
  const sameInputs: FloorInput[] = [{ floor_id: "f1", floor_z: 0, grid: grid(0), members: [] }];
  const shiftedInputs: FloorInput[] = [{ floor_id: "f1", floor_z: 0, grid: grid(0.5), members: [] }];

  assert.equal(differsFromPublication(base, sameInputs, nav), false);
  assert.equal(differsFromPublication(base, shiftedInputs, nav), true);
  assert.equal(differsFromPublication(base, null, nav), true);
  assert.equal(differsFromPublication(base, sameInputs, null), true);
  assert.equal(differsFromPublication({ ...base, revision: 5 }, sameInputs, nav), true);
  assert.equal(differsFromPublication({ ...base, publications: [] }, sameInputs, nav), true);
});

test("connectorChanges counts edits but ignores resolved stop elevations", () => {
  const c = newConnector("a", "T", "stairs",
    { floor_id: "a", x: 0, y: 0, z: null }, { floor_id: "b", x: 10, y: 0, z: null },
    new Map([["a", 0], ["b", 4]]));
  const published = structuredClone(c);
  published.points[0].z = 0;
  published.points[3].z = 4;
  const nav = { connectors: [published, { ...published, id: "removed" }] };
  assert.deepEqual(connectorChanges({ connectors: [c, { ...c, id: "new" }] }, nav),
    { added: 1, changed: 0, removed: 1 });
  for (const edit of [{ name: "B" }, { kind: "elevator" as const },
    { points: c.points.map((p, i) => i === 1 ? { ...p, z: 1 } : p) }]) {
    assert.deepEqual(connectorChanges({ connectors: [{ ...c, ...edit }] }, nav),
      { added: 0, changed: 1, removed: 1 });
  }
});
