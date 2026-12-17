import assert from "node:assert/strict";
import test from "node:test";
import { addPoint, movePoint, newConnector, removePoint } from "./connector.ts";
import { put as putRow, applyOps, inverseOps, type Content, type Op } from "./content.ts";

const before: Content = {
  revision: 5, pois: [], objects: [], connectors: [],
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

test("inverseOps restores the exact connector after moving, inserting and deleting", () => {
  const heights = new Map([["a", 0], ["b", 4]]);
  const c = newConnector("c", "T", "stairs",
    { floor_id: "a", x: 0, y: 0, z: null }, { floor_id: "b", x: 10, y: 0, z: null }, heights);
  const data = { ...before, connectors: [c] };
  const original = structuredClone(data);
  const ops: Op[] = [
    putRow("connector", movePoint(c, 1, [1, 3, 1])),
    putRow("connector", addPoint(c, 0, heights)),
    putRow("connector", removePoint(c, 1)!),
    { op: "delete", kind: "connector", id: c.id },
  ];
  for (const op of ops) {
    const after = applyOps(data, [op]);
    assert.notDeepEqual(after, original);
    assert.deepEqual(applyOps(after, inverseOps(data, [op])), original);
    assert.deepEqual(data, original);
  }
});
