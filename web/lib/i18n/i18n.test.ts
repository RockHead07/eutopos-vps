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
