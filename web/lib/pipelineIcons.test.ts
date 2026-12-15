import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { GRAPH_NODE_ORDER, type NodeVisualState } from "./pipelineGraph.ts";
import { PIPELINE_ICON_NAME, shouldLoopIcon } from "./pipelineIcons.ts";

test("pipeline icons cover exactly the graph nodes", () => {
  assert.deepEqual(Object.keys(PIPELINE_ICON_NAME).sort(), [...GRAPH_NODE_ORDER].sort());
  for (const id of GRAPH_NODE_ORDER) assert.ok(PIPELINE_ICON_NAME[id], id);
});

test("each node has a distinct icon", () => {
  assert.equal(new Set(Object.values(PIPELINE_ICON_NAME)).size, GRAPH_NODE_ORDER.length);
});

test("all mapped Lucide icons exist in the installed package", () => {
  for (const name of Object.values(PIPELINE_ICON_NAME)) {
    const file = new URL(`../node_modules/@animateicons/react/dist/icons/lucide/${name}-icon.js`, import.meta.url);
    assert.ok(existsSync(file), file.pathname);
  }
});

test("only active nodes loop while motion is enabled", () => {
  const states: NodeVisualState[] = [
    "done", "active", "wait", "warn", "failed", "skipped",
    "legacy", "optional", "ready", "unknown", "pending", "off",
  ];
  for (const state of states) {
    assert.equal(shouldLoopIcon(state, false), state === "active", state);
    assert.equal(shouldLoopIcon(state, true), false, state);
  }
});
