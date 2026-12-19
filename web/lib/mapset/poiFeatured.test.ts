import assert from "node:assert/strict";
import test from "node:test";
import { applyOps, duplicatePoi, inverseOps, put, type Content, type Poi } from "./content.ts";

test("duplicate starts unfeatured", () => {
  const source: Poi = {
    id: "p1",
    floor_id: "f1",
    name: "Lab Komputer",
    category: "lab",
    aliases: ["Labkom", "R201"],
    x: 4,
    y: 2,
    featured: true,
  };

  const sameFloor = duplicatePoi(source, "p2", "f1", "Lab Komputer 2", 0.3);
  assert.deepEqual(sameFloor, {
    id: "p2",
    floor_id: "f1",
    name: "Lab Komputer 2",
    category: "lab",
    aliases: ["Labkom", "R201"],
    x: 4.3,
    y: 2.3,
    featured: false,
  });
  assert.notEqual(sameFloor.aliases, source.aliases);
  assert.equal(source.featured, true);

  const otherFloor = duplicatePoi(source, "p3", "f2", "Lab Komputer", 0);
  assert.deepEqual(otherFloor, {
    id: "p3",
    floor_id: "f2",
    name: "Lab Komputer",
    category: "lab",
    aliases: ["Labkom", "R201"],
    x: 4,
    y: 2,
    featured: false,
  });
  assert.equal(source.featured, true);
});

test("featured undo redo", () => {
  const base: Content = {
    revision: 1,
    floors: [
      { id: "f1", name: "Lantai 1", order_index: 0, floor_z: 0 },
      { id: "f2", name: "Lantai 2", order_index: 1, floor_z: 4 },
    ],
    pois: [
      {
        id: "p1",
        floor_id: "f1",
        name: "Ruang Rapat",
        category: "other",
        aliases: [],
        x: 6,
        y: 1.5,
        featured: false,
      },
    ],
    objects: [],
    connectors: [],
  };

  const updated: Poi = {
    ...base.pois[0],
    category: "lab",
    aliases: ["Rapat Utama"],
    featured: true,
  };
  const ops = [put("poi", updated)];
  const after = applyOps(base, ops);
  assert.equal(after.pois[0].category, "lab");
  assert.deepEqual(after.pois[0].aliases, ["Rapat Utama"]);
  assert.equal(after.pois[0].featured, true);

  const undo = inverseOps(base, ops);
  const undone = applyOps(after, undo);
  assert.deepEqual(undone.pois[0], base.pois[0]);

  const redone = applyOps(undone, ops);
  assert.deepEqual(redone.pois[0], updated);

  // Pindah lantai untuk ID yang sama mempertahankan pilihan featured.
  const moved: Poi = { ...redone.pois[0], floor_id: "f2" };
  const afterMove = applyOps(redone, [put("poi", moved)]);
  assert.equal(afterMove.pois[0].floor_id, "f2");
  assert.equal(afterMove.pois[0].featured, true);
});
