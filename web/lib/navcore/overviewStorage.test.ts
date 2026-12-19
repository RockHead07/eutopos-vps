import assert from "node:assert/strict";
import test from "node:test";
import type { NavTarget } from "./navModel.ts";
import {
  LISTS_STORAGE_KEY,
  isEphemeralTarget,
  persistentLists,
  readLists,
  resolveTargets,
  updateLists,
  writeLists,
  type Store,
} from "./overview.ts";

function makeTarget(key: string, id?: string, name = key): NavTarget {
  return { key, id, name, label: name, floorId: "f1", x: 0, y: 0 };
}

test("recent moves to front and caps at four", () => {
  let lists = { saved: [] as string[], recent: [] as string[] };
  for (const key of ["k1", "k2", "k3", "k4", "k5"]) {
    lists = updateLists(lists, { type: "open", key });
  }
  assert.deepEqual(lists.recent, ["k5", "k4", "k3", "k2"]);
  lists = updateLists(lists, { type: "open", key: "k3" });
  assert.deepEqual(lists.recent, ["k3", "k5", "k4", "k2"]);
});

test("toggle and clear are independent", () => {
  let lists = { saved: [] as string[], recent: [] as string[] };
  lists = updateLists(lists, { type: "toggle", key: "k1" });
  lists = updateLists(lists, { type: "toggle", key: "k2" });
  lists = updateLists(lists, { type: "open", key: "k1" });
  lists = updateLists(lists, { type: "open", key: "k3" });
  assert.deepEqual(lists, { saved: ["k2", "k1"], recent: ["k3", "k1"] });

  lists = updateLists(lists, { type: "clearRecent" });
  assert.deepEqual(lists, { saved: ["k2", "k1"], recent: [] });

  lists = updateLists(lists, { type: "toggle", key: "k1" });
  assert.deepEqual(lists, { saved: ["k2"], recent: [] });
});

test("storage denied or corrupt", () => {
  // Getter melempar (mis. privasi browser memblokir localStorage).
  const denied = readLists(() => {
    throw new Error("SecurityError");
  });
  assert.deepEqual(denied, { lists: { saved: [], recent: [] }, temporary: true });
  assert.equal(writeLists(() => { throw new Error("SecurityError"); }, denied.lists), false);

  // Tidak ada penulisan saat readLists dipanggil.
  let writes = 0;
  const makeStore = (raw: string | null, failWrite = false): Store => ({
    getItem: () => raw,
    setItem: () => {
      writes++;
      if (failWrite) throw new Error("QuotaExceededError");
    },
  });

  // JSON rusak.
  assert.deepEqual(readLists(() => makeStore("{bad json")), {
    lists: { saved: [], recent: [] },
    temporary: false,
  });
  assert.equal(writes, 0);

  // Array campur, duplikat, dan satu bidang rusak dipulihkan per array.
  const mixed = JSON.stringify({
    saved: ["a", 123, "", "b", "a", null],
    recent: ["r1", "r2", "r1", "r3", "r4", "r5", 99],
  });
  assert.deepEqual(readLists(() => makeStore(mixed)), {
    lists: { saved: ["a", "b"], recent: ["r1", "r2", "r3", "r4"] },
    temporary: false,
  });
  assert.equal(writes, 0);

  const halfCorrupt = JSON.stringify({ saved: "not-array", recent: ["r1"] });
  assert.deepEqual(readLists(() => makeStore(halfCorrupt)), {
    lists: { saved: [], recent: ["r1"] },
    temporary: false,
  });

  // setItem gagal (quota penuh) mengembalikan false tanpa melempar.
  assert.equal(writeLists(() => makeStore(null, true), { saved: ["a"], recent: [] }), false);
});

test("stale keys remain hidden", () => {
  const saved = ["f1//k1", "f1//k-hilang", "f1//k2"];
  const emptyAll: NavTarget[] = [];
  assert.deepEqual(resolveTargets(saved, emptyAll), []);

  // Saat model pulih, key yang ada muncul lagi dalam urutan daftar tanpa mengubah array tersimpan.
  const recovered = [makeTarget("f1//k2", "k2"), makeTarget("f1//k1", "k1")];
  assert.deepEqual(
    resolveTargets(saved, recovered).map(t => t.key),
    ["f1//k1", "f1//k2"],
  );
  assert.deepEqual(saved, ["f1//k1", "f1//k-hilang", "f1//k2"]);
});

test("missing ID fallback stays in memory", () => {
  const realTarget = makeTarget("f1/a1/id-1", "id-1", "Lab");
  const legacyNoId = makeTarget("v1/a1/Ruang Rahasia", undefined, "Ruang Rahasia");
  const blankId = makeTarget("v1/a1/Ruang Kosong", "   ", "Ruang Kosong");

  assert.equal(isEphemeralTarget(realTarget), false);
  assert.equal(isEphemeralTarget(legacyNoId), true);
  assert.equal(isEphemeralTarget(blankId), true);

  let lists = { saved: ["f1/a1/other-absent-key"], recent: [] as string[] };
  lists = updateLists(lists, { type: "toggle", key: realTarget.key });
  lists = updateLists(lists, { type: "toggle", key: legacyNoId.key });
  lists = updateLists(lists, { type: "open", key: legacyNoId.key });
  lists = updateLists(lists, { type: "open", key: realTarget.key });

  // Hanya key tanpa ID yang ditandai ephemeral; key yang sedang absen dari model tetap dipertahankan.
  const ephemeral = new Set([legacyNoId.key]);
  const toPersist = persistentLists(lists, ephemeral);
  assert.deepEqual(toPersist, {
    saved: [realTarget.key, "f1/a1/other-absent-key"],
    recent: [realTarget.key],
  });

  const written: Record<string, string> = {};
  const store: Store = {
    getItem: k => written[k] ?? null,
    setItem: (k, v) => { written[k] = v; },
  };
  assert.equal(writeLists(() => store, toPersist), true);
  const rawStored = written[LISTS_STORAGE_KEY];
  assert.ok(rawStored);
  assert.equal(rawStored.includes("Ruang Rahasia"), false);
  assert.equal(rawStored.includes("other-absent-key"), true);
});
