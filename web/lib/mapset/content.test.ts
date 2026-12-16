import assert from "node:assert/strict";
import test from "node:test";
import { applyOps, inverseOps, type Content, type Op } from "./content.ts";

const before: Content = {
  revision: 5, pois: [], objects: [],
  floors: ["a", "b"].map((id, order_index) => ({ id, name: id, order_index, floor_z: 0 })),
};
const put = (id: string, name: string): Op =>
  ({ op: "put", kind: "floor", id, value: { name, order_index: 0, floor_z: 0 } });
const remove: Op = { op: "delete", kind: "floor", id: "a" };

for (const [label, ops] of Object.entries({
  add: [put("c", "C")], replace: [put("a", "A")], delete: [remove],
  mixed: [put("a", "A"), remove, put("a", "AA"), put("a", "AAA")],
})) {
  test("inverseOps restores " + label, () => {
    const original = structuredClone(before);
    const after = applyOps(before, ops);
    assert.notDeepEqual(after, original);
    assert.deepEqual(applyOps(after, inverseOps(before, ops)), original);
    assert.deepEqual(before, original);
  });
}
