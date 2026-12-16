import assert from "node:assert/strict";
import test from "node:test";
import { createQueue, keepHistoryOnReload } from "./contentQueue.ts";

test("rapid pushes send the returned revisions serially", async () => {
  const seen: number[] = [];
  let active = false;
  const queue = createQueue(async revision => {
    assert.equal(active, false);
    active = true;
    seen.push(revision);
    await Promise.resolve();
    active = false;
    return { revision: revision + 1 };
  }, 5);
  await Promise.all([queue.push([]), queue.push([]), queue.push([])]);
  assert.deepEqual(seen, [5, 6, 7]);
  assert.equal(queue.pending(), 0);
});

test("failed second write cancels the third until reload", async () => {
  const seen: number[] = [];
  const queue = createQueue(async revision => {
    seen.push(revision);
    if (revision === 6) throw Error("network");
    return { revision: revision + 1 };
  }, 5);
  const results = await Promise.allSettled([queue.push([]), queue.push([]), queue.push([])]);
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected", "rejected"]);
  assert.equal(queue.pending(), 0);
  assert.deepEqual(seen, [5, 6]);
  queue.reset(10);
  await queue.push([]);
  assert.deepEqual(seen, [5, 6, 10]);
});

test("keepHistoryOnReload preserves undo only when revision matches without error", () => {
  assert.equal(keepHistoryOnReload(5, 5), true);
  assert.equal(keepHistoryOnReload(5, 6), false);
  assert.equal(keepHistoryOnReload(5, 5, Error("stale revision")), false);
  assert.equal(keepHistoryOnReload(null, 5), false);
});
