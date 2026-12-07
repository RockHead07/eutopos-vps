import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClipboardItem } from "./editorClipboard.ts";

const items = {
  object: { v: 1, kind: "nav-object", area_id: "a", floor_z: 0.2, object: {
    name: "Box", shape: "box", role: "obstacle", occluder: false, center: [1, 2, 1.2], size: [1, 1, 2], yaw_deg: 0,
  } },
  room: { v: 1, kind: "room", area_id: "a", room: { name: "Ruang", x: 1, y: 2 } },
  link: { v: 1, kind: "link", map_set_id: 1, link: { name: "Tangga", kind: "stairs",
    a: { area_id: "a", x: 1, y: 2, z: 3 }, b: { area_id: "b", x: 4, y: 5, z: 6 },
    bidirectional: true, cost_factor: 1,
  } },
  pose: { v: 1, kind: "pose", map_set_id: 1, entry_id: 2, pose: { tx: 1, ty: 2, tz: 3, yaw_deg: 4 } },
} satisfies Record<string, ClipboardItem>;

test("read returns null for missing, broken, or unknown items", async () => {
  const { readClipboard } = await import("./editorClipboard.ts");
  for (const raw of [null, "{", '{"v":2}', '{"v":1,"kind":"unknown"}', '{"v":1,"kind":"room"}',
    JSON.stringify({ ...items.link, link: { ...items.link.link, cost_factor: -1 } }),
    JSON.stringify({ ...items.object, object: { ...items.object.object, center: [1, 2] } }),
    JSON.stringify({ ...items.pose, pose: { ...items.pose.pose, ty: null } })]) {
    assert.equal(readClipboard({ getItem: () => raw }), null);
  }
});

test("write then read round trips each kind", async () => {
  const { CLIPBOARD_KEY, readClipboard, writeClipboard } = await import("./editorClipboard.ts");
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } };
  for (const item of Object.values(items)) {
    assert.equal(writeClipboard(storage, item), true);
    assert.ok(data.has(CLIPBOARD_KEY));
    assert.deepEqual(readClipboard(storage), item);
  }
});

test("storage errors become an empty clipboard", async () => {
  const { readClipboard, writeClipboard } = await import("./editorClipboard.ts");
  const fail = () => { throw new Error("storage denied"); };
  assert.equal(readClipboard({ getItem: fail }), null);
  assert.equal(writeClipboard({ setItem: fail }, items.room), false);
});

test("copyName skips taken numbers", async () => {
  const { copyName } = await import("./editorClipboard.ts");
  assert.equal(copyName("Tangga", ["Tangga", "Tangga 2"]), "Tangga 3");
  assert.equal(copyName("Tangga", []), "Tangga 2");
});

test("pasteObject same area offsets x and renames", async () => {
  const { pasteObject } = await import("./editorClipboard.ts");
  assert.deepEqual(pasteObject(items.object, "a", 3.4, ["Box", "Box 2"]),
    { ...items.object.object, center: [1.5, 2, 1.2], name: "Box 3" });
});

test("pasteObject other area keeps height above floor", async () => {
  const { pasteObject } = await import("./editorClipboard.ts");
  const pasted = pasteObject(items.object, "b", 3.4, []);
  assert.equal(pasted.name, "Box");
  assert.deepEqual(pasted.center, [1, 2, 4.4]);
  assert.equal(pasteObject(items.object, "b", null, ["Box"]).name, "Box 2");
  assert.deepEqual(pasteObject(items.object, "b", null, []).center, [1, 2, 1.2]);
  assert.deepEqual(pasteObject({ ...items.object, floor_z: null }, "b", 3.4, []).center, [1, 2, 1.2]);
});

test("pasteObject plane uses target floor", async () => {
  const { pasteObject } = await import("./editorClipboard.ts");
  const item: Extract<ClipboardItem, { kind: "nav-object" }> = {
    ...items.object, floor_z: null, object: { ...items.object.object, shape: "plane", role: "walkable", size: [1, 1, 0] },
  };
  assert.deepEqual(pasteObject(item, "b", 3.4, []).center, [1, 2, 3.4]);
});

test("pasteRoom renames only on clash", async () => {
  const { pasteRoom } = await import("./editorClipboard.ts");
  assert.deepEqual(pasteRoom(items.room, "b", []), items.room.room);
  assert.deepEqual(pasteRoom(items.room, "b", ["Ruang"]), { ...items.room.room, name: "Ruang 2" });
  assert.deepEqual(pasteRoom(items.room, "a", []), { ...items.room.room, name: "Ruang 2", x: 1.5 });
  const name = "A".repeat(80);
  assert.equal(pasteRoom({ ...items.room, room: { ...items.room.room, name } }, "a", []).name,
    "A".repeat(78) + " 2");
});

test("pasteLink refuses other map sets and non-members, offsets both ends", async () => {
  const { pasteLink } = await import("./editorClipboard.ts");
  assert.deepEqual(pasteLink(items.link, 2, ["a", "b"], []), { ok: false, reason: "other_map_set" });
  assert.deepEqual(pasteLink(items.link, 1, ["a"], []), { ok: false, reason: "not_members" });
  assert.deepEqual(pasteLink(items.link, 1, ["a", "b"], ["Tangga", "Tangga 2"]), {
    ok: true, body: { ...items.link.link, name: "Tangga 3",
      a: { ...items.link.link.a, x: 1.5 }, b: { ...items.link.link.b, x: 4.5 } },
  });
});

test("a recent paste remains selectable without replacing a newer server link", async () => {
  const { withRecentLink } = await import("./editorClipboard.ts");
  const link = { ...items.link.link, id: 3 };
  const updated = { ...link, name: "Updated" };
  assert.deepEqual(withRecentLink([], link), [link]);
  assert.deepEqual(withRecentLink([updated], link), [updated]);
  assert.deepEqual(withRecentLink([link, updated], null), [link, updated]);
});

test("copyName advances an existing number", async () => {
  const { copyName } = await import("./editorClipboard.ts");
  assert.equal(copyName("Tangga 1", ["Tangga 1"]), "Tangga 2");
});

test("copyName skips the next number when taken", async () => {
  const { copyName } = await import("./editorClipboard.ts");
  assert.equal(copyName("Tangga 1", ["Tangga 1", "Tangga 2"]), "Tangga 3");
});

test("copyName advances past double digits", async () => {
  const { copyName } = await import("./editorClipboard.ts");
  assert.equal(copyName("Penghalang 9", ["Penghalang 9", "Penghalang 10"]), "Penghalang 11");
});

test("copyName leaves a number inside the label alone", async () => {
  const { copyName } = await import("./editorClipboard.ts");
  assert.equal(copyName("Lantai 10 B", ["Lantai 10 B"]), "Lantai 10 B 2");
  assert.equal(copyName("Lantai 0", ["Lantai 0"]), "Lantai 0 2");
});

test("pasteLink advances an existing number", async () => {
  const { pasteLink } = await import("./editorClipboard.ts");
  const result = pasteLink({ ...items.link, link: { ...items.link.link, name: "Tangga 1" } }, 1, ["a", "b"], ["Tangga 1"]);
  assert.equal(result.ok && result.body.name, "Tangga 2");
});

test("cut item pastes back in place with its name", async () => {
  const { pasteObject, pasteRoom, pasteLink } = await import("./editorClipboard.ts");
  assert.deepEqual(pasteObject({ ...items.object, cut: true }, "a", 3.4, []), items.object.object);
  assert.deepEqual(pasteRoom({ ...items.room, cut: true }, "a", []), items.room.room);
  assert.deepEqual(pasteLink({ ...items.link, cut: true }, 1, ["a", "b"], []), { ok: true, body: items.link.link });
});

test("cut item renames when the name is taken", async () => {
  const { pasteObject, pasteRoom, pasteLink } = await import("./editorClipboard.ts");
  assert.deepEqual(pasteObject({ ...items.object, cut: true }, "a", null, ["Box"]),
    { ...items.object.object, name: "Box 2" });
  assert.deepEqual(pasteRoom({ ...items.room, cut: true }, "a", ["Ruang"]), { ...items.room.room, name: "Ruang 2" });
  assert.deepEqual(pasteLink({ ...items.link, cut: true }, 1, ["a", "b"], ["Tangga"]),
    { ok: true, body: { ...items.link.link, name: "Tangga 2" } });
});

test("cut item pasted in another area behaves like a copy", async () => {
  const { pasteObject, pasteRoom } = await import("./editorClipboard.ts");
  assert.deepEqual(pasteObject({ ...items.object, cut: true }, "b", 3.4, ["Box"]),
    pasteObject(items.object, "b", 3.4, ["Box"]));
  assert.deepEqual(pasteRoom({ ...items.room, cut: true }, "b", ["Ruang"]), pasteRoom(items.room, "b", ["Ruang"]));
});

test("afterPaste clears the cut flag", async () => {
  const { afterPaste, pasteRoom } = await import("./editorClipboard.ts");
  const item = { ...items.room, cut: true };
  const next = afterPaste(item);
  assert.deepEqual(next, { ...items.room, cut: false });
  assert.equal(item.cut, true);
  if (next.kind !== "room") assert.fail("afterPaste changed the item kind");
  assert.deepEqual(pasteRoom(next, "a", []), { ...items.room.room, name: "Ruang 2", x: 1.5 });
});

test("read accepts items with and without cut", async () => {
  const { readClipboard } = await import("./editorClipboard.ts");
  for (const item of [items.pose, { ...items.pose, cut: true }, { ...items.pose, cut: false }]) {
    assert.deepEqual(readClipboard({ getItem: () => JSON.stringify(item) }), item);
  }
  assert.equal(readClipboard({ getItem: () => JSON.stringify({ ...items.pose, cut: "true" }) }), null);
});

test("replacing the cut flag preserves a newer clipboard item", async () => {
  const { afterPaste, readClipboard, replaceClipboard, writeClipboard } = await import("./editorClipboard.ts");
  let value = "";
  const storage = { getItem: () => value, setItem: (_: string, next: string) => { value = next; } };
  const cut = { ...items.room, cut: true };
  writeClipboard(storage, cut);
  assert.equal(replaceClipboard(storage, cut, afterPaste(cut)), true);
  assert.deepEqual(readClipboard(storage), afterPaste(cut));
  writeClipboard(storage, items.object);
  assert.equal(replaceClipboard(storage, cut, afterPaste(cut)), false);
  assert.deepEqual(readClipboard(storage), items.object);
});
