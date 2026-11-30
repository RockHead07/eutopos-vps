import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedRoles, clampYaw, nextPresetNumber, objectKey, presetObject, validObject,
  type PresetKind,
} from "./editorLogic.ts";
import type { NavObjectData, Vec3 } from "./types.ts";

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
    const object = presetObject(kind, point, 0.5, 3);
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
    { id: 4, ...presetObject("patch", point, 0, 7) },
    { id: 5, ...presetObject("patch", point, 0, 9), name: "Tambal lantai dekat pintu" },
    { id: 6, ...presetObject("obstacle", point, 0, 1) },
  ];
  assert.equal(nextPresetNumber(objects, "patch"), 3);
  assert.equal(nextPresetNumber(objects, "obstacle"), 2);
  assert.equal(nextPresetNumber(objects, "ignore"), 1);
  assert.equal(objectKey(42), "s42");
});

test("clampYaw limits angles without wrapping", () => {
  assert.deepEqual([-201, -180, -5, 45, 180, 200].map(clampYaw), [-180, -180, -5, 45, 180, 180]);
});

test("validation rejects malformed objects before sending them to the server", () => {
  const box = presetObject("obstacle", point, 0, 1);
  const plane = presetObject("patch", point, 0, 1);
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
