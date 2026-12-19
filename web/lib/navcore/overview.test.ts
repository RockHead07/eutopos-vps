import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { modelFromNavgraph, modelFromNavV2, type NavModel, type NavTarget } from "./navModel.ts";
import { catalog, searchTargets } from "./overview.ts";

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../../../tests/fixtures/${name}.json`, import.meta.url), "utf8"));
}

test("managed metadata survives", () => {
  const raw = fixture("nav_v2_managed_response");
  // Tambah featured hanya pada salinan memori, tanpa menyentuh fixture.
  raw.floors[1].walkable.targets[0].featured = true;
  const model = modelFromNavV2(raw);
  const lab = model.floors[1].targets[0];
  assert.equal(lab.name, "Lab");
  assert.equal(lab.category, "lab");
  assert.deepEqual(lab.aliases, ["L"]);
  assert.equal(lab.featured, true);
  assert.equal(lab.x, 0.5);
  assert.equal(lab.y, 0.5);
});

test("legacy and malformed metadata keep valid targets", () => {
  const v1 = modelFromNavgraph(fixture("navgraph_response"));
  const v1Target = v1.floors[0].targets[0];
  assert.equal(v1Target.name, "Lab");
  assert.equal(v1Target.category, undefined);
  assert.equal(v1Target.aliases, undefined);
  assert.equal(v1Target.featured, undefined);

  const raw = fixture("nav_v2_managed_response");
  raw.floors[1].walkable.bits = "broken-grid";
  raw.floors[1].walkable.targets = [
    {
      id: "t-bad-meta",
      name: "Ruang Uji",
      x: 1.25,
      y: 2.5,
      area_id: null,
      category: "unknown_cat",
      aliases: "bukan-array",
      featured: "true",
    },
    {
      id: "t-mixed-aliases",
      name: "Ruang Campur",
      x: 2.0,
      y: 3.0,
      area_id: null,
      category: "office",
      aliases: ["  ", 42, " Kantor Utama ", null, "kantor utama"],
      featured: 1,
    },
  ];
  const model = modelFromNavV2(raw);
  assert.equal(model.floors[1].grid, null);
  assert.equal(model.floors[1].targets.length, 2);

  const bad = model.floors[1].targets.find(t => t.id === "t-bad-meta")!;
  assert.equal(bad.name, "Ruang Uji");
  assert.equal(bad.category, undefined);
  assert.equal(bad.aliases, undefined);
  assert.equal(bad.featured, undefined);

  const mixed = model.floors[1].targets.find(t => t.id === "t-mixed-aliases")!;
  assert.equal(mixed.category, "office");
  assert.deepEqual(mixed.aliases, ["Kantor Utama"]);
  assert.equal(mixed.featured, undefined);

  // Target tanpa kategori tetap muncul saat filter kategori kosong ("Semua").
  assert.equal(searchTargets(model.floors[1].targets, { query: "", category: null, floorId: null }).length, 2);
});

test("same names do not collide", () => {
  const raw = fixture("nav_v2_response");
  const t0 = raw.floors[0].walkable.targets;
  t0[1].name = "Tangga";
  t0.push({ ...t0[1], area_id: "origin" });
  raw.floors.push({
    ...raw.floors[0],
    floor_id: "upper",
    label: "Lantai Atas",
    floor_z: 4,
    area_ids: ["origin"],
    walkable: {
      ...raw.floors[0].walkable,
      targets: [{ id: "R2", name: "Tangga", x: 1, y: 1, area_id: "origin" }],
    },
  });
  const model = modelFromNavV2(raw);
  const all = catalog(model).all;
  const stairs = searchTargets(all, { query: "tangga", category: null, floorId: null });
  assert.equal(stairs.length, 3);
  assert.equal(new Set(stairs.map(t => t.key)).size, 3);
  assert.deepEqual(stairs.map(t => t.label), ["Tangga (Member)", "Tangga (Origin)", "Tangga"]);
  assert.deepEqual(stairs.map(t => t.floorId), ["origin", "origin", "upper"]);
});

test("search alias and intersect filters", () => {
  const lab: NavTarget = {
    key: "f/a/1",
    id: "1",
    name: "Lab",
    label: "Lab",
    floorId: "f",
    x: 1,
    y: 2,
    category: "lab",
    aliases: ["X17"],
    featured: true,
  };
  assert.deepEqual(searchTargets([lab], { query: " x17 ", category: "lab", floorId: "f" }), [lab]);
  assert.deepEqual(searchTargets([lab], { query: "X17", category: "office", floorId: null }), []);
  assert.deepEqual(searchTargets([lab], { query: "", category: null, floorId: "g" }), []);

  const emptyModel: NavModel = {
    version: 2,
    mapSetRevision: "abc",
    floors: [],
    members: [],
    issues: [],
    connectors: [],
    stairGuidance: "text",
  };
  assert.deepEqual(catalog(emptyModel), { all: [], featured: [], categories: [] });
});

test("featured order and empty", () => {
  const make = (id: string, name: string, floorId: string, category: string, featured?: boolean): NavTarget => ({
    key: `${floorId}//${id}`,
    id,
    name,
    label: name,
    floorId,
    x: 0,
    y: 0,
    category,
    featured,
  });
  const model: NavModel = {
    version: 2,
    mapSetRevision: "rev",
    floors: [
      {
        floorId: "f1",
        label: "Lantai 1",
        floorZ: 0,
        areaIds: ["a1"],
        grid: null,
        targets: [
          make("1", "A", "f1", "other", true),
          make("2", "B", "f1", "lab", true),
          make("3", "C", "f1", "office", true),
        ],
      },
      {
        floorId: "f2",
        label: "Lantai 2",
        floorZ: 4,
        areaIds: ["a2"],
        grid: null,
        targets: [
          make("4", "D", "f2", "lab", true),
          make("5", "E", "f2", "classroom", true),
          make("6", "F", "f2", "office", false),
        ],
      },
    ],
    members: [],
    issues: [],
    connectors: [],
    stairGuidance: "text",
  };
  const cat = catalog(model);
  // Semua lima pilihan keluar dalam urutan lantai lalu target, tidak dipotong 4 di sini.
  assert.deepEqual(cat.featured.map(t => t.id), ["1", "2", "3", "4", "5"]);
  // Chip kategori unik dan mengikuti urutan canonical `categories`.
  assert.deepEqual(cat.categories, ["classroom", "lab", "office", "other"]);
});
