import { useEffect, useRef, useState } from "react";
import * as pc from "playcanvas";
import { Button } from "@/components/ui/button";
import { ceilingMeshes, cutCeiling, type CutMesh } from "@/components/editor3d/ceilingCut";
import { Slider } from "@/components/editor3d/ui/Slider";
import { EditorCameraControls } from "@/components/editor3d/EditorCameraControls";
import type { XY, MapSetGrid, RegistrationFrame } from "@/lib/api";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { applyPose, dragReleased, poseFromPlayCanvas, poseToPlayCanvas, rotateAboutPivot, type Pose4, type Vec3 } from "@/lib/mapset/pose";
import { resolvePoints, type Connector, type Heights } from "@/lib/mapset/connector";
import type { Poi, SetObject } from "@/lib/mapset/content";
import { residualClass } from "@/lib/mapset/status";
import { objectLayer, transformed } from "./ObjectLayer";
import { buildingToPlayCanvas, playCanvasToBuilding } from "@/lib/splatAxes";
import { cellOn } from "@/lib/walkable";
type PoiSelection = { kind: "poi"; id: string };
export type MapSetSelection = PoiSelection | { kind: "object"; id: string } | { kind: "set" } | { kind: "entry"; entryId: number }
  | { kind: "connector"; id: string; index: number | null };
export type MemberView = {
  entryId: number;
  areaId: string;
  mesh: ArrayBuffer | null;
  pose: Pose4;
  pivotG: Vec3;
  color: string;
  visible: boolean;
  locked: boolean;
  revision: number;
  ghost?: boolean;
  floorZ?: number | null;
  cutFloorZ?: number | null;
};
export type MapSetTool = "select" | "move" | "rotate" | "scale" | "connector" | "route" | "room" | "object" | "photo";
const placing = (tool: MapSetTool) => tool === "connector" || tool === "route" || tool === "room" || tool === "object" || tool === "photo";
type Props = {
  pois: Poi[];
  hiddenObjects: ReadonlySet<string>;
  onObjectChange(item: SetObject): void;
  objects: SetObject[];
  floorZ: number;
  walkable: { grid: MapSetGrid; bits: Uint8Array; top: number } | null;
  route?: { points: XY[]; start: Vec3; floorZ: number; walks?: XY[][]; rides?: Vec3[][] };
  focus?: Vec3;
  members: MemberView[];
  connectors: Connector[];
  heights: Heights;
  surveyPreview?: { points: Vec3[] | null; trace: Vec3[] } | null;
  frames: RegistrationFrame[] | null;
  selected: MapSetSelection | null;
  tint: boolean;
  tool: MapSetTool;
  canEdit: boolean;
  onSelect(sel: MapSetSelection | null): void;
  onFlyingChange(flying: boolean): void;
  onPoseChange(entryId: number, pose: Pose4, done: boolean, revision: number): void;
  onConnectorMove(id: string, index: number, point: Vec3): void;
  onPoiMove(id: string, point: XY): void;
  onPick(entryId: number, pointM: Vec3): void;
};

type Rendered = {
  root: pc.Entity;
  content: pc.Entity;
  view?: MemberView;
  instances: Map<pc.MeshInstance, pc.Material | null>;
  colored?: pc.StandardMaterial;
  cuts?: CutMesh[];
  top?: number;
  limit?: number;
  releaseMesh?(): void;
};

function setPose(entity: pc.Entity, pose: Pose4) {
  const { position, eulerY } = poseToPlayCanvas(pose);
  entity.setLocalPosition(...position);
  entity.setLocalEulerAngles(0, eulerY, 0);
}

function position(entity: pc.Entity, point: Vec3) {
  entity.setLocalPosition(buildingToPlayCanvas(new pc.Vec3(...point)));
}

function flatMaterial(color: pc.Color, opacity = 1) {
  const material = new pc.StandardMaterial();
  material.useLighting = false;
  material.diffuse.set(0, 0, 0);
  material.emissive.copy(color);
  if (opacity < 1) {
    material.blendType = pc.BLEND_NORMAL;
    material.opacity = opacity;
    material.depthWrite = false;
  }
  material.update();
  return material;
}

function addOverlays(app: pc.Application, root: pc.Entity, view: Props) {
  const layer = new pc.Entity("Area overlays");
  root.addChild(layer);
  const floorZ = view.floorZ;
  let texture: pc.Texture | undefined;
  let paint: pc.StandardMaterial | undefined;
  let gridMesh: pc.Mesh | undefined;
  if (floorZ !== undefined && floorZ !== null) {
    if (view.walkable) {
      const { grid: { origin: [x, y], width, height, cell_m }, bits } = view.walkable;
      texture = new pc.Texture(app.graphicsDevice, {
        width, height, format: pc.PIXELFORMAT_RGBA8, mipmaps: false,
        minFilter: pc.FILTER_NEAREST, magFilter: pc.FILTER_NEAREST,
        addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE,
      });
      const pixels = texture.lock() as Uint8Array;
      for (let i = 0; i < width * height; i++) {
        if (cellOn(bits, i)) pixels.set([65, 200, 150, 120], i * 4);
      }
      texture.unlock();
      gridMesh = new pc.Mesh(app.graphicsDevice);
      // Lapisan gabungan harus terlihat juga di atas mesh anggota yang sedikit lebih tinggi.
      const z = view.walkable.top + 0.025, xmax = x + width * cell_m, ymax = y + height * cell_m;
      gridMesh.setPositions([x, z, -y, xmax, z, -y, xmax, z, -ymax, x, z, -ymax]);
      gridMesh.setUvs(0, [0, 0, 1, 0, 1, 1, 0, 1]);
      gridMesh.setIndices([0, 1, 2, 0, 2, 3]);
      gridMesh.update();
      paint = flatMaterial(new pc.Color(1, 1, 1), 1);
      paint.emissiveMap = texture;
      paint.opacityMap = texture;
      paint.opacityMapChannel = "a";
      paint.blendType = pc.BLEND_NORMAL;
      paint.depthWrite = false;
      paint.update();
      const instance = new pc.MeshInstance(gridMesh, paint, layer);
      instance.pick = false;
      layer.addComponent("render", { meshInstances: [instance] });
    }
  }
  return () => {
    layer.destroy();
    gridMesh?.destroy();
    texture?.destroy();
    paint?.destroy();
  };
}

export function MapSetViewport(props: Props) {
  const t = useT();
  const format = useFormatNumber();
  const [offset, setOffset] = useState(2.3);
  const [maxHeight, setMaxHeight] = useState(0.5);
  const height = Math.min(maxHeight, offset);
  const cutHeight = useRef(2.3);
  const canvas = useRef<HTMLCanvasElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const scene = useRef<{ sync(): void; fit(): void; focus(point: Vec3): void }>(null);
  const current = useRef(props);
  current.current = props;
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => { scene.current?.sync(); }, [props]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      cutHeight.current = offset;
      scene.current?.sync();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [offset]);
  useEffect(() => { if (props.focus) scene.current?.focus(props.focus); }, [props.focus]);

  useEffect(() => {
    const node = canvas.current, container = holder.current;
    if (!node || !container) return;
    let app: pc.Application | undefined;
    let observer: ResizeObserver | undefined;
    let picker: pc.Picker | undefined;
    let gizmos: Record<"move" | "rotate" | "scale", pc.TransformGizmo> | undefined;
    let objects: ReturnType<typeof objectLayer> | undefined;
    let detach: (() => void) | undefined;
    let pins: pc.StandardMaterial | undefined;
    let connectorSurface: pc.StandardMaterial | undefined;
    let proposalStairSurface: pc.StandardMaterial | undefined;
    let proposalTraceSurface: pc.StandardMaterial | undefined;
    let frameMaterials: Record<ReturnType<typeof residualClass>, pc.StandardMaterial> | undefined;
    let frameLayer: pc.Entity | undefined;
    let surveyLayer: pc.Entity | undefined;
    let renderedFrames: RegistrationFrame[] | null = null;
    let renderedSurvey: Props["surveyPreview"] | undefined;
    let disposed = false;
    const records = new Map<number, Rendered>();
    const hits = new Map<pc.MeshInstance, number>();
    let releaseGrid: (() => void) | undefined;
    let previous: Props | undefined;
    const roomHits = new Map<pc.MeshInstance, PoiSelection>();
    const roomNodes = new Map<string, pc.Entity>();
    const connectorHits = new Map<pc.MeshInstance, MapSetSelection>();
    const connectorNodes = new Map<string, { balls: pc.Entity[]; bars: pc.Entity[] }>();
    function clear(record: Rendered) {
      record.releaseMesh?.();
      record.colored?.destroy();
      record.root.destroy();
    }

    try {
      const engine = app = new pc.Application(node, { graphicsDeviceOptions: { antialias: true } });
      engine.setCanvasFillMode(pc.FILLMODE_NONE);
      engine.setCanvasResolution(pc.RESOLUTION_AUTO);
      engine.graphicsDevice.maxPixelRatio = Math.min(window.devicePixelRatio, 2);
      const camera = new pc.Entity("MapSet camera");
      camera.addComponent("camera", { clearColor: new pc.Color(0.09, 0.098, 0.11), fov: 45, nearClip: 0.05, farClip: 1500 });
      const cam = camera.camera!;
      engine.root.addChild(camera);
      camera.setPosition(12, 12, 12);
      camera.lookAt(pc.Vec3.ZERO);
      camera.addComponent("script");
      const controls = camera.script!.create(EditorCameraControls) as EditorCameraControls;
      controls.pitchRange = new pc.Vec2(-90, 90);
      controls.zoomRange = new pc.Vec2(0.4, 500);
      const light = new pc.Entity("MapSet light");
      light.addComponent("light", { type: "directional", intensity: 1.15 });
      light.setEulerAngles(45, 35, 0);
      engine.root.addChild(light);
      engine.scene.ambientLight = new pc.Color(0.5, 0.5, 0.5);
      const roomMaterial = pins = flatMaterial(new pc.Color(1, 0.64, 0.22));
      // Tangga biasanya tertutup mesh lantai. Gambar di atasnya supaya bentuknya tetap terlihat saat disunting.
      const connectorMaterial = connectorSurface = flatMaterial(new pc.Color(0.12, 0.76, 0.95), 0.9);
      connectorMaterial.depthTest = false;
      connectorMaterial.update();
      // Usulan tangga dan jejak pemindaian: terlihat menembus mesh lantai, tidak bisa diklik.
      const proposalStairMaterial = proposalStairSurface = flatMaterial(new pc.Color(0.98, 0.82, 0.15), 0.95);
      proposalStairMaterial.depthTest = false;
      proposalStairMaterial.update();
      const proposalTraceMaterial = proposalTraceSurface = flatMaterial(new pc.Color(0.95, 0.92, 0.72), 0.8);
      proposalTraceMaterial.depthTest = false;
      proposalTraceMaterial.update();
      const colors = frameMaterials = {
        good: flatMaterial(new pc.Color(0.22, 0.9, 0.52)),
        fair: flatMaterial(new pc.Color(1, 0.74, 0.2)),
        outlier: flatMaterial(new pc.Color(0.95, 0.25, 0.29)),
      };
      const reader = picker = new pc.Picker(engine, 1, 1, true);
      controls.on("flying", (flying: boolean) => current.current.onFlyingChange(flying));

      const layer = pc.Gizmo.createLayer(engine);
      cam.layers = [...cam.layers, layer.id];
      const move = new pc.TranslateGizmo(cam, layer);
      const rotate = new pc.RotateGizmo(cam, layer);
      move.coordSpace = "world";
      for (const axis of ["x", "z", "xyz", "f"] as const) rotate.enableShape(axis, false);
      const scale = new pc.ScaleGizmo(cam, layer);
      gizmos = { move, rotate, scale };
      objects = objectLayer(engine.root);
      type Attachment = {
        selection: PoiSelection | { kind: "object"; id: string } | { kind: "entry"; entryId: number } | { kind: "connector"; id: string; index: number; stop: boolean };
        entity: pc.Entity;
        mode: "move" | "rotate" | "scale";
      };
      let attached: Attachment | null = null;
      type Drag = Attachment & {
        pointerId: number;
        member?: MemberView;
        tool: MapSetTool;
        selected: MapSetSelection | null;
      };
      let dragging: Drag | null = null;
      let pointerId: number | null = null;
      let releasedId: number | null = null;
      let ignoreClick = false;

      function interrupted(gesture: Drag) {
        const { canEdit, selected, tool } = current.current;
        return !canEdit || selected !== gesture.selected || tool !== gesture.tool;
      }

      for (const mode of ["move", "rotate", "scale"] as const) {
        const gizmo = gizmos[mode];
        gizmo.size = 0.8;
        gizmo.on(pc.TransformGizmo.EVENT_TRANSFORMSTART, () => {
          if (attached?.mode !== mode || !current.current.canEdit || pointerId === null) return;
          const selection = attached.selection;
          const member = selection.kind === "entry" ? records.get(selection.entryId)?.view : undefined;
          if (selection.kind === "entry" && !member) return;
          const { tool, selected } = current.current;
          dragging = { ...attached, pointerId, member, tool, selected };
          ignoreClick = true;
          controls.enabled = false;
        });
        gizmo.on(pc.TransformGizmo.EVENT_TRANSFORMEND, () => {
          if (!dragging || dragging.mode !== mode) return;
          const gesture = dragging;
          dragging = null;
          controls.enabled = true;
          if (disposed) return;
          if (!dragReleased(gesture.pointerId, releasedId, disposed, interrupted(gesture))) {
            sync();
            return;
          }
          const { entity, selection, member } = gesture;
          const point = entity.getPosition();
          if (selection.kind === "object") {
            const before = current.current.objects.find(o => o.id === selection.id);
            if (before) current.current.onObjectChange(transformed(entity, before, mode, current.current.floorZ));
          } else if (selection.kind === "poi") {
            const p = playCanvasToBuilding(point);
            const before = current.current.pois.find(o => o.id === selection.id);
            sync();
            if (before) current.current.onPoiMove(selection.id, [
              before.x + Math.round((p.x - before.x) * 10) / 10,
              before.y + Math.round((p.y - before.y) * 10) / 10,
            ]);
          } else if (selection.kind === "connector") {
            const g = playCanvasToBuilding(point);
            const { connectors, heights } = current.current;
            const c = connectors.find(c => c.id === selection.id);
            const before = c && resolvePoints(c, heights)?.[selection.index];
            if (!before) return;
            const snap = (v: number, base: number) => base + Math.round((v - base) * 20) / 20;
            const to: Vec3 = [snap(g.x, before[0]), snap(g.y, before[1]), selection.stop ? before[2] : snap(g.z, before[2])];
            if (to.some((v, i) => v !== before[i])) current.current.onConnectorMove(selection.id, selection.index, to);
            else sync();
          } else if (member) {
            const q = entity.getRotation();
            const handle = poseFromPlayCanvas([point.x, point.y, point.z], [q.x, q.y, q.z, q.w]);
            const next = mode === "rotate"
              ? rotateAboutPivot(member.pose, member.pivotG, handle.yaw_deg) : member.pose;
            const [x, y, z] = applyPose(next, member.pivotG);
            current.current.onPoseChange(selection.entryId, {
              ...next, tx: next.tx + (handle.tx - x), ty: next.ty + (handle.ty - y), tz: next.tz + (handle.tz - z),
            }, true, member.revision);
          }
        });
      }
      observer = new ResizeObserver(([entry]) => {
        if (!disposed && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          engine.resizeCanvas(entry.contentRect.width, entry.contentRect.height);
        }
      });
      observer.observe(container);

      function fit() {
        let bounds: pc.BoundingBox | undefined;
        for (const record of records.values()) {
          if (!record.root.enabled || record.view?.ghost) continue;
          for (const inst of record.instances.keys()) {
            if (bounds) bounds.add(inst.aabb);
            else bounds = inst.aabb.clone();
          }
        }
        if (!bounds) return;
        const { center, halfExtents } = bounds;
        const size = Math.max(3, halfExtents.length() * 2.8);
        controls.reset(center, center.clone().add(new pc.Vec3(0.6, 1, 0.8).normalize().mulScalar(size)));
      }

      function syncPins(tool: MapSetTool) {
        const active = new Set<string>();
        for (const room of current.current.pois) {
            const key = room.id;
            active.add(key);
            let pin = roomNodes.get(key);
            if (pin && pin === dragging?.entity) continue;
            if (!pin) {
              pin = new pc.Entity(room.name);
              for (const [type, h, w, y] of [["cylinder", 0.55, 0.09, 0.275], ["sphere", 0.32, 0.32, 0.61]] as const) {
                const part = new pc.Entity(type);
                part.addComponent("render", { type, material: roomMaterial });
                part.setLocalScale(w, h, w);
                part.setLocalPosition(0, y, 0);
                pin.addChild(part);
                for (const inst of part.render!.meshInstances) roomHits.set(inst, { kind: "poi", id: room.id });
              }
              engine.root.addChild(pin);
              roomNodes.set(key, pin);
            }
            pin.name = room.name;
            position(pin, [room.x, room.y, current.current.floorZ]);
        }
        for (const [key, pin] of roomNodes) {
          if (active.has(key) || pin === dragging?.entity) continue;
          if (attached?.entity === pin) {
            move.detach();
            attached = null;
          }
          for (const render of pin.findComponents("render") as pc.RenderComponent[]) {
            for (const inst of render.meshInstances) roomHits.delete(inst);
          }
          pin.destroy();
          roomNodes.delete(key);
        }
        for (const inst of roomHits.keys()) inst.pick = !placing(tool);
      }

      function marker(id: string, index: number | null) {
        const node = new pc.Entity();
        node.addComponent("render", { type: index === null ? "cylinder" : "sphere", material: connectorMaterial });
        if (index !== null) node.setLocalScale(0.3, 0.3, 0.3);
        node.render!.meshInstances[0].drawBucket = 126; // digambar setelah lapisan area jalan
        connectorHits.set(node.render!.meshInstances[0], { kind: "connector", id, index });
        engine.root.addChild(node);
        return node;
      }

      function join(bar: pc.Entity, a: pc.Entity, b: pc.Entity, thickness = 0.12) {
        const start = a.getPosition();
        const delta = new pc.Vec3().sub2(b.getPosition(), start);
        const length = delta.length();
        bar.enabled = length > 0;
        if (!bar.enabled) return;
        bar.setPosition(new pc.Vec3().lerp(start, b.getPosition(), 0.5));
        bar.setRotation(new pc.Quat().setFromDirections(pc.Vec3.UP, delta.normalize()));
        // Silinder bawaan PlayCanvas tingginya satu satuan.
        bar.setLocalScale(thickness, length, thickness);
      }

      function addSurveySegment(parent: pc.Entity, a: Vec3, b: Vec3, thickness: number, material: pc.StandardMaterial, bucket: number) {
        const start = point(...a), end = point(...b);
        const delta = new pc.Vec3().sub2(end, start);
        const length = delta.length();
        if (length <= 1e-4) return;
        const bar = new pc.Entity();
        bar.addComponent("render", { type: "cylinder", material });
        bar.setPosition(new pc.Vec3().lerp(start, end, 0.5));
        bar.setRotation(new pc.Quat().setFromDirections(pc.Vec3.UP, delta.normalize()));
        // Silinder bawaan PlayCanvas tingginya satu satuan.
        bar.setLocalScale(thickness, length, thickness);
        const inst = bar.render!.meshInstances[0];
        inst.drawBucket = bucket;
        inst.pick = false;
        parent.addChild(bar);
      }

      function syncConnectors(connectors: Connector[], heights: Heights, tool: MapSetTool) {
        const active = new Map(connectors.map(c => [c.id, resolvePoints(c, heights)]));
        for (const [id, { balls, bars }] of connectorNodes) {
          if (active.get(id)?.length === balls.length) continue;
          for (const node of [...balls, ...bars]) {
            if (attached?.entity === node) {
              discardDrag();
              move.detach();
              attached = null;
            }
            connectorHits.delete(node.render!.meshInstances[0]);
            node.destroy();
          }
          connectorNodes.delete(id);
        }
        for (const [id, points] of active) {
          if (!points) continue;
          // Batang dibuat lebih dulu: pemilih klik menggambar menurut urutan pembuatan, jadi bola menang di sambungan.
          const nodes = connectorNodes.get(id) ?? {
            bars: points.slice(1).map(() => marker(id, null)),
            balls: points.map((_, i) => marker(id, i)),
          };
          connectorNodes.set(id, nodes);
          nodes.balls.forEach((ball, i) => {
            if (dragging?.entity !== ball) position(ball, points[i]);
          });
          nodes.bars.forEach((bar, i) => join(bar, nodes.balls[i], nodes.balls[i + 1]));
        }
        for (const mesh of connectorHits.keys()) mesh.pick = !placing(tool);
      }

      const pathColor = new pc.Color(0.1, 0.38, 1);
      const point = (x: number, y: number, z: number) => buildingToPlayCanvas(new pc.Vec3(x, y, z));
      engine.on("update", () => {
        const route = current.current.route;
        if (route) {
          const { start: [x, y], points, walks, rides } = route;
          const z = route.floorZ + 0.05;
          engine.drawLine(point(x - 0.2, y, z), point(x + 0.2, y, z), pathColor, false);
          engine.drawLine(point(x, y - 0.2, z), point(x, y + 0.2, z), pathColor, false);
          for (const leg of walks ?? [points]) {
            for (let i = 1; i < leg.length; i++) {
              engine.drawLine(point(...leg[i - 1], z), point(...leg[i], z), pathColor, false);
            }
          }
          for (const ride of rides ?? []) {
            for (let i = 1; i < ride.length; i++) {
              const a = ride[i - 1], b = ride[i];
              engine.drawLine(point(a[0], a[1], a[2] + 0.05), point(b[0], b[1], b[2] + 0.05), pathColor, false);
            }
          }
        }
        if (dragging?.selection.kind === "connector") {
          const nodes = connectorNodes.get(dragging.selection.id);
          nodes?.bars.forEach((bar, i) => join(bar, nodes.balls[i], nodes.balls[i + 1]));
        }
      });

      function loadMesh(record: Rendered, data: ArrayBuffer, id: number) {
        const url = URL.createObjectURL(new Blob([data], { type: "model/gltf-binary" }));
        let cancelled = false;
        let entity: pc.Entity | undefined;
        let asset: pc.Asset | undefined;
        function unload(item: pc.Asset) {
          item.unload();
          engine.assets.remove(item);
        }
        record.releaseMesh = () => {
          cancelled = true;
          URL.revokeObjectURL(url);
          for (const inst of record.instances.keys()) hits.delete(inst);
          record.instances.clear();
          record.cuts = record.top = record.limit = undefined;
          entity?.destroy();
          if (asset) unload(asset);
        };
        engine.assets.loadFromUrlAndFilename(url, "mesh.glb", "container", (err, loaded) => {
          URL.revokeObjectURL(url);
          if (disposed || cancelled) {
            if (loaded && !disposed) unload(loaded);
            return;
          }
          asset = loaded;
          if (err || !loaded?.resource) {
            setError("editor3d.mapset.viewportError");
            return;
          }
          try {
            entity = (loaded.resource as pc.ContainerResource).instantiateRenderEntity();
            // Tinggi dalam G, sebelum transformasi pose dan poros anggota diterapkan.
            record.cuts = ceilingMeshes(entity);
            record.top = -Infinity;
            for (const cut of record.cuts) for (const instance of cut.instances) {
              record.top = Math.max(record.top, instance.aabb.getMax().y);
            }
            record.content.addChild(entity);
            for (const render of entity.findComponents("render") as pc.RenderComponent[]) {
              for (const inst of render.meshInstances) {
                hits.set(inst, id);
                record.instances.set(inst, inst.material);
              }
            }
            sync();
            if (!record.view?.ghost && !current.current.focus) fit();
          } catch {
            setError("editor3d.mapset.viewportError");
          }
        });
      }

      function sync() {
        const { members, tint, frames, surveyPreview, selected, tool, canEdit, connectors, heights } = current.current;
        if (dragging && interrupted(dragging)) discardDrag();
        if (surveyPreview !== renderedSurvey) {
          renderedSurvey = surveyPreview;
          surveyLayer?.destroy();
          surveyLayer = undefined;
          if (surveyPreview) {
            surveyLayer = new pc.Entity("Stair survey preview");
            engine.root.addChild(surveyLayer);
            for (let i = 1; i < surveyPreview.trace.length; i++) {
              addSurveySegment(surveyLayer, surveyPreview.trace[i - 1], surveyPreview.trace[i], 0.04, proposalTraceMaterial, 125);
            }
            const pts = surveyPreview.points;
            if (pts && pts.length >= 2) {
              for (let i = 1; i < pts.length; i++) {
                addSurveySegment(surveyLayer, pts[i - 1], pts[i], 0.11, proposalStairMaterial, 126);
              }
              for (const p of pts) {
                const ball = new pc.Entity();
                ball.addComponent("render", { type: "sphere", material: proposalStairMaterial });
                ball.setLocalScale(0.28, 0.28, 0.28);
                position(ball, p);
                const inst = ball.render!.meshInstances[0];
                inst.drawBucket = 126;
                inst.pick = false;
                surveyLayer.addChild(ball);
              }
            }
          }
        }
        if (frames !== renderedFrames) {
          renderedFrames = frames;
          frameLayer?.destroy();
          frameLayer = new pc.Entity("Registration frames");
          engine.root.addChild(frameLayer);
          // ponytail: server membatasi 200 titik. Batch mesh bila frame overlay menekan waktu render.
          for (const frame of frames ?? []) {
            const marker = new pc.Entity(frame.name);
            marker.addComponent("render", { type: "sphere", material: colors[residualClass(frame)] });
            marker.setLocalScale(0.13, 0.13, 0.13);
            position(marker, frame.position_m);
            marker.render!.meshInstances[0].pick = false;
            frameLayer.addChild(marker);
          }
        }
        const active = new Set(members.map((view) => view.entryId));
        for (const [id, record] of records) {
          if (active.has(id)) continue;
          clear(record);
          records.delete(id);
        }
        let max = 0.5;
        for (const view of members) {
          let record = records.get(view.entryId);
          if (!record) {
            const root = new pc.Entity(view.areaId);
            engine.root.addChild(root);
            const content = new pc.Entity("member-content");
            root.addChild(content);
            record = { root, content, instances: new Map() };
            records.set(view.entryId, record);
          }
          const before = record.view;
          record.view = view;
          record.root.enabled = view.visible;
          if (dragging?.entity !== record.root) {
            // Root berada di poros. Anak tetap memakai koordinat scan asli dalam G.
            const [tx, ty, tz] = applyPose(view.pose, view.pivotG);
            setPose(record.root, { ...view.pose, tx, ty, tz });
            position(record.content, [-view.pivotG[0], -view.pivotG[1], -view.pivotG[2]]);
          }
          if (before?.mesh !== view.mesh) {
            record.releaseMesh?.();
            record.releaseMesh = undefined;
            if (view.mesh) loadMesh(record, view.mesh, view.entryId);
          }
          if (record.cuts && record.top !== undefined) {
            const z = view.cutFloorZ;
            if (z != null) max = Math.max(max, record.top - z);
            const limit = z == null ? Infinity : z + cutHeight.current;
            if (record.limit !== limit) {
              cutCeiling(record.cuts, limit);
              record.limit = limit;
            }
          }
          if ((tint || view.ghost) && (!record.colored || before?.color !== view.color || before?.ghost !== view.ghost)) {
            const prior = record.colored;
            record.colored = flatMaterial(new pc.Color().fromString(view.color), view.ghost ? 0.15 : 1);
            for (const inst of record.instances.keys()) inst.material = record.colored;
            prior?.destroy();
          }
          for (const [inst, original] of record.instances) {
            inst.pick = !view.ghost;
            const material = (tint || view.ghost) && record.colored ? record.colored : original;
            if (inst.material !== material) inst.material = material;
          }
        }
        setMaxHeight(max);
        const latest = current.current;
        if (previous?.walkable !== latest.walkable || previous.floorZ !== latest.floorZ) {
          releaseGrid?.();
          releaseGrid = addOverlays(engine, engine.root, latest);
          previous = latest;
        }
        syncPins(tool);
        syncConnectors(connectors, heights, tool);
        objects?.sync(latest.objects, latest.hiddenObjects, selected?.kind === "object" ? selected.id : null, dragging?.entity, !placing(tool));
        if (!dragging && gizmos) {
          let next: Attachment | null = null;
          if (canEdit && selected?.kind === "entry" && (tool === "move" || tool === "rotate")) {
            const record = records.get(selected.entryId);
            if (record?.root.enabled && !record.view?.locked && record.instances.size > 0) {
              next = { entity: record.root, mode: tool, selection: selected };
            }
          } else if (canEdit && selected?.kind === "object" && (tool === "move" || tool === "rotate" || tool === "scale")) {
            const entity = objects?.get(selected.id);
            if (entity?.enabled) next = { entity, mode: tool, selection: selected };
          } else if (canEdit && tool === "move" && selected?.kind === "poi") {
            const entity = roomNodes.get(selected.id);
            if (entity?.enabled) next = { entity, mode: "move", selection: selected };
          } else if (canEdit && !placing(tool) && selected?.kind === "connector" && selected.index !== null) {
            const { id, index } = selected;
            const entity = connectorNodes.get(id)?.balls[index];
            const point = connectors.find(c => c.id === id)?.points[index];
            if (entity && point) next = { entity, mode: "move", selection: { kind: "connector", id, index, stop: point.floor_id !== null } };
          }
          if (attached?.entity !== next?.entity || attached?.mode !== next?.mode) {
            if (attached) gizmos[attached.mode].detach();
            const point = next?.selection.kind === "connector" ? next.selection : null;
            const vertical = next?.selection.kind !== "poi" && !point?.stop;
            for (const axis of ["y", "xy", "yz", "xyz"] as const) move.enableShape(axis, vertical);
            const editing = next?.selection.kind === "object";
            rotate.snap = editing;
            move.snap = editing || !!point;
            move.snapIncrement = point ? 0.05 : 0.1;
            rotate.snapIncrement = 5;
            if (next) gizmos[next.mode].attach(next.entity);
            attached = next;
          }
        }
      }

      let down: { x: number; y: number } | null = null;
      let reading = false;
      const onDown = (event: PointerEvent) => {
        down = event.button === 0 && !event.altKey && event.isPrimary ? { x: event.offsetX, y: event.offsetY } : null;
        if (!down) return;
        pointerId = event.pointerId;
        ignoreClick = false;
      };
      const onUp = async (event: PointerEvent) => {
        const start = down;
        down = null;
        if (!start || reading || ignoreClick || event.button !== 0 || event.altKey ||
            Math.hypot(event.offsetX - start.x, event.offsetY - start.y) > 4) return;
        const x = Math.floor(event.offsetX), y = Math.floor(event.offsetY);
        const width = node.clientWidth, height = node.clientHeight;
        if (x < 0 || x >= width || y < 0 || y >= height) return;
        reading = true;
        try {
          reader.resize(width, height);
          const world = engine.scene.layers.getLayerById(pc.LAYERID_WORLD)!;
          reader.prepare(cam, engine.scene, [world]);
          const [hit] = await reader.getSelectionAsync(x, y);
          if (disposed) return;
          const id = hit instanceof pc.MeshInstance ? hits.get(hit) : undefined;
          const end = hit instanceof pc.MeshInstance ? connectorHits.get(hit) : undefined;
          const tool = current.current.tool;
          const room = hit instanceof pc.MeshInstance ? roomHits.get(hit) : undefined;
          const object = hit instanceof pc.MeshInstance ? objects?.hits.get(hit) : undefined;
          if (placing(tool)) {
            if (tool !== "route" && tool !== "photo" && !current.current.canEdit) return;
            const point = id == null || tool === "connector" ? null : await reader.getWorldPointAsync(x, y);
            if (disposed || current.current.tool !== tool) return;
            if (point && id != null) {
              const g = playCanvasToBuilding(point);
              current.current.onPick(id, [g.x, g.y, g.z]);
            } else {
              // Celah mesh: potong sinar kamera dengan bidang lantai dalam M.
              const origin = camera.getPosition();
              const ray = cam.screenToWorld(x, y, 1).sub(origin);
              const z = current.current.floorZ;
              const distance = (z - origin.y) / ray.y;
              if (distance > 0 && distance < cam.farClip) {
                const p = playCanvasToBuilding(ray.mulScalar(distance).add(origin));
                current.current.onPick(-1, [p.x, p.y, z]);
              }
            }
          } else {
            current.current.onSelect(object ? { kind: "object", id: object }
              : room ?? end ?? (id === undefined ? null : { kind: "entry", entryId: id }));
          }
        } catch {
          if (!disposed) setError("editor3d.mapset.pickError");
        } finally {
          reading = false;
        }
      };
      function captureRelease(event: PointerEvent) {
        if (event.button !== 0 || event.pointerId !== pointerId) return;
        releasedId = event.pointerId;
        pointerId = null;
        // Listener PlayCanvas menerima pointerup pada fase bubble.
        setTimeout(() => { if (releasedId === event.pointerId) releasedId = null; }, 0);
      }

      function discardDrag() {
        const mode = dragging?.mode;
        dragging = null;
        pointerId = null;
        releasedId = null;
        down = null;
        if (!mode) return;
        controls.enabled = true;
        // Detach memicu transform:end sintetis. Hapus seretan dulu, lalu pulihkan pose tersimpan.
        attached = null;
        gizmos?.[mode].detach();
      }

      function cancelDrag(event: Event) {
        if (event instanceof PointerEvent && event.pointerId !== pointerId &&
            event.pointerId !== dragging?.pointerId) return;
        discardDrag();
        sync();
      }

      function cancelGesture(event: KeyboardEvent | PointerEvent) {
        if (!dragging) return;
        if (event instanceof KeyboardEvent) {
          if (event.key !== "Escape") return;
          event.preventDefault();
        } else {
          const rect = node!.getBoundingClientRect();
          if (event.clientX >= rect.left && event.clientX < rect.right &&
              event.clientY >= rect.top && event.clientY < rect.bottom) return;
        }
        cancelDrag(event);
      }

      window.addEventListener("keydown", cancelGesture, true);
      window.addEventListener("pointerup", cancelGesture, true);
      node.addEventListener("pointerdown", onDown, true);
      node.addEventListener("pointerup", captureRelease, true);
      node.addEventListener("pointerup", onUp);
      node.addEventListener("pointercancel", cancelDrag);
      node.addEventListener("lostpointercapture", cancelDrag);
      window.addEventListener("blur", cancelDrag);
      detach = () => {
        window.removeEventListener("keydown", cancelGesture, true);
        window.removeEventListener("pointerup", cancelGesture, true);
        node.removeEventListener("pointerdown", onDown, true);
        node.removeEventListener("pointerup", captureRelease, true);
        node.removeEventListener("pointerup", onUp);
        node.removeEventListener("pointercancel", cancelDrag);
        node.removeEventListener("lostpointercapture", cancelDrag);
        window.removeEventListener("blur", cancelDrag);
      };
      scene.current = {
        sync,
        fit,
        focus: ([x, y, z]) => {
          const target = point(x, y, z);
          controls.reset(target, target.clone().add(new pc.Vec3(1.8, 5, 2.4)));
        },
      };
      sync();
      if (current.current.focus) scene.current.focus(current.current.focus);
      engine.start();
    } catch {
      setError("editor3d.mapset.viewportError");
    }
    return () => {
      disposed = true;
      observer?.disconnect();
      detach?.();
      picker?.destroy();
      if (gizmos) for (const gizmo of Object.values(gizmos)) gizmo.destroy();
      objects?.sync([], new Set(), null, undefined, false);
      scene.current = null;
      for (const record of records.values()) clear(record);
      releaseGrid?.();
      pins?.destroy();
      frameLayer?.destroy();
      surveyLayer?.destroy();
      if (frameMaterials) for (const material of Object.values(frameMaterials)) material.destroy();
      for (const { balls, bars } of connectorNodes.values()) for (const node of [...balls, ...bars]) node.destroy();
      connectorSurface?.destroy();
      proposalStairSurface?.destroy();
      proposalTraceSurface?.destroy();
      app?.destroy();
    };
  }, []);

  return (
    <div ref={holder} className="editor-scene" aria-label={t("editor3d.ui.viewport")}>
      <canvas ref={canvas} className="block h-full w-full touch-none" aria-label={t("editor3d.ui.viewport")} />
      <div className="editor-scene-top">
        <div className="editor-scene-tools">
          <Slider label={t("editor3d.ui.ceiling")} min={0.5} max={maxHeight} value={height}
            displayValue={t("editor3d.ui.ceilingMeters", { height: format(height, 2) })}
            disabled={maxHeight <= 0.5} onChange={setOffset} />
          <Button size="sm" variant="outline" onClick={() => scene.current?.fit()}>{t("editor3d.mapset.fit")}</Button>
        </div>
        {error && <p role="alert" className="editor-panel-error">{t(error)}</p>}
      </div>
    </div>
  );
}
