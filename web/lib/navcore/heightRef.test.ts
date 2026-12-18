import assert from "node:assert/strict";
import { test } from "node:test";
import { fixQuality } from "./guard.ts";
import { createHeightRef, HEIGHT_REF } from "./heightRef.ts";

const filled = (...v: number[]) => {
  const r = createHeightRef();
  v.forEach(x => r.accept(x));
  return r;
};

test("reference needs three accepted heights but eye needs one", () => {
  const r = createHeightRef();
  assert.equal(r.reference(), null);
  assert.equal(r.eye(), null);
  r.accept(1.4);
  assert.equal(r.eye(), 1.4);
  assert.equal(r.reference(), null);
  r.accept(1.6);
  assert.equal(r.reference(), null);
  r.accept(1.5);
  assert.equal(r.reference(), 1.5);
});

test("accept keeps only the newest window", () => {
  const r = createHeightRef();
  for (let i = 0; i < 15; i++) r.accept(1.0);
  for (let i = 0; i < 15; i++) r.accept(1.5);
  assert.equal(r.size, HEIGHT_REF.window);
  assert.equal(r.reference(), 1.5);
});

test("three consistent deviations reseed the reference", () => {
  const r = filled(1.14, 1.13, 1.48);
  assert.equal(r.reference(), 1.14);
  assert.equal(fixQuality({ inliers: 600, cameraHeightM: 1.5, referenceHeightM: r.reference() }).reason, "tinggi_menyimpang");
  assert.equal(r.deviated(1.5), false);
  assert.equal(r.deviated(1.58), false);
  assert.equal(r.deviated(1.57), true);
  assert.equal(r.reference(), 1.57);
  assert.equal(r.eye(), 1.57);
  assert.equal(fixQuality({ inliers: 600, cameraHeightM: 1.55, referenceHeightM: r.reference() }).ok, true);
});

test("deviations that disagree with each other never reseed", () => {
  const r = filled(1.14, 1.13, 1.15);
  for (const h of [1.5, 1.9, 1.3, 1.7, 1.45, 1.95]) assert.equal(r.deviated(h), false);
  assert.equal(r.reference(), 1.14);
});

test("an accepted fix restarts the count", () => {
  const r = filled(1.14, 1.13, 1.15);
  r.deviated(1.5);
  r.deviated(1.52);
  r.accept(1.14);
  assert.equal(r.deviated(1.51), false);
  assert.equal(r.deviated(1.5), false);
  assert.equal(r.deviated(1.52), true);
});

test("reset clears values and pending deviations", () => {
  const r = filled(1.1, 1.2, 1.3);
  r.deviated(1.6);
  r.reset();
  assert.equal(r.size, 0);
  assert.equal(r.reference(), null);
  assert.equal(r.eye(), null);
  assert.equal(r.deviated(1.6), false);
  assert.equal(r.deviated(1.6), false);
  assert.equal(r.deviated(1.6), true);
});
