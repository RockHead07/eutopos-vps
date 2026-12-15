"use client";

import { useEffect, type RefObject } from "react";
import type { IconHandle } from "@animateicons/react";
import { VideoIcon } from "@animateicons/react/lucide/video-icon";
import { FileArchiveIcon } from "@animateicons/react/lucide/file-archive-icon";
import { ImageIcon } from "@animateicons/react/lucide/image-icon";
import { BlocksIcon } from "@animateicons/react/lucide/blocks-icon";
import { ScanIcon } from "@animateicons/react/lucide/scan-icon";
import { GitMergeIcon } from "@animateicons/react/lucide/git-merge-icon";
import { CompassIcon } from "@animateicons/react/lucide/compass-icon";
import { ShieldIcon } from "@animateicons/react/lucide/shield-icon";
import { CircleXIcon } from "@animateicons/react/lucide/circle-x-icon";
import { CirclePauseIcon } from "@animateicons/react/lucide/circle-pause-icon";
import { CircleCheckIcon } from "@animateicons/react/lucide/circle-check-icon";
import { MapIcon } from "@animateicons/react/lucide/map-icon";
import { BoxIcon } from "@animateicons/react/lucide/box-icon";
import type { GraphNodeId, NodeVisualState } from "@/lib/pipelineGraph";
import { ACTIVE_LOOP_MS, PIPELINE_ICON_NAME, activeDurationScale, shouldLoopIcon } from "@/lib/pipelineIcons";

const ICONS = {
  video: VideoIcon,
  "file-archive": FileArchiveIcon,
  image: ImageIcon,
  blocks: BlocksIcon,
  scan: ScanIcon,
  "git-merge": GitMergeIcon,
  compass: CompassIcon,
  shield: ShieldIcon,
  "circle-x": CircleXIcon,
  "circle-pause": CirclePauseIcon,
  "circle-check": CircleCheckIcon,
  map: MapIcon,
  box: BoxIcon,
};

export type PipelineNodeIconProps = {
  nodeId: GraphNodeId;
  state: NodeVisualState;
  motionPaused: boolean;
  iconRef: RefObject<IconHandle | null>;
};

export function PipelineNodeIcon({ nodeId, state, motionPaused, iconRef }: PipelineNodeIconProps) {
  const Icon = ICONS[PIPELINE_ICON_NAME[nodeId]];

  const looping = shouldLoopIcon(state, motionPaused);

  useEffect(() => {
    if (!looping) return;

    const play = () => iconRef.current?.startAnimation();
    play();
    const interval = window.setInterval(play, ACTIVE_LOOP_MS);
    return () => window.clearInterval(interval);
  }, [iconRef, looping, nodeId]);

  if (!Icon) return <span className="pgraph-placeholder" />;
  // Ganti instans agar Pause atau akhir proses langsung kembali ke posisi normal.
  return (
    <Icon
      key={motionPaused ? "paused" : looping ? "loop" : "idle"}
      ref={iconRef}
      size={18}
      color="currentColor"
      duration={looping ? activeDurationScale(nodeId) : undefined}
    />
  );
}
