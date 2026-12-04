import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedRoles, clampYaw, nextPresetNumber, objectKey, presetObject, problemList, publishSummary, roomNameTaken,
  routeTargetId, validObject, validRoomName, withinFootprint, type PresetKind,
} from "./editorLogic.ts";
import type { NavObjectData, Vec3 } from "./types.ts";
import type { NavGrid } from "../api.ts";

const point: Vec3 = [3, 4, 7];
const cases: [PresetKind, string, NavObjectData["shape"], NavObjectData["role"], Vec3, number, boolean][] = [
  ["patch", "Tambal lantai", "plane", "walkable", [1, 1, 0], 0.5, false],
  ["obstacle", "Penghalang", "box", "obstacle", [1, 1, 2], 1.5, false],
  ["no_walk", "Zona larangan", "box", "no_walk", [2, 2, 2], 1.5, false],
  ["ignore", "Abaikan serpihan", "box", "ignore", [1, 1, 1], 7, false],
  ["occluder", "Penutup oklusi", "box", "none", [1, 1, 2], 1.5, true],
];
for (const [kind, label, shape, role, size, z, occluder] of cases) {
  test(`preset ${kind} uses the correct role and geometry`, () => {
    const object = presetObject(kind, point, 0.5, 3, label);
    assert.deepEqual(object, {
      name: `${label} 3`, shape, role, size, center: [3, 4, z], yaw_deg: 0, occluder,
    });
    assert.equal(validObject(object), true);
  });
}

test("allowedRoles follows shape-specific server rules", () => {
  assert.deepEqual(allowedRoles("plane"), ["walkable", "none"]);
  assert.deepEqual(allowedRoles("box"), ["obstacle", "no_walk", "ignore", "none"]);
});

test("preset numbering counts matching name prefixes and server keys are stable", () => {
  const objects = [
    { id: 4, ...presetObject("patch", point, 0, 7, "Tambal lantai") },
    { id: 5, ...presetObject("patch", point, 0, 9, "Tambal lantai"), name: "Tambal lantai dekat pintu" },
    { id: 6, ...presetObject("obstacle", point, 0, 1, "Penghalang") },
  ];
  assert.equal(nextPresetNumber(objects, "Tambal lantai"), 3);
  assert.equal(nextPresetNumber(objects, "Penghalang"), 2);
  assert.equal(nextPresetNumber(objects, "Abaikan serpihan"), 1);
  assert.equal(objectKey(42), "s42");
});

test("clampYaw limits angles without wrapping", () => {
  assert.deepEqual([-201, -180, -5, 45, 180, 200].map(clampYaw), [-180, -180, -5, 45, 180, 180]);
});

test("validation rejects malformed objects before sending them to the server", () => {
  const box = presetObject("obstacle", point, 0, 1, "Penghalang");
  const plane = presetObject("patch", point, 0, 1, "Tambal lantai");
  assert.equal(validObject({ ...box, name: " " }), false);
  assert.equal(validObject({ ...box, name: "x".repeat(81) }), false);
  assert.equal(validObject({ ...box, center: [NaN, 0, 0] }), false);
  assert.equal(validObject({ ...box, size: [100, 0.1, 20], yaw_deg: 360 }), true);
  assert.equal(validObject({ ...box, size: [1, 1, 20.01] }), false);
  assert.equal(validObject({ ...box, size: [101, 1, 1] }), false);
  assert.equal(validObject({ ...box, role: "walkable" }), false);
  assert.equal(validObject({ ...plane, size: [1, 1, 0.01] }), false);
  assert.equal(validObject({ ...plane, yaw_deg: -361 }), false);
});

const next: NavGrid = {
  width: 3, height: 1, cell_m: 0.1, origin: [1, 2], frame: "building", units: "m", bits: "Bg==",
};

test("publish summary reports the first publication", () => {
  assert.deepEqual(publishSummary(null, next), { kind: "first" });
});

test("publish summary requires identical grid geometry", () => {
  for (const patch of [{ width: 2 }, { height: 2 }, { cell_m: 0.2 }, { origin: [1, 3] as [number, number] }]) {
    assert.deepEqual(publishSummary({ ...next, ...patch }, next), { kind: "geometry_changed" });
  }
});

test("publish summary counts added and removed cells, ignoring padding bits", () => {
  assert.deepEqual(publishSummary({ ...next, bits: "+Q==" }, next), {
    kind: "diff", added: 2, removed: 1,
  });
  assert.deepEqual(publishSummary(next, next), { kind: "diff", added: 0, removed: 0 });
});

test("problem list places rooms first and excludes the largest and tiny islands", () => {
  assert.deepEqual(problemList({
    room_issues: [{ room_id: 7, name: "Lab", kind: "far", distance_m: 2.4 }],
    islands: [
      { cells: 10, area_m2: 0.10, center: [2, 3] },
      { cells: 70, area_m2: 0.70, center: [4, 5] },
      { cells: 800, area_m2: 8.00, center: [1, 8] },
    ],
  }), [
    { key: "room-7-far-0", kind: "far", roomId: 7, center: null },
    { key: "island-1", kind: "island", center: [4, 5], areaM2: 0.70 },
  ]);
  assert.deepEqual(problemList({ room_issues: [], islands: [] }), []);
});

test("roomNameTaken ignores self and trims", () => {
  const rooms = [{ id: 1, name: "Lab", x: 0, y: 0 }, { id: 2, name: "Dapur", x: 1, y: 1 }];
  assert.equal(roomNameTaken(rooms, "  Lab "), true);
  assert.equal(roomNameTaken(rooms, "Lab", 1), false);
  assert.equal(roomNameTaken(rooms, "Lab", 2), true);
  assert.equal(roomNameTaken(rooms, "lab"), false);
  assert.equal(roomNameTaken(rooms, "Gudang"), false);
});

test("validRoomName trims and counts code points up to 80", () => {
  assert.equal(validRoomName(""), false);
  assert.equal(validRoomName("   "), false);
  assert.equal(validRoomName(" Lab "), true);
  assert.equal(validRoomName("a".repeat(80)), true);
  assert.equal(validRoomName("a".repeat(81)), false);
  assert.equal(validRoomName("\u{1F3E5}".repeat(80)), true);
  assert.equal(validRoomName("\u{1F3E5}".repeat(81)), false);
});

test("withinFootprint accepts points over the mesh footprint only", () => {
  const bounds = { min: [-30, -5, -1] as Vec3, max: [-5, 10, 3] as Vec3 };
  assert.equal(withinFootprint([-20, 0], bounds), true);
  assert.equal(withinFootprint([-30, 10], bounds), true);
  assert.equal(withinFootprint([-41.85, 35.31], bounds), false);
  assert.equal(withinFootprint([-20, -5.01], bounds), false);
});

test("routeTargetId drops a destination that no longer exists", () => {
  const rooms = [{ id: 3, name: "Lobi", x: 0, y: 0 }];
  assert.equal(routeTargetId(rooms, 3), 3);
  assert.equal(routeTargetId(rooms, 9), null);
  assert.equal(routeTargetId(rooms, null), null);
});

test("presetObject uses the supplied localized label and numbers its prefix", () => {
  const label = "Floor patch";
  const object = presetObject("patch", point, 0.5, 4, label);
  assert.equal(object.name, "Floor patch 4");
  assert.equal(nextPresetNumber([{ id: 1, ...object }], label), 2);
});
