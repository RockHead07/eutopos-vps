// Gaya rute yang bisa dikustom (spec 5.2a, rencana Task 3d bagian chevron).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_ROUTE_STYLE, parseRouteStyle, resolveStyleName, styleAssetUrl } from "./routeStyle.ts";

test("routeStyleDefaultsToChevron", () => {
  const { style, warnings } = parseRouteStyle({});
  assert.deepEqual(style, DEFAULT_ROUTE_STYLE);
  assert.equal(style.mode, "chevron");
  assert.equal(style.chevron.image, null);
  assert.deepEqual(warnings, []);
});

test("routeStyleNeverThrows", () => {
  for (const raw of [null, "teks", 42, [], { chevron: "rusak" }]) {
    const { style, warnings } = parseRouteStyle(raw);
    assert.deepEqual(style, DEFAULT_ROUTE_STYLE);
    assert.ok(warnings.length > 0, JSON.stringify(raw));
  }
});

test("routeStyleUnknownModeFallsBackToChevron", () => {
  const { style, warnings } = parseRouteStyle({ mode: "laser" });
  assert.equal(style.mode, "chevron");
  assert.equal(warnings.length, 1);
});

test("routeStyleKeepsValidChevronValues", () => {
  const { style, warnings } = parseRouteStyle({
    chevron: { image: "panah.png", color: "#ff8800", opacity: 0.7, spacingM: 1.2, lengthM: 0.6, widthM: 0.6,
      maxAheadM: 10, fadeM: 3, flowSpeedMps: 0.8 },
  });
  assert.deepEqual(warnings, []);
  assert.equal(style.chevron.image, "panah.png");
  assert.equal(style.chevron.color, "#ff8800");
  assert.equal(style.chevron.spacingM, 1.2);
  assert.equal(style.chevron.flowSpeedMps, 0.8);
});

test("routeStyleClampsChevron", () => {
  const { style, warnings } = parseRouteStyle({
    chevron: { spacingM: 0.1, maxAheadM: 100, fadeM: 50, flowSpeedMps: 9, opacity: 0, lengthM: 3, widthM: 0.05 },
  });
  assert.equal(style.chevron.spacingM, 0.5);
  assert.equal(style.chevron.maxAheadM, 30);
  assert.equal(style.chevron.fadeM, 30);
  assert.equal(style.chevron.flowSpeedMps, 2);
  assert.equal(style.chevron.opacity, 0.2);
  assert.equal(style.chevron.lengthM, 1.5);
  assert.equal(style.chevron.widthM, 0.2);
  assert.equal(warnings.length, 7);
});

test("routeStyleRejectsUnsafeImagesAndBadColors", () => {
  for (const image of ["../rahasia.png", "https://contoh.test/a.png", "/abs.png", "a.gif", 3]) {
    const { style, warnings } = parseRouteStyle({ chevron: { image } });
    assert.equal(style.chevron.image, null, String(image));
    assert.equal(warnings.length, 1, String(image));
  }
  const { style, warnings } = parseRouteStyle({ chevron: { color: "biru" } });
  assert.equal(style.chevron.color, DEFAULT_ROUTE_STYLE.chevron.color);
  assert.equal(warnings.length, 1);
});

test("resolveStyleNamePrefersSafeQuery", () => {
  assert.equal(resolveStyleName("default", "uji-1"), "uji-1");
  assert.equal(resolveStyleName("default", "../x"), "default");
  assert.equal(resolveStyleName("biru", null), "biru");
  assert.equal(resolveStyleName(undefined, null), "default");
  assert.equal(resolveStyleName("Bad Name", null), "default");
});

test("styleAssetUrlStaysInsideTheStyleFolder", () => {
  assert.equal(styleAssetUrl("uji-1", "route-style.json"), "/route-style/uji-1/route-style.json");
  assert.equal(styleAssetUrl("uji-1", "panah.png"), "/route-style/uji-1/panah.png");
});

test("customImageKeepsItsOwnColorsUnlessAColorIsGiven", () => {
  assert.equal(parseRouteStyle({ chevron: { image: "panah.png" } }).style.chevron.color, "#FFFFFF");
  assert.equal(parseRouteStyle({ chevron: { image: "panah.png", color: "#00ff00" } }).style.chevron.color, "#00ff00");
  assert.equal(parseRouteStyle({ chevron: { image: "../x.png" } }).style.chevron.color, DEFAULT_ROUTE_STYLE.chevron.color);
});
