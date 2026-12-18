import assert from "node:assert/strict";
import { test } from "node:test";
import { en, type TranslationKey } from "./en.ts";
import { id } from "./id.ts";

const editorKeys = (locale: Record<string, string>) =>
  Object.keys(locale).filter((key) => key.startsWith("editor3d.")).sort() as TranslationKey[];

// Singkatan, simbol sumbu, satuan, serta istilah teknis yang sama di kedua locale.
const sharedLabels: TranslationKey[] = [
  "editor3d.addRoom", "editor3d.axis", "editor3d.room",
  "editor3d.ui.ceilingMeters", "editor3d.ui.grid", "editor3d.ui.perspective",
];

test("editor catalogs have the same keys and interpolation parameters", () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  assert.deepEqual(editorKeys(id), editorKeys(en));
  for (const key of editorKeys(en)) {
    assert.ok(id[key].trim() && en[key].trim(), key);
    assert.deepEqual(placeholders(id[key]), placeholders(en[key]), key);
  }
});

test("editor labels differ by locale except shared technical labels", () => {
  assert.deepEqual(editorKeys(en).filter((key) => id[key] === en[key]), sharedLabels.toSorted());
});

const fallbackKeys = [
  "arNav.fallback.title",
  "arNav.fallback.body",
  "arNav.fallback.stepChrome",
  "arNav.fallback.stepCamera",
  "arNav.fallback.retry",
  "arNav.fallback.stillUnsupported",
  "arNav.fallback.ios",
];

test("arNav fallback keys exist in both locales with matching interpolation parameters", () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  const idMap = id as Record<string, string>;
  const enMap = en as Record<string, string>;
  const idFallback = Object.keys(idMap).filter((key) => key.startsWith("arNav.fallback.")).sort();
  const enFallback = Object.keys(enMap).filter((key) => key.startsWith("arNav.fallback.")).sort();

  assert.deepEqual(idFallback, fallbackKeys.toSorted());
  assert.deepEqual(enFallback, fallbackKeys.toSorted());
  for (const key of fallbackKeys) {
    assert.ok(idMap[key]?.trim() && enMap[key]?.trim(), key);
    assert.deepEqual(placeholders(idMap[key]), placeholders(enMap[key]), key);
    assert.notEqual(idMap[key], enMap[key], key);
  }
});

test("arNav MapSet keys have matching parameters in both locales", () => {
  for (const suffix of ["retry", "mapLoading", "whereAreYou", "youAreOn", "imOnFloor", "goToFloor", "otherFloor", "yesOnFloor", "noOnFloor",
    "viaStairs", "goUp", "goDown", "takeLift", "stillOnFloor", "previewWalk",
    "stairsAsk", "withArrows", "withoutArrows", "stairsLost"]) {
    const key = "arNav." + suffix;
    for (const locale of [id, en]) {
      const value = (locale as Record<string, string>)[key];
      assert.ok(value?.trim(), key);
      const expected = ["retry", "mapLoading", "whereAreYou", "previewWalk", "stairsAsk", "withArrows", "withoutArrows"].includes(suffix) ? []
        : suffix === "viaStairs" ? ["name"] : suffix === "takeLift" ? ["name", "floor"] : ["floor"];
      assert.deepEqual([...value.matchAll(/\{(\w+)\}/g)].map(m => m[1]), expected, key);
    }
  }
});
