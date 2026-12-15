import { useEffect, useRef, useState } from "react";
import * as pc from "playcanvas";
import { Eye, EyeOff, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Room, XY } from "@/lib/api";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";
import { applyPickedPoint, reportEditorError, type ClickTool } from "@/lib/editorUi";
import type { BakeOutput } from "@/lib/navbake/bake";
import type { NavObjectInput } from "@/lib/navbake/commands";
import { clampYaw, roomKey, withinFootprint } from "@/lib/navbake/editorLogic";
import type { NavObjectData, Vec3 } from "@/lib/navbake/types";
import { buildingToPlayCanvas, playCanvasToBuilding } from "@/lib/splatAxes";
import { cellOn, decodeBits } from "@/lib/walkable";
import { gizmoMode, type GizmoMode, type TransformMode } from "@/lib/editorUi";
import type { PublishedGrid } from "@/lib/mapset/context";
import { poseToPlayCanvas, samePose, type Pose4 } from "@/lib/mapset/pose";
import { EditorCameraControls } from "./EditorCameraControls";
import { backdropLayers, editorLayers } from "./Hierarchy";
import { Slider } from "./ui/Slider";

const CAMERA_HELP_KEY = "eutopos.editor3d.cameraHelp";

export type { TransformMode } from "@/lib/editorUi";
export type View = "top" | "iso";
export type CameraAction = View | "focus";
export type CameraRequest = { type: CameraAction; point?: XY };
export type MeshBounds = { min: Vec3; max: Vec3 };
export type Backdrop = {
  entryId: number;
  label: string;
  color: string;
  toActive: Pose4;
  mesh: ArrayBuffer | null;
  walkable: PublishedGrid | null;
  rooms: { name: string; x: number; y: number }[];
};
type Entry = { entity: pc.Entity; object: NavObjectData };
type RoomEntry = { entity: pc.Entity; room: Room };
type ObjectStyle = NavObjectData["role"] | "occluder";
type BackdropRecord = {
  root: pc.Entity;
  item?: Backdrop;
  meshMaterial: pc.StandardMaterial;
  meshEntity?: pc.Entity;
  cuts: CutMesh[];
  releaseMesh?(): void;
  walkableEntity?: pc.Entity;
  roomsEntity?: pc.Entity;
  overlayFloorZ?: number;
  releaseOverlays?(): void;
};

/** Warna latar viewport dari token CSS `--editor-viewport` (heksadesimal #rrggbb), dengan cadangan gelap. */
function viewportColor(el: HTMLElement): pc.Color {
  const hex = getComputedStyle(el).getPropertyValue("--editor-viewport").trim();
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return new pc.Color(0.09, 0.098, 0.11);
  const value = parseInt(match[1], 16);
  return new pc.Color(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}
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
  const mesh = new pc.Mesh(app.graphicsDevice);
  mesh.setPositions(Array<number>(12).fill(0));
  mesh.setUvs(0, [0, 0, 1, 0, 1, 1, 0, 1]);
  mesh.setIndices([0, 1, 2, 0, 2, 3]);
  mesh.update();

  const material = new pc.StandardMaterial();
  material.useLighting = false;
  material.diffuse = new pc.Color(0, 0, 0);
  material.emissive = new pc.Color(1, 1, 1);
  material.opacityMapChannel = "a";
  material.blendType = pc.BLEND_NORMAL;
  material.depthWrite = false;

  const entity = new pc.Entity("Walkable preview");
  const instance = new pc.MeshInstance(mesh, material, entity);
  instance.pick = false;
  entity.addComponent("render", { meshInstances: [instance] });
  app.root.addChild(entity);
  const layer = { entity, mesh, material, texture: null as pc.Texture | null, geometry: "" };
  updateWalkable(app, layer, result);
  return layer;
}

function updateWalkable(
  app: pc.Application, layer: ReturnType<typeof walkableLayer>, result: BakeOutput,
) {
  const { grid, floorZ } = result;
  const { width, height } = grid;
  if (layer.texture?.width !== width || layer.texture?.height !== height) {
    layer.texture?.destroy();
    layer.texture = new pc.Texture(app.graphicsDevice, {
      width,
      height,
      format: pc.PIXELFORMAT_RGBA8,
      mipmaps: false,
      minFilter: pc.FILTER_NEAREST,
      magFilter: pc.FILTER_NEAREST,
      addressU: pc.ADDRESS_CLAMP_TO_EDGE,
      addressV: pc.ADDRESS_CLAMP_TO_EDGE,
    });
    layer.material.emissiveMap = layer.texture;
    layer.material.opacityMap = layer.texture;
    layer.material.update();
  }
  const texture = layer.texture;
  const pixels = texture.lock() as Uint8Array;
  const bits = decodeBits(grid.bits);
  pixels.fill(0);
  for (let i = 0; i < width * height; i++) {
    if (cellOn(bits, i)) pixels.set([38, 143, 255, 135], i * 4);
  }
  texture.unlock();

  const [x, y] = grid.origin;
  const geometry = [x, y, width, height, grid.cell_m, floorZ].join(",");
  if (geometry === layer.geometry) return;
  layer.geometry = geometry;
  const x1 = x + width * grid.cell_m;
  const y1 = y + height * grid.cell_m;
  const positions = [[x, y], [x1, y], [x1, y1], [x, y1]].flatMap(([px, py]) => {
    const v = buildingToPlayCanvas(new pc.Vec3(px, py, floorZ + 0.02));
    return [v.x, v.y, v.z];
  });
  layer.mesh.setPositions(positions);
  layer.mesh.update();
}

const objectColors: Record<ObjectStyle, string> = {
  walkable: "#7ad8ff", obstacle: "#f75f69", no_walk: "#f94c67",
  ignore: "#be8cff", occluder: "#ffac52", none: "#b0bbc8",
};

function objectMaterial(app: pc.Application, style: ObjectStyle) {
  const surface = document.createElement("canvas");
  surface.width = surface.height = 64;
  const ctx = surface.getContext("2d")!;
  ctx.fillStyle = objectColors[style];
  ctx.globalAlpha = style === "ignore" || style === "no_walk" ? 0.13 : 0.36;
  ctx.fillRect(0, 0, 64, 64);
  ctx.strokeStyle = objectColors[style];
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 3;
  if (style === "no_walk") ctx.setLineDash([8, 5]);
  ctx.strokeRect(2, 2, 60, 60);
  if (style === "obstacle") {
    for (let i = -64; i < 64; i += 12) {
      ctx.beginPath();
      ctx.moveTo(i, 64);
      ctx.lineTo(i + 64, 0);
      ctx.stroke();
    }
  }
  const texture = new pc.Texture(app.graphicsDevice, { mipmaps: false });
  texture.setSource(surface);
  const material = new pc.StandardMaterial();
  material.useLighting = false;
  material.diffuse = new pc.Color(0, 0, 0);
  material.emissive = new pc.Color(1, 1, 1);
  material.emissiveMap = texture;
  material.opacityMap = texture;
  material.opacityMapChannel = "a";
  material.depthWrite = false;
  material.blendType = pc.BLEND_NORMAL;
  material.update();
  return { texture, material };
}

function applyTransform(entity: pc.Entity, object: NavObjectData) {
  entity.setPosition(buildingToPlayCanvas(new pc.Vec3(...object.center)));
  entity.setEulerAngles(0, object.yaw_deg, 0);
  const [x, y, z] = object.size;
  entity.setLocalScale(x, object.shape === "plane" ? 1 : z, y);
}

function transformPatch(entity: pc.Entity, before: NavObjectData, mode: GizmoMode, floorZ: number): Partial<NavObjectInput> {
  if (mode === "move") {
    const p = playCanvasToBuilding(entity.getPosition());
    const round = (n: number) => Math.round(n * 10000) / 10000;
    return { center: [round(p.x), round(p.y), before.shape === "plane" ? floorZ : round(p.z)] };
  }
  if (mode === "rotate") {
    const q = entity.getRotation();
    const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
    return { yaw_deg: clampYaw(Math.round(yaw * 180 / Math.PI * 10000) / 10000) };
  }
  const { x, y, z } = entity.getLocalScale();
  const snap = (value: number, base: number, max: number) =>
    Math.abs(value - base) < 0.0001 ? base : Math.max(0.1, Math.min(max, Math.round(value * 10) / 10));
  return { size: [snap(x, before.size[0], 100), snap(z, before.size[1], 100),
    before.shape === "plane" ? 0 : snap(y, before.size[2], 20)] };
}

function flatBackdropMaterial(colorHex: string, opacity: number) {
  const material = new pc.StandardMaterial();
  material.useLighting = false;
  material.diffuse.set(0, 0, 0);
  material.emissive.fromString(colorHex);
  material.cull = pc.CULLFACE_NONE;
  if (opacity < 1) {
    material.blendType = pc.BLEND_NORMAL;
    material.opacity = opacity;
    material.depthWrite = false;
  }
  material.update();
  return material;
}

function buildBackdropOverlays(
  app: pc.Application,
  root: pc.Entity,
  item: Backdrop,
  activeFloorZ: number,
) {
  // Ketinggian lokal di G anggota lain agar mendarat di lantai anggota aktif (+0,01 m untuk grid).
  const localFloorZ = activeFloorZ - item.toActive.tz;
  const color = new pc.Color().fromString(item.color);
  const roomsEntity = new pc.Entity(`Backdrop rooms ${item.entryId}`);
  const pinMaterial = flatBackdropMaterial(item.color, 1);
  for (const room of item.rooms) {
    const pin = new pc.Entity(room.name);
    pin.addComponent("render", { type: "sphere", material: pinMaterial });
    pin.setLocalScale(0.25, 0.25, 0.25);
    pin.setLocalPosition(buildingToPlayCanvas(new pc.Vec3(room.x, room.y, localFloorZ + 0.16)));
    for (const instance of pin.render!.meshInstances) instance.pick = false;
    roomsEntity.addChild(pin);
  }
  root.addChild(roomsEntity);

  let walkableEntity: pc.Entity | undefined;
  let texture: pc.Texture | undefined;
  let gridMesh: pc.Mesh | undefined;
  let gridMaterial: pc.StandardMaterial | undefined;
  if (item.walkable) {
    const { grid: { origin: [x, y], width, height, cell_m }, bits } = item.walkable;
    texture = new pc.Texture(app.graphicsDevice, {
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
    pixels.fill(0);
    const rgba: [number, number, number, number] = [
      Math.round(color.r * 255),
      Math.round(color.g * 255),
      Math.round(color.b * 255),
      110,
    ];
    for (let i = 0; i < width * height; i++) {
      if (cellOn(bits, i)) pixels.set(rgba, i * 4);
    }
    texture.unlock();

    gridMesh = new pc.Mesh(app.graphicsDevice);
    const x1 = x + width * cell_m;
    const y1 = y + height * cell_m;
    const positions = [[x, y], [x1, y], [x1, y1], [x, y1]].flatMap(([px, py]) => {
      const v = buildingToPlayCanvas(new pc.Vec3(px, py, localFloorZ + 0.01));
      return [v.x, v.y, v.z];
    });
    gridMesh.setPositions(positions);
    gridMesh.setUvs(0, [0, 0, 1, 0, 1, 1, 0, 1]);
    gridMesh.setIndices([0, 1, 2, 0, 2, 3]);
    gridMesh.update();

    gridMaterial = new pc.StandardMaterial();
    gridMaterial.useLighting = false;
    gridMaterial.diffuse = new pc.Color(0, 0, 0);
    gridMaterial.emissive = new pc.Color(1, 1, 1);
    gridMaterial.emissiveMap = texture;
    gridMaterial.opacityMap = texture;
    gridMaterial.opacityMapChannel = "a";
    gridMaterial.blendType = pc.BLEND_NORMAL;
    gridMaterial.depthWrite = false;
    gridMaterial.update();

    walkableEntity = new pc.Entity(`Backdrop walkable ${item.entryId}`);
    const instance = new pc.MeshInstance(gridMesh, gridMaterial, walkableEntity);
    instance.pick = false;
    walkableEntity.addComponent("render", { meshInstances: [instance] });
    root.addChild(walkableEntity);
  }

  return {
    walkableEntity,
    roomsEntity,
    release() {
      walkableEntity?.destroy();
      roomsEntity.destroy();
      gridMesh?.destroy();
      texture?.destroy();
      gridMaterial?.destroy();
      pinMaterial.destroy();
    },
  };
}

type Props = {
  mesh: ArrayBuffer;
  bounds: MeshBounds;
  result?: BakeOutput;
  objects: ReadonlyMap<string, NavObjectData>;
  rooms: Room[];
  backdrop?: Backdrop[];
  hidden: ReadonlySet<string>;
  selected: string | null;
  mode: TransformMode;
  cameraAction: CameraRequest;
  canEdit: boolean;
  tool: ClickTool;
  /** Titik rute uji (kerangka G), digambar 5 cm di atas lantai. */
  route?: XY[] | null;
  /** Penanda titik mulai atau posisi simulasi jalan. */
  marker?: XY | null;
  hint: string | null;
  onToggleLayer(key: string): void;
  onCameraSpeed(speed: number | null): void;
  onFlyingChange?: (flying: boolean) => void;
  onPick(key: string | null): void;
  onPlace(point: Vec3): void;
  onTransform(key: string, before: NavObjectData, patch: Partial<NavObjectInput>): void;
  onMoveRoom(room: Room, point: XY): void;
};

export function Viewport(props: Props) {
  const { mesh, bounds, result, objects, rooms, hidden, selected, mode, cameraAction, canEdit, tool } = props;
  const placing = tool !== null;
  const t = useT();
  const format = useFormatNumber();
  const canvas = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [ceilingOffset, setCeilingOffset] = useState(2.3);
  const [helpOpen, setHelpOpen] = useState(true);
  const floorZ = result?.floorZ ?? bounds.min[2];
  const min = floorZ + 0.5;
  const max = Math.max(min, bounds.max[2]);
  const ceiling = Math.min(max, floorZ + ceilingOffset);
  const [error, setError] = useState<TranslationKey | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const cutHeight = useRef(ceiling);
  cutHeight.current = ceiling;
  const scene = useRef<{
    cut(height: number): void;
    draw(result: BakeOutput): void;
    sync(): void;
    frame(action: CameraRequest): void;
  }>(null);

  useEffect(() => {
    try {
      setHelpOpen(window.localStorage.getItem(CAMERA_HELP_KEY) !== "false");
    } catch { /* Bantuan tetap bisa dipakai bila penyimpanan diblokir. */ }
  }, []);

  const toggleHelp = () => {
    const next = !helpOpen;
    setHelpOpen(next);
    try {
      window.localStorage.setItem(CAMERA_HELP_KEY, String(next));
    } catch { /* Simpan keadaan hanya untuk sesi ini. */ }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => scene.current?.cut(ceiling), 150);
    return () => window.clearTimeout(timer);
  }, [ceiling]);

  useEffect(() => { if (result) scene.current?.draw(result); }, [result]);
  useEffect(() => { scene.current?.sync(); }, [objects, rooms, floorZ, hidden, selected, mode, canEdit, placing, props.backdrop]);
  useEffect(() => { scene.current?.frame(cameraAction); }, [cameraAction]);

  useEffect(() => {
    const canvasNode = canvas.current;
    const holder = container.current;
    if (!canvasNode || !holder) return;

    let app: pc.Application | undefined;
    let picker: pc.Picker | undefined;
    let observer: ResizeObserver | undefined;
    let themeObserver: MutationObserver | undefined;
    let blobUrl: string | undefined;
    let layer: ReturnType<typeof walkableLayer> | undefined;
    let destroyed = false;
    let model: pc.Entity | undefined;
    let cuts: CutMesh[] = [];
    let gizmos: Record<GizmoMode, pc.TransformGizmo> | undefined;
    let detachInput: (() => void) | undefined;
    latest.current.onCameraSpeed(null);
    let pinMaterial: pc.StandardMaterial | undefined;
    const entries = new Map<string, Entry>();
    const roomEntries = new Map<string, RoomEntry>();
    const backdropRecords = new Map<number, BackdropRecord>();
    const keys = new Map<pc.MeshInstance, string>();
    const materials = new Map<ObjectStyle, ReturnType<typeof objectMaterial>>();

    function clearBackdrop(record: BackdropRecord) {
      record.releaseMesh?.();
      record.releaseOverlays?.();
      record.meshMaterial.destroy();
      record.root.destroy();
    }

    async function setup(canvasNode: HTMLCanvasElement, holder: HTMLDivElement) {
      if (destroyed) return;
      app = new pc.Application(canvasNode, { graphicsDeviceOptions: { antialias: true } });
      const engine = app;
      engine.setCanvasFillMode(pc.FILLMODE_NONE);
      engine.setCanvasResolution(pc.RESOLUTION_AUTO);
      engine.graphicsDevice.maxPixelRatio = Math.min(window.devicePixelRatio, 2);
      const camera = new pc.Entity("Editor camera");
      camera.addComponent("camera", {
        clearColor: viewportColor(holder), fov: 45, nearClip: 0.05, farClip: 500,
      });
      engine.root.addChild(camera);
      const cam = camera.camera!;
      // Latar viewport mengikuti token --editor-viewport, yang berganti saat tema dashboard terang/gelap diubah.
      themeObserver = new MutationObserver(() => { cam.clearColor = viewportColor(holder); });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      const lower = buildingToPlayCanvas(new pc.Vec3(...bounds.min));
      const upper = buildingToPlayCanvas(new pc.Vec3(...bounds.max));
      const center = new pc.Vec3().add2(lower, upper).mulScalar(0.5);
      const span = new pc.Vec3(upper.x - lower.x, upper.y - lower.y, lower.z - upper.z);
      camera.setPosition(center.clone().add(new pc.Vec3(10, 10, 10)));
      camera.lookAt(center);
      camera.addComponent("script");
      const controls = camera.script!.create(EditorCameraControls) as EditorCameraControls;
      controls.on("flying", (flying: boolean) => latest.current.onFlyingChange?.(flying));
      controls.on("speed", (speed: number) => latest.current.onCameraSpeed(speed));
      controls.pitchRange = new pc.Vec2(-90, 90);
      controls.zoomRange = new pc.Vec2(0.4, 180);
      const rotateSpeed = controls.rotateSpeed;
      let view: View = "iso";
      let topRatio = 1;
      const frame = ({ type: action, point }: CameraRequest) => {
        const current = latest.current;
        const focused = action === "focus" && current.selected ? entries.get(current.selected) : undefined;
        const room = action === "focus" && current.selected ? roomEntries.get(current.selected) : undefined;
        if (action === "focus" && !focused && !room && !point) return;
        if (action !== "focus") view = action;
        const target = point
          ? buildingToPlayCanvas(new pc.Vec3(point[0], point[1], (current.result?.floorZ ?? bounds.min[2]) + 0.35))
          : focused?.entity.getPosition().clone() ?? room?.entity.getPosition().clone().add(new pc.Vec3(0, 0.35, 0)) ?? center;
        const size = point || room ? new pc.Vec3(3, 1, 3) : focused
          ? new pc.Vec3(focused.object.size[0], focused.object.size[2], focused.object.size[1]).mulScalar(2) : span;
        const aspect = Math.max(0.1, canvasNode.clientWidth / Math.max(1, canvasNode.clientHeight));
        if (view === "top") {
          controls.topView = true;
          cam.projection = pc.PROJECTION_ORTHOGRAPHIC;
          const fit = Math.max(1, size.x / aspect, size.z) * 0.55;
          const height = Math.max(fit, size.y + 2);
          topRatio = fit / height;
          cam.orthoHeight = fit;
          controls.rotateSpeed = 0;
          controls.reset(target, target.clone().add(new pc.Vec3(0, height, 0.0001)));
        } else {
          controls.topView = false;
          cam.projection = pc.PROJECTION_PERSPECTIVE;
          controls.rotateSpeed = rotateSpeed;
          const direction = new pc.Vec3(0.6, 1, 0.8).normalize();
          const right = new pc.Vec3().cross(pc.Vec3.UP, direction).normalize();
          const up = new pc.Vec3().cross(direction, right);
          const projected = (axis: pc.Vec3) =>
            (size.x * Math.abs(axis.x) + size.y * Math.abs(axis.y) + size.z * Math.abs(axis.z)) / 2;
          const distance = Math.max(projected(right) / aspect, projected(up)) / Math.tan(Math.PI / 8);
          controls.reset(target, target.clone().add(direction.mulScalar(Math.max(2, distance * 1.03 + projected(direction) * 0.38))));
        }
      };
      engine.on("postupdate", () => {
        if (view === "top") cam.orthoHeight = camera.getPosition().distance(controls.focusPoint) * topRatio;
      });
      observer = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        if (!destroyed && width > 0 && height > 0) engine.resizeCanvas(width, height);
      });
      observer.observe(holder);
      frame(latest.current.cameraAction);

      const picking = new pc.Picker(engine, 1, 1, true);
      picker = picking;
      const gizmoLayer = pc.Gizmo.createLayer(engine);
      cam.layers = [...cam.layers, gizmoLayer.id];
      const move = new pc.TranslateGizmo(cam, gizmoLayer);
      const rotate = new pc.RotateGizmo(cam, gizmoLayer);
      const scale = new pc.ScaleGizmo(cam, gizmoLayer);
      move.snap = rotate.snap = true;
      move.snapIncrement = 0.1;
      rotate.snapIncrement = 5;
      for (const axis of ["x", "z", "xyz", "f"] as const) rotate.enableShape(axis, false);
      gizmos = { move, rotate, scale };
      let attached: { key: string; mode: GizmoMode } | null = null;
      let drag: { key: string; before: NavObjectData; entry: Entry } | null = null;
      let roomDrag: { key: string; before: Room; entry: RoomEntry } | null = null;
      let ignoreClick = false;
      for (const type of ["move", "rotate", "scale"] as const) {
        gizmos[type].size = 0.8;
        gizmos[type].on(pc.TransformGizmo.EVENT_TRANSFORMSTART, () => {
          if (!attached) return;
          const entry = entries.get(attached.key);
          const pin = roomEntries.get(attached.key);
          if (entry) drag = { key: attached.key, before: entry.object, entry };
          else if (pin) roomDrag = { key: attached.key, before: pin.room, entry: pin };
          else return;
          ignoreClick = true;
          controls.enabled = false;
        });
        gizmos[type].on(pc.TransformGizmo.EVENT_TRANSFORMMOVE, () => {
          if (!drag) return;
          if (type === "scale") {
            const { before, entry } = drag;
            const { size } = transformPatch(entry.entity, before, type, 0);
            if (size) entry.entity.setLocalScale(size[0], before.shape === "plane" ? 1 : size[2], size[1]);
          }
        });
        gizmos[type].on(pc.TransformGizmo.EVENT_TRANSFORMEND, () => {
          if (roomDrag) {
            const { before, entry } = roomDrag;
            roomDrag = null;
            controls.enabled = true;
            const p = playCanvasToBuilding(entry.entity.getPosition());
            entry.entity.setPosition(buildingToPlayCanvas(new pc.Vec3(
              before.x, before.y, latest.current.result?.floorZ ?? bounds.min[2],
            )));
            const x = before.x + Math.round((p.x - before.x) * 10) / 10;
            const y = before.y + Math.round((p.y - before.y) * 10) / 10;
            latest.current.onMoveRoom(before, [x, y]);
            return;
          }
          if (!drag) return;
          const { key, before, entry } = drag;
          drag = null;
          controls.enabled = true;
          const patch = transformPatch(entry.entity, before, type, latest.current.result?.floorZ ?? before.center[2]);
          applyTransform(entry.entity, before);
          latest.current.onTransform(key, before, patch);
        });
      }

      const pins = new pc.StandardMaterial();
      pins.useLighting = false;
      pins.diffuse = new pc.Color(0, 0, 0);
      pins.emissive = new pc.Color(1, 0.62, 0.2);
      pins.update();
      pinMaterial = pins;

      const walker = new pc.StandardMaterial();
      walker.useLighting = false;
      walker.diffuse = new pc.Color(0, 0, 0);
      walker.emissive = new pc.Color(0.2, 0.85, 0.45);
      walker.update();
      const markerEntity = new pc.Entity("Route marker");
      markerEntity.addComponent("render", { type: "sphere", material: walker });
      markerEntity.setLocalScale(0.35, 0.35, 0.35);
      markerEntity.enabled = false;
      engine.root.addChild(markerEntity);
      // Garis immediate-mode digambar ulang tiap frame dari props terbaru, tanpa entitas yang perlu disinkronkan.
      engine.on("update", () => {
        const { route, marker, result } = latest.current;
        const z = (result?.floorZ ?? bounds.min[2]) + 0.05;
        markerEntity.enabled = !!marker;
        if (marker) markerEntity.setPosition(buildingToPlayCanvas(new pc.Vec3(marker[0], marker[1], z + 0.175)));
        for (let i = 1; route && i < route.length; i++) {
          engine.drawLine(
            buildingToPlayCanvas(new pc.Vec3(route[i - 1][0], route[i - 1][1], z)),
            buildingToPlayCanvas(new pc.Vec3(route[i][0], route[i][1], z)),
            walker.emissive, false,
          );
        }
      });

      function syncRooms(current: Props) {
        const roomKeys = new Set(current.rooms.map((room) => roomKey(room.id)));
        for (const [key, entry] of roomEntries) {
          if (roomKeys.has(key)) continue;
          for (const render of entry.entity.findComponents("render") as pc.RenderComponent[]) {
            for (const instance of render.meshInstances) keys.delete(instance);
          }
          entry.entity.destroy();
          roomEntries.delete(key);
        }
        for (const room of current.rooms) {
          const key = roomKey(room.id);
          let entry = roomEntries.get(key);
          if (!entry) {
            const entity = new pc.Entity(room.name);
            for (const [type, height, width, y] of [["cylinder", 0.55, 0.09, 0.275], ["sphere", 0.32, 0.32, 0.61]] as const) {
              const part = new pc.Entity(type);
              part.addComponent("render", { type, material: pins });
              part.setLocalScale(width, height, width);
              part.setLocalPosition(0, y, 0);
              entity.addChild(part);
              for (const instance of part.render!.meshInstances) keys.set(instance, key);
            }
            engine.root.addChild(entity);
            entry = { entity, room };
            roomEntries.set(key, entry);
          }
          entry.entity.enabled = !current.hidden.has("rooms");
          if (roomDrag?.key !== key) {
            entry.room = room;
            entry.entity.setPosition(buildingToPlayCanvas(new pc.Vec3(
              room.x, room.y, current.result?.floorZ ?? bounds.min[2],
            )));
          }
        }
      }

      function loadBackdropMesh(record: BackdropRecord, data: ArrayBuffer) {
        const url = URL.createObjectURL(new Blob([data], { type: "model/gltf-binary" }));
        let cancelled = false;
        let entity: pc.Entity | undefined;
        let asset: pc.Asset | undefined;
        function unload(loaded: pc.Asset) {
          loaded.unload();
          engine.assets.remove(loaded);
        }
        record.releaseMesh = () => {
          cancelled = true;
          URL.revokeObjectURL(url);
          record.cuts = [];
          record.meshEntity = undefined;
          entity?.destroy();
          if (asset) unload(asset);
        };
        engine.assets.loadFromUrlAndFilename(url, "backdrop.glb", "container", (err, loaded) => {
          URL.revokeObjectURL(url);
          if (destroyed || cancelled) {
            if (loaded && !destroyed) unload(loaded);
            return;
          }
          asset = loaded;
          if (err || !loaded?.resource) return;
          try {
            entity = (loaded.resource as pc.ContainerResource).instantiateRenderEntity();
            record.root.addChild(entity);
            record.root.getWorldTransform();
            for (const render of entity.findComponents("render") as pc.RenderComponent[]) {
              for (const instance of render.meshInstances) {
                instance.material = record.meshMaterial;
                instance.pick = false;
              }
            }
            record.meshEntity = entity;
            record.cuts = ceilingMeshes(entity);
            cutCeiling(record.cuts, cutHeight.current);
            entity.enabled = !latest.current.hidden.has("backdrop-mesh");
          } catch {
            // Mesh latar yang gagal dimuat tidak mengganggu penyuntingan anggota aktif.
          }
        });
      }

      function syncBackdrop(current: Props) {
        const items = current.backdrop ?? [];
        const activeFloorZ = current.result?.floorZ ?? bounds.min[2];
        const activeIds = new Set(items.map((item) => item.entryId));
        for (const [entryId, record] of backdropRecords) {
          if (activeIds.has(entryId)) continue;
          clearBackdrop(record);
          backdropRecords.delete(entryId);
        }
        for (const item of items) {
          let record = backdropRecords.get(item.entryId);
          if (!record) {
            const root = new pc.Entity(`Backdrop ${item.entryId}`);
            engine.root.addChild(root);
            record = {
              root,
              meshMaterial: flatBackdropMaterial(item.color, 0.25),
              cuts: [],
            };
            backdropRecords.set(item.entryId, record);
          }
          const before = record.item;
          record.item = item;
          if (before && before.color !== item.color) {
            const previous = record.meshMaterial;
            record.meshMaterial = flatBackdropMaterial(item.color, 0.25);
            if (record.meshEntity) {
              for (const render of record.meshEntity.findComponents("render") as pc.RenderComponent[]) {
                for (const instance of render.meshInstances) instance.material = record.meshMaterial;
              }
            }
            previous.destroy();
          }
          if (!before || !samePose(before.toActive, item.toActive)) {
            const { position: pos, eulerY } = poseToPlayCanvas(item.toActive);
            record.root.setLocalPosition(...pos);
            record.root.setLocalEulerAngles(0, eulerY, 0);
            if (before && record.cuts.length > 0 && before.toActive.tz !== item.toActive.tz) {
              const deltaZ = item.toActive.tz - before.toActive.tz;
              for (const cut of record.cuts) {
                for (let i = 0; i < cut.heights.length; i++) cut.heights[i] += deltaZ;
              }
              cutCeiling(record.cuts, cutHeight.current);
            }
          }
          if (before?.mesh !== item.mesh) {
            record.releaseMesh?.();
            record.releaseMesh = undefined;
            if (item.mesh) loadBackdropMesh(record, item.mesh);
          }
          if (
            !before ||
            before.walkable !== item.walkable ||
            before.rooms !== item.rooms ||
            before.color !== item.color ||
            before.toActive.tz !== item.toActive.tz ||
            record.overlayFloorZ !== activeFloorZ
          ) {
            record.releaseOverlays?.();
            const built = buildBackdropOverlays(engine, record.root, item, activeFloorZ);
            record.walkableEntity = built.walkableEntity;
            record.roomsEntity = built.roomsEntity;
            record.overlayFloorZ = activeFloorZ;
            record.releaseOverlays = built.release;
          }
          if (record.meshEntity) record.meshEntity.enabled = !current.hidden.has("backdrop-mesh");
          if (record.walkableEntity) record.walkableEntity.enabled = !current.hidden.has("backdrop-walkable");
          if (record.roomsEntity) record.roomsEntity.enabled = !current.hidden.has("rooms");
        }
      }

      const sync = () => {
        const current = latest.current;
        syncRooms(current);
        syncBackdrop(current);
        const isRoom = current.selected !== null && roomEntries.has(current.selected);
        const visible = current.selected !== null && (isRoom
          ? !current.hidden.has("rooms")
          : current.objects.has(current.selected) && !current.hidden.has(current.selected));
        const activeMode = gizmoMode(current.mode, isRoom);
        const activeKey = activeMode && current.canEdit && !current.tool && visible ? current.selected : null;
        if (attached && (attached.key !== activeKey || attached.mode !== activeMode)) {
          gizmos?.[attached.mode].detach();
          attached = null;
        }
        for (const [key, entry] of entries) {
          if (current.objects.has(key)) continue;
          for (const instance of entry.entity.render?.meshInstances ?? []) keys.delete(instance);
          entry.entity.destroy();
          entries.delete(key);
        }
        for (const [key, object] of current.objects) {
          let entry = entries.get(key);
          if (!entry) {
            const entity = new pc.Entity(object.name);
            entity.addComponent("render", { type: object.shape });
            engine.root.addChild(entity);
            for (const instance of entity.render?.meshInstances ?? []) keys.set(instance, key);
            entry = { entity, object };
            entries.set(key, entry);
          }
          const style = object.occluder && object.role === "none" ? "occluder" : object.role;
          if (!materials.has(style)) materials.set(style, objectMaterial(engine, style));
          entry.entity.render!.material = materials.get(style)!.material;
          entry.entity.enabled = !current.hidden.has(key);
          if (drag?.key !== key) {
            entry.object = object;
            applyTransform(entry.entity, object);
          }
        }
        const target = activeKey ? entries.get(activeKey) : undefined;
        const entity = target?.entity ?? (activeKey ? roomEntries.get(activeKey)?.entity : undefined);
        if (entity && activeKey && activeMode && (!attached || attached.key === activeKey)) {
          const box = target?.object.shape === "box";
          for (const axis of ["y", "xy", "yz", "xyz"] as const) {
            move.enableShape(axis, box);
            scale.enableShape(axis, box);
          }
          if (!attached) {
            gizmos?.[activeMode].attach(entity);
            attached = { key: activeKey, mode: activeMode };
          }
        }
        if (layer) layer.entity.enabled = !current.hidden.has("walkable");
        if (model) model.enabled = !current.hidden.has("mesh");
      };

      let down: { x: number; y: number } | null = null;
      let reading = false;
      const onDown = (event: PointerEvent) => {
        if (event.button !== 0 || event.altKey) return;
        down = { x: event.offsetX, y: event.offsetY };
        ignoreClick = false;
      };
      const onUp = async (event: PointerEvent) => {
        const start = down;
        down = null;
        if (event.button !== 0 || event.altKey || !start || ignoreClick || reading ||
            Math.hypot(event.offsetX - start.x, event.offsetY - start.y) > 4) return;
        const { tool, onPick, result } = latest.current;
        const w = canvasNode.clientWidth;
        const h = canvasNode.clientHeight;
        const x = Math.floor(event.offsetX);
        const y = Math.floor(event.offsetY);
        if (x < 0 || x >= w || y < 0 || y >= h) return;
        reading = true;
        try {
          picking.resize(w, h);
          const world = engine.scene.layers.getLayerById(pc.LAYERID_WORLD)!;
          picking.prepare(cam, engine.scene, [world]);
          if (tool) {
            let point = await picking.getWorldPointAsync(x, y);
            if (destroyed) return;
            if (!point) {
              // Tanpa hasil bake (POI, rute, foto), bidang cadangan memakai dasar mesh seperti `floorZ` komponen.
              const near = cam.screenToWorld(x, y, cam.nearClip);
              const ray = cam.screenToWorld(x, y, cam.farClip).sub(near);
              const distance = ((result?.floorZ ?? bounds.min[2]) - near.y) / ray.y;
              if (!Number.isFinite(distance) || distance < 0 || distance > 1) return;
              point = near.add(ray.mulScalar(distance));
            }
            const g = playCanvasToBuilding(point);
            // Bidang cadangan tak terbatas: klik ke ruang kosong mengenai lantai jauh di luar gedung.
            if (!withinFootprint([g.x, g.y], bounds)) return;
            applyPickedPoint(tool, latest.current, [g.x, g.y, g.z]);
          } else {
            const [hit] = await picking.getSelectionAsync(x, y);
            if (!destroyed) onPick(hit instanceof pc.MeshInstance ? keys.get(hit) ?? null : null);
          }
        } catch (err) {
          if (!destroyed) setError(reportEditorError("pick", err));
        } finally {
          reading = false;
        }
      };
      canvasNode.addEventListener("pointerdown", onDown, true);
      canvasNode.addEventListener("pointerup", onUp);
      detachInput = () => {
        canvasNode.removeEventListener("pointerdown", onDown, true);
        canvasNode.removeEventListener("pointerup", onUp);
      };
      scene.current = {
        cut: (height) => {
          cutCeiling(cuts, height);
          for (const record of backdropRecords.values()) cutCeiling(record.cuts, height);
        },
        draw: (next) => {
          if (layer) updateWalkable(engine, layer, next);
          else layer = walkableLayer(engine, next);
          layer.entity.enabled = !latest.current.hidden.has("walkable");
        },
        sync,
        frame,
      };
      sync();
      if (latest.current.result) scene.current.draw(latest.current.result);
      engine.start();

      blobUrl = URL.createObjectURL(new Blob([mesh], { type: "model/gltf-binary" }));
      engine.assets.loadFromUrlAndFilename(blobUrl, "mesh.glb", "container", (err, asset) => {
        if (destroyed) return;
        if (err || !asset?.resource) {
          setError(reportEditorError("mesh", err));
          return;
        }
        try {
          model = (asset.resource as pc.ContainerResource).instantiateRenderEntity();
          engine.root.addChild(model);
          cuts = ceilingMeshes(model);
          cutCeiling(cuts, cutHeight.current);
          model.enabled = !latest.current.hidden.has("mesh");
        } catch (err) {
          setError(reportEditorError("mesh", err));
        }
      });
    }
    void setup(canvasNode, holder).catch((err) => {
      if (!destroyed) setError(reportEditorError("viewport", err));
    });
    return () => {
      destroyed = true;
      observer?.disconnect();
      themeObserver?.disconnect();
      detachInput?.();
      scene.current = null;
      picker?.destroy();
      if (gizmos) for (const gizmo of Object.values(gizmos)) gizmo.destroy();
      layer?.material.destroy();
      layer?.texture?.destroy();
      pinMaterial?.destroy();
      for (const record of backdropRecords.values()) clearBackdrop(record);
      backdropRecords.clear();
      for (const { material, texture } of materials.values()) {
        material.destroy();
        texture.destroy();
      }
      app?.destroy();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [mesh, bounds]);

  return (
    <section aria-label={t("editor3d.ui.viewport")}>
      {error !== null && <p role="alert" className="editor-panel-error">{t(error)}</p>}
      <div ref={container} className="editor-scene">
        <canvas ref={canvas} className={`block h-full w-full touch-none ${placing ? "cursor-crosshair" : ""}`}
          aria-label={t("editor3d.ui.viewport")} />
        <div className="editor-scene-top">
          <div className="editor-scene-tools">
            <Slider label={t("editor3d.ui.ceiling")} value={ceiling} min={min} max={max}
              displayValue={t("editor3d.ui.ceilingMeters", { height: format(ceiling, 2) })}
              disabled={!result} onChange={(value) => setCeilingOffset(value - floorZ)} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost"><Layers aria-hidden="true" />{t("editor3d.ui.layers")}</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {((props.backdrop?.length ?? 0) > 0 ? [...editorLayers, ...backdropLayers] : editorLayers).map(({ key, label }) => {
                  const visible = !hidden.has(key);
                  const EyeIcon = visible ? Eye : EyeOff;
                  return <DropdownMenuCheckboxItem key={key} checked={visible} onCheckedChange={() => props.onToggleLayer(key)}>
                    <EyeIcon aria-hidden="true" />{t(label)}
                  </DropdownMenuCheckboxItem>;
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {props.hint && <p className="editor-tool-hint" role="status">{props.hint}</p>}
        </div>
        <div className="pointer-events-none absolute inset-x-2 bottom-2 flex flex-col items-start gap-1">
          {helpOpen && <p className="rounded-md border border-border bg-background/90 px-2 py-1 text-xs">
            {t("editor3d.cameraHelp")}
          </p>}
          <Button type="button" size="sm" variant="outline" className="pointer-events-auto"
            aria-expanded={helpOpen} onClick={toggleHelp}>
            {t("editor3d.cameraHelpToggle")}
          </Button>
        </div>
      </div>
    </section>
  );
}
