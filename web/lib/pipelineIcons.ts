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

export function shouldLoopIcon(state: NodeVisualState, motionPaused: boolean): boolean {
  return state === "active" && !motionPaused;
}
