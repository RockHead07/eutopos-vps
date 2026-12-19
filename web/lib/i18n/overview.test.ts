import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "./en.ts";
import { id } from "./id.ts";

const requiredOverviewSuffixes = [
  "home",
  "saved",
  "assistant",
  "settings",
  "search",
  "featured",
  "recent",
  "details",
  "back",
  "clearHistory",
  "temporary",
];

const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();

test("overview translations agree", () => {
  const idMap = id as Record<string, string>;
  const enMap = en as Record<string, string>;

  // Kunci featured di editor MapSet wajib ada dan berbeda di ID/EN.
  assert.ok(idMap["editor3d.mapset.featured"]?.trim(), "editor3d.mapset.featured id");
  assert.ok(enMap["editor3d.mapset.featured"]?.trim(), "editor3d.mapset.featured en");
  assert.notEqual(idMap["editor3d.mapset.featured"], enMap["editor3d.mapset.featured"]);

  const idOverview = Object.keys(idMap).filter(key => key.startsWith("arNav.overview.")).sort();
  const enOverview = Object.keys(enMap).filter(key => key.startsWith("arNav.overview.")).sort();

  assert.ok(idOverview.length >= requiredOverviewSuffixes.length, "arNav.overview.* must not be empty");
  assert.deepEqual(idOverview, enOverview);

  for (const suffix of requiredOverviewSuffixes) {
    const key = `arNav.overview.${suffix}`;
    assert.ok(idMap[key]?.trim(), `missing id key ${key}`);
    assert.ok(enMap[key]?.trim(), `missing en key ${key}`);
  }

  for (const key of enOverview) {
    assert.ok(idMap[key]?.trim() && enMap[key]?.trim(), key);
    assert.deepEqual(placeholders(idMap[key]), placeholders(enMap[key]), key);
    assert.notEqual(idMap[key], enMap[key], `translation identical for ${key}`);
  }
});
