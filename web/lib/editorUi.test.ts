import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyPickedPoint, dragAxis, filterTree, fitsEditor, gizmoMode, photoOutcome, reportEditorError, type TreeItem,
} from "./editorUi.ts";
import { en } from "./i18n/en.ts";
import { ApiError } from "./api.ts";
import { id } from "./i18n/id.ts";

const items: TreeItem[] = [
  { key: "mesh", name: "Mesh", group: "layer" },
  { key: "walkable", name: "Walkable", group: "layer" },
  { key: "lift", name: "Lift", group: "room" },
  { key: "staff-lift", name: "Lift Dosen", group: "room" },
  { key: "meeting", name: "Ruang Rapat", group: "room" },
];

test("fitsEditorThreshold", () => {
  assert.equal(fitsEditor(1023), false);
  assert.equal(fitsEditor(1024), true);
});

test("filterTreeKeepsLayers", () => {
  assert.deepEqual(filterTree(items, "lift"), items.slice(0, 4));
});

test("filterTreeIgnoresCaseAndSpaces", () => {
  assert.deepEqual(filterTree(items, "  LIFT "), filterTree(items, "lift"));
  assert.deepEqual(filterTree(items, ""), items);
});

test("dragAxisPosition", () => {
  assert.equal(dragAxis(1, 25, "position"), 1.25);
});

test("dragAxisRotation", () => {
  assert.equal(dragAxis(10, 4, "rotation"), 12);
});

test("dragAxisSizeFloor", () => {
  assert.equal(dragAxis(0.1, -50, "size"), 0.05);
});

test("everyEditorKeyExistsInBothLocales", () => {
  const editorKeys = (locale: Record<string, string>) =>
    Object.keys(locale).filter((key) => key.startsWith("editor3d.ui.")).sort();
  const keys = editorKeys(en);
  assert.ok(keys.length > 0);
  assert.deepEqual(editorKeys(id), keys);
  for (const locale of [en, id] as Record<string, string>[]) {
    for (const key of keys) assert.ok(locale[key].trim(), key);
  }
});

test("selectHidesGizmosForObjectsAndRooms", () => {
  assert.equal(gizmoMode("select", false), null);
  assert.equal(gizmoMode("select", true), null);
  assert.equal(gizmoMode("move", false), "move");
  assert.equal(gizmoMode("move", true), "move");
  assert.equal(gizmoMode("rotate", false), "rotate");
  assert.equal(gizmoMode("rotate", true), "move");
});

test("editor errors map each operation to translated copy and log technical details", (context) => {
  const log = context.mock.method(console, "error", () => {});
  const detail = new Error("createHeightfield failed");
  const operations = [
    "load", "mesh", "bake", "check", "route", "save", "preview",
    "publish", "photo", "pick", "viewport",
  ] as const;
  for (const operation of operations) {
    const key = reportEditorError(operation, detail);
    assert.equal(key, `editor3d.failure.${operation}`);
    assert.ok(id[key].trim() && en[key].trim(), key);
    assert.notEqual(id[key], en[key]);
    assert.ok(!id[key].includes(detail.message) && !en[key].includes(detail.message));
    assert.equal(log.mock.calls.at(-1)?.arguments[1], detail);
  }
  assert.equal(log.mock.callCount(), operations.length);
});

test("GPU pick completion uses the latest locale callback for the original tool", async () => {
  const tool = { kind: "object", preset: "patch" } as const;
  const names: string[] = [];
  const pending = Promise.resolve([0, 0, 0] as [number, number, number]);
  let current = { tool, onPlace: () => { names.push("Tambal lantai"); } };
  const complete = pending.then((point) => applyPickedPoint(tool, current, point));
  current = { tool, onPlace: () => { names.push("Floor patch"); } };
  await complete;
  applyPickedPoint(tool, { ...current, tool: { ...tool } }, [0, 0, 0]);
  applyPickedPoint(tool, { ...current, tool: null }, [0, 0, 0]);
  assert.deepEqual(names, ["Floor patch"]);
});

test("route and publish messages distinguish actual conflicts from data prerequisites", (context) => {
  context.mock.method(console, "error", () => {});
  const cases = [
    ["route", 409, "bake is stale: bake again", "routeStale"],
    ["route", 409, "map version not aligned", "notAligned"],
    ["route", 409, "area not served: floor", "route"],
    ["route", 500, "bake is stale: bake again", "route"],
    ["publish", 409, "stale revision", "publishStale"],
    ["publish", 409, "mesh changed: bake again", "publishStale"],
    ["publish", 409, "add a room first", "publishNoRoom"],
    ["publish", 409, "map version not aligned", "notAligned"],
    ["publish", 409, "no walkable area to publish", "publishNoWalkable"],
    ["publish", 409, "no route graph to publish: the scan path is empty", "publishNoGraph"],
    ["publish", 409, "route graph is invalid: sample details", "publish"],
  ] as const;
  for (const [operation, status, detail, expected] of cases) {
    const key = reportEditorError(operation, new ApiError(detail, status));
    assert.equal(key, `editor3d.failure.${expected}`, detail);
    assert.ok(id[key].trim() && en[key].trim(), key);
  }
});

test("a failed photo request never leaves the previous photo on screen", (context) => {
  context.mock.method(console, "error", () => {});
  // Jaringan putus atau badan respons gagal dibaca: foto lama harus hilang, bukan tetap di bawah pesan galat.
  assert.deepEqual(photoOutcome({ ok: false, error: new TypeError("Failed to fetch") }),
    { photo: null, error: "editor3d.failure.photo" });
  assert.deepEqual(photoOutcome({ ok: false, status: 500 }), { photo: null, error: "editor3d.failure.photo" });
  assert.deepEqual(photoOutcome({ ok: false, status: 404 }), { photo: null, error: "area.noScanPhotoYet" });
});

test("a loaded photo keeps a valid heading and drops an unreadable one", () => {
  assert.deepEqual(photoOutcome({ ok: true, url: "blob:a", heading: " 12.5 " }),
    { photo: { url: "blob:a", heading: 12.5 }, error: null });
  for (const heading of [null, "", "  ", "abc"]) {
    assert.deepEqual(photoOutcome({ ok: true, url: "blob:b", heading }), { photo: { url: "blob:b", heading: null }, error: null });
  }
});
