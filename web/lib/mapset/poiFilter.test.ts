import assert from "node:assert/strict";
import test from "node:test";
import { filterPois } from "./poiFilter.ts";

test("POI search matches names and aliases across floors with category and floor filters", () => {
  const pois = ["a", "b"].map((id, i) => ({
    id, floor_id: id, name: i ? "Lift" : "Kelas", aliases: i ? [] : ["LIFT LAB"],
    x: 0, y: 0, category: i ? "lift" : "classroom",
  }));
  const all = { query: "liFt", floorId: null, categories: [] };
  assert.deepEqual(filterPois(pois, all), pois);
  assert.deepEqual(filterPois(pois, { ...all, floorId: "a" }), [pois[0]]);
  assert.deepEqual(filterPois(pois, { ...all, categories: ["lift"] }), [pois[1]]);
});
