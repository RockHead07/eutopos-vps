"use client";

import { useEffect, useState } from "react";
import { navApi } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { BakeInput, BakeOutput } from "@/lib/navbake/bake";
import { glbTriangles } from "@/lib/navbake/glb";
import type { WorkerResponse } from "@/lib/navbake/worker";
import { StatusBar } from "./StatusBar";
import { Viewport } from "./Viewport";

type State =
  | { type: "loading" | "missing" }
  | { type: "error"; message: string }
  | { type: "ready"; mesh: ArrayBuffer; maxZ: number; result: BakeOutput };

export function Editor3D({ areaId }: { areaId: string }) {
  const t = useT();
  const [state, setState] = useState<State>({ type: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    let worker: Worker | undefined;
    const fail = (error: unknown) => {
      if (controller.signal.aborted) return;
      setState({ type: "error", message: error instanceof Error ? error.message : String(error) });
    };

    async function load() {
      const [settings, { objects }] = await Promise.all([
        navApi.settings(areaId),
        navApi.objects(areaId),
      ]);
      if (controller.signal.aborted) return;
      if (!settings.mesh.available) {
        setState({ type: "missing" });
        return;
      }

      const response = await fetch(navApi.meshUrl(areaId), { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const mesh = await response.arrayBuffer();
      if (controller.signal.aborted) return;

      const { positionsG, indices } = glbTriangles(mesh);
      let maxZ = -Infinity;
      for (let i = 2; i < positionsG.length; i += 3) maxZ = Math.max(maxZ, positionsG[i]);

      worker = new Worker(new URL("../../lib/navbake/worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        if (controller.signal.aborted) return;
        if (!data.ok) fail(data.error);
        else setState({ type: "ready", mesh, maxZ, result: data.out });
      };
      worker.onerror = (event) => fail(event.message || t("editor3d.workerError"));
      const input: BakeInput = {
        positionsG,
        indices,
        grid: settings.grid,
        params: settings.params,
        floorZ: settings.floor_z_override,
        cameraZ: settings.camera_z_median === null ? [] : [settings.camera_z_median],
        objects,
      };
      worker.postMessage(input, [positionsG.buffer, indices.buffer]);
    }

    setState({ type: "loading" });
    void load().catch(fail);
    return () => {
      controller.abort();
      worker?.terminate();
    };
  }, [areaId, t]);

  if (state.type === "missing") return <p>{t("editor3d.meshMissing")}</p>;
  if (state.type === "error") return <StatusBar error={state.message} />;
  if (state.type !== "ready") return <StatusBar />;

  return (
    <>
      <Viewport mesh={state.mesh} maxZ={state.maxZ} result={state.result} />
      <StatusBar result={state.result} />
    </>
  );
}
