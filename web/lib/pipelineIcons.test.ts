import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { GRAPH_NODE_ORDER, type NodeVisualState } from "./pipelineGraph.ts";
import * as icons from "./pipelineIcons.ts";
const { PIPELINE_ICON_NAME, shouldLoopIcon } = icons;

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

test("every graph icon completes one active loop in 1.2 seconds", () => {
  // Durasi sampai elemen terakhir selesai pada @animateicons/react 0.13.1.
  const baseSeconds = {
    video: 0.7, zip: 0.61, extract: 0.68, build: 0.7, inspect: 0.6, register: 0.72,
    align: 1, gate: 0.7, reject: 0.6, hold: 0.6, pass: 0.64, publish: 0.8, mesh: 0.7,
  };
  assert.equal(icons.ACTIVE_LOOP_MS, 1200);
  for (const id of GRAPH_NODE_ORDER) {
    const seconds = icons.activeDurationScale(id) * baseSeconds[id];
    assert.ok(Math.abs(seconds - 1.2) < 0.001, id);
  }
});
