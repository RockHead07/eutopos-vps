import { useEffect, useRef, useState } from "react";
import * as pc from "playcanvas";
import { Button } from "@/components/ui/button";
import { useFormatNumber, useT } from "@/lib/i18n";
import type { BakeOutput } from "@/lib/navbake/bake";
import { buildingToPlayCanvas } from "@/lib/splatAxes";
import { cellOn, decodeBits } from "@/lib/walkable";

type View = "top" | "iso";
type CutMesh = {
  mesh: pc.Mesh;
  instances: pc.MeshInstance[];
  original: number[];
  heights: Float32Array;
};

function ceilingMeshes(entity: pc.Entity): CutMesh[] {
  const cuts = new Map<pc.Mesh, CutMesh>();
  for (const render of entity.findComponents("render") as pc.RenderComponent[]) {
    for (const instance of render.meshInstances) {
      const { mesh } = instance;
      if (!mesh) continue;
      const existing = cuts.get(mesh);
      if (existing) {
        // glbTriangles membatasi GLB ke node tanpa transform.
        existing.instances.push(instance);
        continue;
      }
      const positions: number[] = [];
      const count = mesh.getPositions(positions);
      const original: number[] = [];
      if (!mesh.getIndices(original)) {
        for (let i = 0; i < count; i++) original.push(i);
      }
      const heights = new Float32Array(original.length / 3);
      const world = instance.node.getWorldTransform().data;
      const height = (i: number) =>
        world[1] * positions[i * 3] + world[5] * positions[i * 3 + 1] +
        world[9] * positions[i * 3 + 2] + world[13];
      for (let i = 0; i < original.length; i += 3) {
        heights[i / 3] = (height(original[i]) + height(original[i + 1]) + height(original[i + 2])) / 3;
      }
      cuts.set(mesh, { mesh, instances: [instance], original, heights });
    }
  }
  return [...cuts.values()];
}

function cutCeiling(cuts: CutMesh[], ceiling: number) {
  for (const { mesh, instances, original, heights } of cuts) {
    const kept: number[] = [];
    for (let i = 0; i < heights.length; i++) {
      if (heights[i] > ceiling) continue;
      const j = i * 3;
      kept.push(original[j], original[j + 1], original[j + 2]);
    }
    for (const instance of instances) instance.visible = kept.length > 0;
    if (kept.length > 0) {
      mesh.setIndices(kept);
      mesh.update(pc.PRIMITIVE_TRIANGLES, false);
    }
  }
}

function walkableLayer(app: pc.Application, result: BakeOutput) {
  const { grid, floorZ } = result;
  const { width, height } = grid;
  const texture = new pc.Texture(app.graphicsDevice, {
    width,
    height,
    format: pc.PIXELFORMAT_RGBA8,
    mipmaps: false,
    minFilter: pc.FILTER_NEAREST,
    magFilter: pc.FILTER_NEAREST,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE,
    addressV: pc.ADDRESS_CLAMP_TO_EDGE,
  });
  const pixels = texture.lock() as Uint8Array;
  const bits = decodeBits(grid.bits);
  for (let i = 0; i < width * height; i++) {
    if (cellOn(bits, i)) pixels.set([38, 143, 255, 135], i * 4);
  }
  texture.unlock();

  const [x, y] = grid.origin;
  const x1 = x + width * grid.cell_m;
  const y1 = y + height * grid.cell_m;
  const positions = [[x, y], [x1, y], [x1, y1], [x, y1]].flatMap(([px, py]) => {
    const v = buildingToPlayCanvas(new pc.Vec3(px, py, floorZ + 0.02));
    return [v.x, v.y, v.z];
  });
  const mesh = new pc.Mesh(app.graphicsDevice);
  mesh.setPositions(positions);
  mesh.setUvs(0, [0, 0, 1, 0, 1, 1, 0, 1]);
  mesh.setIndices([0, 1, 2, 0, 2, 3]);
  mesh.update();

  const material = new pc.StandardMaterial();
  material.useLighting = false;
  material.diffuse = new pc.Color(0, 0, 0);
  material.emissive = new pc.Color(1, 1, 1);
  material.emissiveMap = texture;
  material.opacityMap = texture;
  material.opacityMapChannel = "a";
  material.blendType = pc.BLEND_NORMAL;
  material.depthWrite = false;
  material.update();

  const entity = new pc.Entity("Walkable preview");
  entity.addComponent("render", { meshInstances: [new pc.MeshInstance(mesh, material, entity)] });
  app.root.addChild(entity);
  return { texture, material };
}

export function Viewport({ mesh, maxZ, result }: {
  mesh: ArrayBuffer;
  maxZ: number;
  result: BakeOutput;
}) {
  const t = useT();
  const format = useFormatNumber();
  const canvas = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>("iso");
  const min = result.floorZ + 0.5;
  const max = Math.max(min, maxZ);
  const [ceiling, setCeiling] = useState(() => Math.min(max, result.floorZ + 2.3));
  const [error, setError] = useState<string | null>(null);
  const cameraView = useRef<(view: View) => void>(null);
  const updateCut = useRef<(height: number) => void>(null);
  const viewRef = useRef(view);
  const ceilingRef = useRef(ceiling);

  useEffect(() => {
    viewRef.current = view;
    cameraView.current?.(view);
  }, [view]);

  useEffect(() => {
    ceilingRef.current = ceiling;
    const timer = window.setTimeout(() => updateCut.current?.(ceiling), 150);
    return () => window.clearTimeout(timer);
  }, [ceiling]);

  useEffect(() => {
    const canvasNode = canvas.current;
    const holder = container.current;
    if (!canvasNode || !holder) return;

    let app: pc.Application | undefined;
    let observer: ResizeObserver | undefined;
    let blobUrl: string | undefined;
    let layer: ReturnType<typeof walkableLayer> | undefined;
    let destroyed = false;
    try {
      app = new pc.Application(canvasNode, {
        graphicsDeviceOptions: { antialias: true },
      });
      const engine = app;
      engine.setCanvasFillMode(pc.FILLMODE_NONE);
      engine.setCanvasResolution(pc.RESOLUTION_AUTO);
      engine.graphicsDevice.maxPixelRatio = Math.min(window.devicePixelRatio, 2);
      const camera = new pc.Entity("Editor camera");
      camera.addComponent("camera", { clearColor: new pc.Color(0.08, 0.09, 0.12), fov: 45 });
      engine.root.addChild(camera);
      const { grid, floorZ } = result;
      const widthM = grid.width * grid.cell_m;
      const heightM = grid.height * grid.cell_m;
      const focus = buildingToPlayCanvas(new pc.Vec3(
        grid.origin[0] + widthM / 2, grid.origin[1] + heightM / 2, floorZ,
      ));
      cameraView.current = (next) => {
        const cam = camera.camera!;
        const aspect = Math.max(0.1, canvasNode.clientWidth / Math.max(1, canvasNode.clientHeight));
        const fit = Math.max(widthM / aspect, heightM) * 0.57;
        if (next === "top") {
          cam.projection = pc.PROJECTION_ORTHOGRAPHIC;
          cam.orthoHeight = fit;
          camera.setPosition(focus.clone().add(new pc.Vec3(0, maxZ - floorZ + 5, 0)));
          camera.lookAt(focus, new pc.Vec3(0, 0, -1));
        } else {
          cam.projection = pc.PROJECTION_PERSPECTIVE;
          const retreat = Math.max(fit, Math.hypot(widthM, heightM) / 2) * 1.5;
          camera.setPosition(focus.clone().add(new pc.Vec3(retreat * 0.6, retreat, retreat * 0.8)));
          camera.lookAt(focus);
        }
      };
      cameraView.current(viewRef.current);
      observer = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        if (!destroyed && width > 0 && height > 0) {
          engine.resizeCanvas(width, height);
          cameraView.current?.(viewRef.current);
        }
      });
      observer.observe(holder);
      engine.start();

      blobUrl = URL.createObjectURL(new Blob([mesh], { type: "model/gltf-binary" }));
      engine.assets.loadFromUrlAndFilename(blobUrl, "mesh.glb", "container", (err, asset) => {
        if (destroyed) return;
        if (err || !asset?.resource) {
          setError(String(err ?? t("editor3d.meshError")));
          return;
        }
        try {
          const model = (asset.resource as pc.ContainerResource).instantiateRenderEntity();
          engine.root.addChild(model);
          const cuts = ceilingMeshes(model);
          updateCut.current = (height) => cutCeiling(cuts, height);
          updateCut.current(ceilingRef.current);
          layer = walkableLayer(engine, result);
        } catch (err) {
          setError(String(err));
        }
      });
    } catch (err) {
      setError(String(err));
    }
    return () => {
      destroyed = true;
      observer?.disconnect();
      cameraView.current = updateCut.current = null;
      layer?.material.destroy();
      layer?.texture.destroy();
      app?.destroy();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [mesh, maxZ, result, t]);

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={view === "top" ? "default" : "outline"} aria-pressed={view === "top"} onClick={() => setView("top")}>
          {t("editor3d.top")}
        </Button>
        <Button size="sm" variant={view === "iso" ? "default" : "outline"} aria-pressed={view === "iso"} onClick={() => setView("iso")}>
          {t("editor3d.iso")}
        </Button>
        <label className="flex items-center gap-2 text-sm">
          {t("editor3d.ceiling")}
          <input type="range" min={min} max={max} step="any" value={ceiling}
            onChange={(event) => setCeiling(event.currentTarget.valueAsNumber)} />
          <output>{format(ceiling, 2)} m</output>
        </label>
      </div>
      {error && <p role="alert" className="error">{t("editor3d.error", { message: error })}</p>}
      <div ref={container} className="h-[60vh] min-h-80 overflow-hidden rounded-md border border-border bg-[#151820]">
        <canvas ref={canvas} className="block h-full w-full" aria-label={t("editor3d.viewport")} />
      </div>
    </section>
  );
}
