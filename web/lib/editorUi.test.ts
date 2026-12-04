import { test } from "node:test";
import assert from "node:assert/strict";
import { dragAxis, filterTree, fitsEditor, gizmoMode, type TreeItem } from "./editorUi.ts";
import { en } from "./i18n/en.ts";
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
