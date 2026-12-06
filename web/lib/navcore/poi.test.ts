// Port PoiPointerLayoutTests dan PoiLabel native, plus pemetaan minimap native (MiniMap.cs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gridFromRows } from "./route.ts";
import {
  POI_PIN, bobOffsetM, formatPoiLabel, labelMetresPerPixel, minimapFit, minimapPixel, pointerScale, tipOffsetY,
} from "./poi.ts";

const near = (a: number, b: number, msg = "") => assert.ok(Math.abs(a - b) < 1e-9, `${msg} ${a} vs ${b}`);

test("pointerScaleFitsTheModelToTheTargetHeight", () => {
  near(pointerScale(4.52, 0.35), 0.35 / 4.52);
  assert.equal(pointerScale(0, 0.35), 0);
  assert.equal(pointerScale(Number.NaN, 0.35), 0);
  assert.equal(pointerScale(4.52, 0), 0);
});

test("tipOffsetPutsTheLowestVertexOnTheOrigin", () => {
  near(tipOffsetY(-1.97, 0.1), 0.197);
  near(tipOffsetY(0, 0.1), 0);
});

test("poiLabelUsesNameCommaAndOneDecimalMetres", () => {
  assert.equal(formatPoiLabel("Lift", 3.24), "Lift, 3.2 m");
  assert.equal(formatPoiLabel("", 12), "?, 12.0 m");
  assert.equal(formatPoiLabel(null, 0.05), "?, 0.1 m");
});

test("bobMovesFourCentimetresAtPointEightHertz", () => {
  near(bobOffsetM(0), 0);
  near(bobOffsetM(1 / 3.2), 0.04, "puncak seperempat periode");
  near(bobOffsetM(1.25), bobOffsetM(0), "satu periode 1,25 s");
});

test("labelScalesWithDistanceWithinNativeBounds", () => {
  near(labelMetresPerPixel(4), 0.002);
  near(labelMetresPerPixel(0.5), 0.0008);
  near(labelMetresPerPixel(50), 0.004);
});

test("minimapFitsTheWalkableBoundingBox", () => {
  // 4 x 3 sel 1 m, origin (10, 20); walkable hanya kolom 1..2 pada baris tengah dan atas
  const grid = gridFromRows(["#..#", "#..#", "####"], 1, [10, 20]);
  const fit = minimapFit(grid);
  assert.deepEqual(fit, { minX: 11, minY: 21, span: 2 });
  assert.deepEqual(minimapPixel(fit, [11, 21]), [16, 239]);
  assert.deepEqual(minimapPixel(fit, [13, 23]), [240, 15]);
});

test("minimapFallsBackToTheWholeGridWhenNothingIsWalkable", () => {
  const fit = minimapFit(gridFromRows(["##", "##"], 0.5, [0, 0]));
  assert.deepEqual(fit, { minX: 0, minY: 0, span: 1 });
});

test("pinHeightsFollowTheField26NovFix", () => {
  // Native PoiPin.cs commit a379b68: ujung 0,75 m dan badan 0,5 m sesuai uji lapangan 26 Nov.
  assert.equal(POI_PIN.tipHeightM, 0.75);
  assert.equal(POI_PIN.pointerHeightM, 0.5);
});
