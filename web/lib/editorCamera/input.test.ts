import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorCameraInput } from "./input.ts";

test("wasdIgnoredWithoutRightButton", () => {
  const input = new EditorCameraInput();
  input.key("KeyW", true);
  const frame = input.frame(1);
  assert.equal(frame.mode, "idle");
  assert.deepEqual(frame.move, [0, 0, 0]);
});

test("rightButtonWithWMovesForward", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.key("KeyW", true);
  assert.deepEqual(input.frame(1).move, [0, 0, 3]);
});

test("qeMoveAlongWorldUp", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.key("KeyE", true);
  assert.equal(input.frame(1).move[1], 3);
  input.key("KeyE", false);
  input.key("KeyQ", true);
  assert.equal(input.frame(1).move[1], -3);
});

test("shiftTriplesSpeed", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.key("KeyW", true);
  input.key("ShiftLeft", true);
  assert.deepEqual(input.frame(1).move, [0, 0, 9]);
});

test("diagonalIsNormalized", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.key("KeyW", true);
  input.key("KeyD", true);
  assert.ok(Math.abs(Math.hypot(...input.frame(1).move) - 3) < 1e-9);
});

test("rightLooks", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.pointerMove(10, -4);
  const frame = input.frame(1);
  assert.equal(frame.mode, "look");
  assert.deepEqual(frame.rotate, [10, -4]);
});

test("wheelWhileFlyingChangesSpeed", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.wheel(-100);
  const frame = input.frame(1);
  assert.ok(Math.abs(frame.speed - 3.6) < 1e-9);
  assert.equal(frame.zoom, 0);
  assert.equal(frame.speedChanged, true);
  assert.equal(input.frame(1).speedChanged, false);

  const slower = new EditorCameraInput();
  slower.pointerDown(2, false);
  slower.wheel(100);
  slower.wheel(100);
  assert.ok(Math.abs(slower.frame(1).speed - 2.0833) < 1e-4);
});

test("speedIsClamped", () => {
  const faster = new EditorCameraInput();
  const slower = new EditorCameraInput();
  faster.pointerDown(2, false);
  slower.pointerDown(2, false);
  for (let i = 0; i < 30; i++) {
    faster.wheel(-100);
    slower.wheel(100);
  }
  assert.equal(faster.speed, 20);
  assert.equal(slower.speed, 0.5);
});

test("wheelWithoutRightButtonZooms", () => {
  const input = new EditorCameraInput();
  input.wheel(-100);
  const frame = input.frame(1);
  assert.ok(frame.zoom > 0);
  assert.equal(frame.speed, 3);
  assert.equal(frame.speedChanged, false);
});

test("altLeftOrbits", () => {
  const input = new EditorCameraInput();
  input.pointerDown(0, true);
  input.pointerMove(6, 2);
  const frame = input.frame(1);
  assert.equal(frame.mode, "orbit");
  assert.deepEqual(frame.rotate, [6, 2]);
});

test("leftWithoutAltDoesNothing", () => {
  const input = new EditorCameraInput();
  input.pointerDown(0, false);
  input.pointerMove(6, 2);
  const frame = input.frame(1);
  assert.equal(frame.mode, "idle");
  assert.deepEqual(frame.rotate, [0, 0]);
});

test("middlePans", () => {
  const input = new EditorCameraInput();
  input.pointerDown(1, false);
  input.pointerMove(5, 7);
  const frame = input.frame(1);
  assert.equal(frame.mode, "pan");
  assert.deepEqual(frame.pan, [5, 7]);
});

test("altRightDollies", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, true);
  input.pointerMove(0, 10);
  const frame = input.frame(1);
  assert.equal(frame.mode, "dolly");
  assert.notEqual(frame.zoom, 0);
  assert.equal(input.flying, false);
});

test("releaseRightStopsFlying", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.key("KeyW", true);
  input.pointerUp(2);
  assert.deepEqual(input.frame(1).move, [0, 0, 0]);
  assert.equal(input.flying, false);
  input.pointerDown(2, false);
  assert.deepEqual(input.frame(1).move, [0, 0, 0]);
});

test("blurReleasesEverything", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.key("KeyW", true);
  input.key("ShiftLeft", true);
  input.blur();
  input.pointerDown(2, false);
  assert.deepEqual(input.frame(1).move, [0, 0, 0]);
  input.key("KeyW", true);
  assert.deepEqual(input.frame(1).move, [0, 0, 3]);
});

test("topViewDisablesFly", () => {
  const input = new EditorCameraInput();
  input.setTopView(true);
  input.pointerDown(2, false);
  input.key("KeyW", true);
  assert.deepEqual(input.frame(1).move, [0, 0, 0]);
  assert.equal(input.flying, false);
  input.pointerMove(3, 4);
  const frame = input.frame(1);
  assert.equal(frame.mode, "pan");
  assert.deepEqual(frame.pan, [3, 4]);
});

test("suppressShortcutsWhileFlying", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  assert.equal(input.suppressShortcuts, true);
  input.pointerUp(2);
  assert.equal(input.suppressShortcuts, false);
});

test("frameConsumesDeltas", () => {
  const input = new EditorCameraInput();
  input.pointerDown(2, false);
  input.pointerMove(10, 0);
  assert.deepEqual(input.frame(1).rotate, [10, 0]);
  assert.deepEqual(input.frame(1).rotate, [0, 0]);
});
