import type { GraphNodeId, NodeVisualState } from "./pipelineGraph";

export const PIPELINE_ICON_NAME = {
  video: "video",
  zip: "file-archive",
  extract: "image",
  build: "blocks",
  inspect: "scan",
  register: "git-merge",
  align: "compass",
  gate: "shield",
  reject: "circle-x",
  hold: "circle-pause",
  pass: "circle-check",
  publish: "map",
  mesh: "box",
} as const satisfies Record<GraphNodeId, string>;

export const ACTIVE_LOOP_MS = 1200;

// Detik sampai elemen terakhir selesai, termasuk jeda yang ikut dikalikan duration.
const BASE_SECONDS = {
  video: 0.7,
  "file-archive": 0.45 + 2 * 0.08,
  image: 0.6 + 0.08,
  blocks: 0.7,
  scan: 0.6,
  "git-merge": 0.6 + 0.12,
  compass: 1,
  shield: 0.7,
  "circle-x": 0.6,
  "circle-pause": 0.6,
  "circle-check": 0.45 + 0.19,
  map: 0.8,
  box: 0.7,
} satisfies Record<(typeof PIPELINE_ICON_NAME)[GraphNodeId], number>;

export function activeDurationScale(nodeId: GraphNodeId): number {
  return ACTIVE_LOOP_MS / 1000 / BASE_SECONDS[PIPELINE_ICON_NAME[nodeId]];
}

export function shouldLoopIcon(state: NodeVisualState, motionPaused: boolean): boolean {
  return state === "active" && !motionPaused;
}
