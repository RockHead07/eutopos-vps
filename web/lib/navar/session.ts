// Sesi navigasi AR WebXR (PlayCanvas): lokalisasi VPS, penjaga, chevron, dan pin menuju satu tujuan.
// Port dari spike web/spike-webxr/spike.js v7 (teruji lapangan 5 Des 2026); perilaku dan angka sama, hanya tujuan
// menjadi parameter dan HUD dilaporkan lewat callback. Hanya dimuat di browser (import dinamis dari halaman).
import * as pc from "playcanvas";
import {
  captureSize, framebufferPixelRatio, LOCALIZE_TIMEOUT_MS, meanLuma, nextLowInlierStreak, requestFailureStatus,
  screenLogDue, isFullyCovered, isTrackingJump, laplacianVariance, motionAllowsCapture, motionSpeeds, scaleIntrinsics,
  finishCapture, nextCaptureAfterTrackingJump, type PoseSample, type Speeds,
} from "@/lib/navcore/capture";
import {
  applyAlignment, blendAlignment, cameraGapM, shiftAlignment, yawDiffDeg, colmapForwardG, gToXr, headingDeg, intrinsicsFromProjection, solveYawTranslation,
  unityAlignmentToXr, xrPoseToUnity, xrForward, xrToG, type Alignment, type Intrinsics, type Quat, type Vec2, type Vec3,
} from "@/lib/navcore/frame";
import {
  correctionIntervalMs, QUALITY, createJumpGuard, exceedsDeadband, FAST_INTERVAL_MS, fixQuality, strongestFrameAgrees,
  type GuardResult, type JumpGuard, type Quality,
} from "@/lib/navcore/guard";
import { createHeightRef, type HeightRef } from "@/lib/navcore/heightRef";
import { POI_PIN } from "@/lib/navcore/poi";
import { gateAfterQuality, gateNote, hintAreaId, memberOf, type FixOrigin } from "@/lib/navcore/floorGate";
import { floorFields, nextFloorCheck, startFloorCheck, settledFloorCheck, suggestedFloor, type FloorEvent } from "@/lib/navcore/floorCheck";
import { memberPoseToXr, type NavModel, type NavTarget } from "@/lib/navcore/navModel";
import { floorsConnected, planItinerary, type RideLeg } from "@/lib/navcore/itinerary";
import {
  DEFAULT_EYE_M, leftStop, placeOnFloor, reachedStop, startTrackingWatch, watchTracking, type TrackingWatch,
} from "@/lib/navcore/transfer";
import {
  appendPath3, markStairsBroken, remainingStairPoints, resumeStairs, stairPath, startStairs, stepStairs,
  type StairPath, type StairState,
} from "@/lib/navcore/stairs";
import { planRoute, type Route, type WalkGrid } from "@/lib/navcore/route";
import { parseRouteStyle, resolveStyleName, styleAssetUrl } from "@/lib/navcore/routeStyle";
import { createChevronLayer, type ChevronLayer } from "./chevrons";
import { createDepthOcclusion } from "./depthOcclusion";
import { sameViewHint } from "@/lib/navcore/logview";
import { isReadableDepthFormat, occlusionStatus, shouldRetryWithoutDepth, type DepthInfo } from "@/lib/navcore/depth";
import { parseEocc } from "@/lib/navcore/occluder";
import { createWorkTimer, HITCH_FRAME_MS } from "@/lib/navcore/hitch";
import { createMinimap, type MinimapView } from "./minimap";
import { createOcclusion } from "./occlusion";
import { createPoiPin, type PoiPinView } from "./poiPin";

const MULTI_FRAMES = 3;
const MULTI_GAP_MS = 300;
const JPEG_QUALITY = 0.8;
// Koreksi pin dihaluskan, bukan meloncat (pola native: 0,3 sampai 0,5 s).
const BLEND_MS = 400;
// Rute dihitung ulang tiap pengguna bergeser 1 m (native); tampilan chevron dari gaya rute (lihat chevrons.ts).
const REPLAN_M = 1;
const ARRIVED_M = 1;
const HUD_INTERVAL_MS = 500;
const MINIMAP_INTERVAL_MS = 200;
// Kajian cahaya 6 Des: frame gelap terlalu sedikit untuk gerbang cahaya (frame luma 32 masih bisa 378 inlier), jadi
// tanpa gerbang; setelah 3 fix berturut-turut dijawab server dengan inlier di bawah ambang, HUD memberi petunjuk.
const LOW_LIGHT_STREAK = 3;

export type NavPhase = "checking" | "unsupported" | "ready" | "starting" | "active" | "error";
export type TransferStage = "ask" | "text" | "arrows" | "lost";
export type NavState = {
  phase: NavPhase;
  floorId: string;
  waitingForFloor: boolean;
  via: { name: string; kind: "stairs" | "elevator"; toFloorId: string } | null;
  transfer: {
    name: string;
    kind: "stairs" | "elevator";
    fromFloorId: string;
    toFloorId: string;
    up: boolean;
    stage: TransferStage;
  } | null;
  suggestedFloorId: string | null;
  note: string;
  inliers: string | null;
  latencyMs: number | null;
  fps: number | null;
  distanceM: number | null;
  arrived: boolean;
  logEntries: number;
  /** Status oklusi kedalaman kamera: memeriksa, aktif, tidak didukung, dimatikan (seperti HUD native). */
  occlusion: string;
  occluderTriangles: number | null;
};

type LogEntry = Record<string, unknown>;
type PoseXr = { position: Vec3; rotation: Quat; forward: Vec3 };
type Captured = {
  jpeg: Blob; width: number; height: number; sourceWidth: number; sourceHeight: number; intrinsics: Intrinsics;
  poseXr: PoseXr; sharpness: number; luma: number; readMs: number; speeds?: Speeds | null; epoch?: number; capturedAt?: number;
};
type ViewerPose = PoseSample & { emulated: boolean };
type Markers = {
  root: pc.Entity; chevrons: ChevronLayer; pin: PoiPinView;
  nav: { grid: WalkGrid; goal: Vec2; floor: number; route: Route | null; planAt: Vec2 | null } | null;
};
type Run = {
  abort: AbortController; nextCapture: number; lastCaptureMs: number | null; busy: boolean;
  pendingJumpCaptureMs: number | null;
  fps: number | null; fpsStart: number | null; frames: number; batch: Captured[];
  guard: JumpGuard; shown: Alignment | null; blend: { from: Alignment; to: Alignment; start: number } | null;
  lastPose: ViewerPose | null; speeds: Speeds | null; motionSkips: number; heights: HeightRef; epoch: number;
  emulated: boolean; breaks: number; intervalMs: number; worstFrameMs: number; slowFrames: number;
  lastApply: string | null; lastFrameMs: number | null; lastHudMs: number; lowInlierStreak: number;
};
type MultiFrame = { status?: string; inliers?: number; pose_building?: { position: Vec3; rotation_xyzw: Quat } | null };
type VpsResult = {
  map_set_revision?: string; candidates?: unknown; other_area_id?: string | null;
  status?: string; reason?: string | null; inliers?: number; area_id?: string | null; map_version?: number | null;
  t_s?: unknown; inlier_ratio?: number; reprojection_error_px_median?: number; ambiguous?: boolean;
  prior_used?: boolean; outside_prior?: boolean; pose_building?: { position: Vec3; rotation_xyzw: Quat } | null;
  frames_agreeing?: number; view_spread_deg?: number; view_diverse?: boolean; frames?: MultiFrame[];
  alignment?: { yaw_deg: number; translation: Vec3 } | null;
};

// PlayCanvas 2.23.3 belum menyediakan getter untuk XRView mentah dan ruang referensi; dibaca lewat bidang privat.
// Raw camera access belum ada di @types/webxr: XRCamera dan XRWebGLBinding.getCameraImage dideklarasikan di sini.
type XrCameraImage = { width: number; height: number };
type XrViewInternal = { _xrView?: XRView & { camera?: XrCameraImage } };
type CameraBinding = { getCameraImage(camera: XrCameraImage): WebGLTexture | null };
type XrInternal = { _referenceSpace: XRReferenceSpace | null };

function material(r: number, g: number, b: number): pc.StandardMaterial {
  const value = new pc.StandardMaterial();
  value.useLighting = false;
  value.diffuse = new pc.Color(0, 0, 0);
  value.emissive = new pc.Color(r, g, b);
  value.cull = pc.CULLFACE_NONE;
  value.update();
  return value;
}

function createMarkers(app: pc.Application, onLog: (status: string) => void): Markers {
  const root = new pc.Entity("Kerangka gedung");
  const chevrons = createChevronLayer(app, root, onLog);
  // Pin 3D Map Pointer native (jatuh ke bola oranye bila model gagal dimuat).
  const pin = createPoiPin(app, root, onLog);
  app.root.addChild(root);
  return { root, chevrons, pin, nav: null };
}

function hideChevrons(markers: Markers) {
  markers.chevrons.hide();
}

// Akar penanda = kebalikan penyelarasan (gedung bersumbu XR -> ruang sesi XR).
function setRootAlignment(root: pc.Entity, alignment: Alignment) {
  const inverse: Alignment = { yawDeg: -alignment.yawDeg, translation: [0, 0, 0] };
  const [tx, ty, tz] = alignment.translation;
  root.setPosition(...applyAlignment(inverse, [-tx, -ty, -tz]));
  root.setEulerAngles(0, inverse.yawDeg, 0);
}

function cameraPos(camera: pc.Entity): Vec3 {
  const p = camera.getPosition();
  return [p.x, p.y, p.z];
}

function cameraG(camera: pc.Entity, alignment: Alignment): Vec2 {
  const [x, y] = xrToG(applyAlignment(alignment, cameraPos(camera)));
  return [x, y];
}

// Diagnosis frame: variansi Laplacian dan luma rata-rata pada abu-abu yang diambil tiap piksel ke-2.
function frameStatsOf(rgba: Uint8Array, width: number, height: number): { sharpness: number; luma: number } {
  const w = Math.floor(width / 2), h = Math.floor(height / 2);
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * 2 * width + x * 2) * 4;
    gray[y * w + x] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return { sharpness: Math.round(laplacianVariance(gray, w, h)), luma: Math.round(meanLuma(gray)) };
}

function distance3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export type NavSession = {
  start(): void;
  /** Pratinjau 3D tanpa AR (desktop): kamera virtual setinggi mata di titik `from`, menghadap tujuan. */
  preview(from: NavTarget): void;
  end(): void;
  downloadLog(filename?: string): void;
  /** Panel debug (setara DebugPanel.cs native). */
  setDepthOcclusion(on: boolean): void;
  setDepthView(on: boolean): void;
  setOccluderView(on: boolean): void;
  /** Catat galat posisi aplikasi terhadap titik bernama tempat pengguna berdiri; mengembalikan pesan untuk panel. */
  markGroundTruth(point: NavTarget): string;
  setFloor(floorId: string): void;
  keepFloor(): void;
  stayOnFloor(): void;
  rideWithArrows(): void;
  rideWithoutArrows(): void;
  walk(): void;
  /** Entri log sesi sejauh ini (sama dengan isi "Unduh log"), untuk panel log ala terminal. */
  readLog(): readonly Record<string, unknown>[];
  destroy(): void;
};

export function createNavSession(opts: {
  canvas: HTMLCanvasElement;
  overlay: HTMLElement;
  model: NavModel;
  floorId: string;
  target: NavTarget;
  onState: (state: NavState) => void;
  /** Kanvas minimap di HUD (opsional), digambar 5 kali per detik seperti native. */
  minimap?: HTMLCanvasElement | null;
}): NavSession {
  const { canvas, overlay, model, target, onState } = opts;
  const mapSet = model.version === 2;
  let active = model.floors.find(f => f.floorId === opts.floorId)!;
  let lastAreaId: string | null = null;
  let floorCheck = startFloorCheck();
  const work = createWorkTimer(() => performance.now());
  const log: LogEntry[] = [];
  const waiting = () => active.floorId !== target.floorId &&
    !floorsConnected(model.connectors, active.floorId, target.floorId);
  let ride: RideLeg | null = null;
  let remainingAfterWalk = 0;
  type ArrowCrossing = {
    path: StairPath;
    stairs: StairState;
    baseAlignment: Alignment;
    eyeM: number;
    lastFootM: Vec3 | null;
    paused: boolean;
    targetOffsetZ: number;
    tailPoints: Vec3[];
  };
  type Crossing = {
    ride: RideLeg;
    start: number;
    tracked: boolean;
    refSpaceReset: boolean;
    watch: TrackingWatch;
    stage: TransferStage;
    guidance: "panah" | "teks";
    landingCorrectionM: number;
    arrows: ArrowCrossing | null;
  };
  let crossing: Crossing | null = null;
  let waitLeaveStop: string | null = null;
  let placed: Alignment | null = null;
  let previewing = false;
  let previewWalkPaused = false;
  let walking: Vec3[] = [];
  const state: NavState = {
    phase: "checking", note: "", inliers: null, latencyMs: null, fps: null, distanceM: null, arrived: false, logEntries: 0,
    occlusion: "memeriksa", occluderTriangles: null,
    floorId: active.floorId, waitingForFloor: waiting(), via: null, transfer: null, suggestedFloorId: null,
  };
  const emit = (patch: Partial<NavState>) => {
    Object.assign(state, patch, { logEntries: log.length });
    onState({ ...state });
  };
  const note = (text: string) => emit({ note: text });
  // Tiap entri baru memberi tahu halaman (panel log ala terminal memakai hitungan logEntries sebagai pemicu).
  const record = (entry: LogEntry) => {
    log.push(entry);
    emit({});
  };

  if (mapSet && model.issues.length) {
    record({ time: new Date().toISOString(), mode: "mapset", status: `${model.issues.length} masalah`, issues: model.issues });
  }

  const app = new pc.Application(canvas, { graphicsDeviceOptions: { alpha: true } });
  // ?fb=css atau ?fb=2.5 membantu membandingkan resolusi terhadap rasio bawaan 2.
  app.graphicsDevice.maxPixelRatio = framebufferPixelRatio(
    new URLSearchParams(window.location.search).get("fb"), window.devicePixelRatio || 1,
  );
  app.setCanvasFillMode(pc.FILLMODE_NONE);
  app.setCanvasResolution(pc.RESOLUTION_AUTO);
  const camera = new pc.Entity("Kamera");
  camera.addComponent("camera", { clearColor: new pc.Color(0, 0, 0, 0), nearClip: 0.05, farClip: 100 });
  app.root.addChild(camera);
  // Model pin dari glTF memakai material bercahaya: beri cahaya arah dan ambien supaya tidak tampil hitam.
  app.scene.ambientLight = new pc.Color(0.55, 0.55, 0.55);
  const light = new pc.Entity("Cahaya");
  light.addComponent("light", { type: "directional", intensity: 0.9, castShadows: false });
  light.setEulerAngles(50, 30, 0);
  app.root.addChild(light);
  const markers = createMarkers(app, (status) => record({ time: new Date().toISOString(), mode: "aset", status }));
  // Gaya rute (route-style.json): ?routeStyle= untuk membandingkan saat pengembangan, selain itu nama saat build.
  const styleName = resolveStyleName(process.env.NEXT_PUBLIC_ROUTE_STYLE, new URLSearchParams(window.location.search).get("routeStyle"));
  void fetch(styleAssetUrl(styleName, "route-style.json"))
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`http_${response.status}`))))
    .then((raw: unknown) => {
      if (destroyed) return;
      const { style, warnings } = parseRouteStyle(raw);
      record({ time: new Date().toISOString(), mode: "gaya", status: styleName, warnings });
      markers.chevrons.applyStyle(style.chevron, style.chevron.image ? styleAssetUrl(styleName, style.chevron.image) : null);
    })
    .catch((error: Error) => {
      record({ time: new Date().toISOString(), mode: "gaya", status: `bawaan (${styleName}: ${error.message})` });
    });
  // Oklusi mesh penghalang (?occluder=debug menampilkan mesh, ?occluder=off mematikan untuk uji banding).
  const occluderMode = new URLSearchParams(window.location.search).get("occluder");
  const occlusion = createOcclusion(app, camera, markers.root, occluderMode === "debug");
  // Oklusi kedalaman kamera memakai layer yang sama (sebelum dunia). Status ditetapkan sekali saat sesi mulai.
  const depth = createDepthOcclusion(app, occlusion.layer);
  let depthInfo: DepthInfo = null;
  let depthUserEnabled = true;
  // Diminta sampai terbukti merusak camera-access di perangkat ini; sesudahnya sesi dimulai tanpa kedalaman.
  // ?depth=off: sesi tanpa depth-sensing, untuk membandingkan ketajaman layar dengan dan tanpa kedalaman.
  let requestDepth = new URLSearchParams(window.location.search).get("depth") !== "off";
  let screenLoggedFor: Run | null = null;
  let screenFrames = 0;
  let retryAfterEnd = false;
  const refreshOcclusion = () => {
    const status = occlusionStatus(depthInfo, depthUserEnabled, requestDepth);
    depth.setEnabled(status === "aktif");
    emit({ occlusion: status });
  };
  const requested = new Set<string>();
  const triangles = new Map<string, number>();
  let visible = new Set<string>();
  let minimap: MinimapView | null = null;

  function countTriangles() {
    let total = 0;
    for (const key of visible) total += triangles.get(key) ?? 0;
    emit({ occluderTriangles: total });
  }

  function loadFloor() {
    const canvas = opts.minimap;
    const grid = active.grid;
    minimap = null;
    if (canvas && grid) {
      // Minimap menandai tujuan lewat nama. Gunakan key agar dua tujuan senama tidak ikut disorot.
      minimap = mapSet
        ? createMinimap(canvas, { ...grid, targets: active.targets.map(t => ({ ...t, name: t.key })) }, new Set([target.key]))
        : createMinimap(canvas, grid, new Set([target.name]));
      minimap.draw(null, null, null);
    } else if (canvas) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (occluderMode === "off") return;
    const members = model.members.filter(m => m.floorId === active.floorId && m.occluderUrl);
    visible = new Set(state.waitingForFloor ? [] : members.map(m => m.areaId ?? "v1"));
    occlusion.setVisible(visible);
    if (mapSet) countTriangles();
    for (const member of members) {
      const key = member.areaId ?? "v1";
      if (requested.has(key)) continue;
      requested.add(key);
      void fetch(member.occluderUrl!)
        .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(`http_${response.status}`))))
        .then((data) => {
          if (destroyed) return;
          const mesh = work.measure("penghalang", () => {
            const mesh = parseEocc(data);
            occlusion.add(key, mesh, memberPoseToXr(member.pose));
            return mesh;
          });
          triangles.set(key, mesh.indices.length / 3);
          record({ time: new Date().toISOString(), mode: "penghalang", status: "dimuat", triangles: mesh.indices.length / 3 });
          countTriangles();
        })
        .catch((error: Error) => {
          if (!destroyed) record({ time: new Date().toISOString(), mode: "penghalang", status: `tanpa oklusi (${error.message})` });
        });
    }
  }
  let lastMinimapMs = 0;
  const xr = app.xr!;
  const gl = (app.graphicsDevice as pc.WebglGraphicsDevice).gl as WebGL2RenderingContext;
  const small = document.createElement("canvas");
  const smallContext = small.getContext("2d")!;
  let readFramebuffer: WebGLFramebuffer | null = null;
  let scaledFramebuffer: WebGLFramebuffer | null = null;
  let scaledRenderbuffer: WebGLRenderbuffer | null = null;
  let scaledSize = "";
  let ready = false;
  let lastFrame: XRFrame | null = null;
  let session: Run | null = null;
  let destroyed = false;
  loadFloor();

  const referenceSpace = () => (xr as unknown as XrInternal)._referenceSpace;

  // Perkecil tekstur kamera di GPU (blit LINEAR, faktor sekitar 1,9 sehingga mendekati rata-rata kotak) sekaligus
  // membalik baris (tekstur Chromium ber-origin kiri bawah), lalu baca hanya gambar kecil itu.
  function readCameraScaled(source: WebGLTexture, width: number, height: number, outW: number, outH: number): Uint8Array {
    if (typeof gl.blitFramebuffer !== "function") throw new Error("WebGL2 diperlukan untuk memperkecil frame kamera.");
    const pixels = new Uint8Array(outW * outH * 4);
    const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const prevDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    const prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    const prevRenderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    readFramebuffer ??= gl.createFramebuffer();
    scaledFramebuffer ??= gl.createFramebuffer();
    scaledRenderbuffer ??= gl.createRenderbuffer();
    if (!readFramebuffer || !scaledFramebuffer || !scaledRenderbuffer) throw new Error("Framebuffer kamera tidak tersedia.");
    try {
      if (scaledSize !== `${outW}x${outH}`) {
        gl.bindRenderbuffer(gl.RENDERBUFFER, scaledRenderbuffer);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, outW, outH);
        scaledSize = `${outW}x${outH}`;
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, source, 0);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scaledFramebuffer);
      gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, scaledRenderbuffer);
      if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE ||
          gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error("Framebuffer kamera belum lengkap.");
      }
      if (scissor) gl.disable(gl.SCISSOR_TEST);
      // Tujuan dibalik (y0 = outH, y1 = 0): baris pertama hasil readPixels menjadi baris atas gambar.
      gl.blitFramebuffer(0, 0, width, height, 0, outH, outW, 0, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scaledFramebuffer);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.readPixels(0, 0, outW, outH, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    } finally {
      if (scissor) gl.enable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevDraw);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack);
      gl.bindRenderbuffer(gl.RENDERBUFFER, prevRenderbuffer);
    }
    return pixels;
  }

  // Pose viewer frame XR saat ini; emulatedPosition true berarti WebXR hanya menebak posisi (tracking hilang).
  function currentPose(): ViewerPose | null {
    const space = referenceSpace();
    const viewer = space ? lastFrame?.getViewerPose(space) : null;
    if (!viewer) return null;
    const { position: p, orientation: q } = viewer.transform;
    return {
      timeMs: performance.now(), position: [p.x, p.y, p.z], rotation: [q.x, q.y, q.z, q.w], emulated: !!viewer.emulatedPosition,
    };
  }

  async function captureFrame(): Promise<Captured | null> {
    const view = xr.views.get(pc.XREYE_NONE) as unknown as XrViewInternal | null;
    const xrView = view?._xrView;
    const cameraImage = xrView?.camera;
    if (!xrView || !cameraImage) return null;
    const { width, height } = cameraImage;
    if (width <= 0 || height <= 0) return null;
    // Baca tekstur kamera Chromium langsung (pola MultiSet). Salinan PlayCanvas (view.textureColor) tetap
    // berukuran viewport CSS, sehingga frame penuh hanya terisi pojok kiri atas.
    const binding = (xr as unknown as { graphicsBinding?: CameraBinding }).graphicsBinding;
    const source = binding?.getCameraImage(cameraImage);
    if (!source) return null;
    const { position, orientation } = xrView.transform;
    const rotation: Quat = [orientation.x, orientation.y, orientation.z, orientation.w];
    const ahead = new pc.Quat(...rotation).transformVector(pc.Vec3.FORWARD);
    const poseXr: PoseXr = {
      position: [position.x, position.y, position.z], rotation, forward: [ahead.x, ahead.y, ahead.z],
    };
    const intrinsics = intrinsicsFromProjection(xrView.projectionMatrix, width, height);
    const size = captureSize(width, height);
    const readStart = performance.now();
    const pixels = work.measure("readback", () => readCameraScaled(source, width, height, size.width, size.height));
    const readMs = performance.now() - readStart;
    if (!isFullyCovered(pixels, size.width, size.height)) throw new Error("Readback kamera terpotong (alfa 0 di pojok frame).");
    const { sharpness, luma } = work.measure("statistik_frame", () => frameStatsOf(pixels, size.width, size.height));
    if (small.width !== size.width || small.height !== size.height) {
      small.width = size.width;
      small.height = size.height;
    }
    smallContext.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), size.width, size.height), 0, 0);
    const jpeg = await new Promise<Blob | null>((resolve) => small.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!jpeg) throw new Error("JPEG kamera gagal dibuat.");
    return {
      jpeg, width: size.width, height: size.height, sourceWidth: width, sourceHeight: height,
      intrinsics: scaleIntrinsics(intrinsics, size.scale), poseXr, sharpness, luma, readMs,
    };
  }

  function placeMarkers(alignment: Alignment, areaId: string | null, mapVersion: number | null): string {
    const { pin } = markers;
    pin.hide();
    const { grid, floorZ } = active;
    const v1 = model.members[0];
    if ((!mapSet && (v1.areaId !== areaId || v1.mapVersion !== mapVersion)) || !Number.isFinite(floorZ)) {
      markers.nav = null;
      hideChevrons(markers);
      return "Navgraph dan tinggi lantai belum tersedia untuk versi peta ini.";
    }
    const floor = floorZ as number;
    const user = cameraG(camera, alignment);
    let goal: Vec2 = [target.x, target.y];
    let route: Route | null = null;
    const across = active.floorId !== target.floorId;
    if (grid && model.connectors.length) {
      const current = markers.nav;
      // Pertahankan pilihan penghubung ketika koreksi VPS hanya mengubah posisi awal.
      if (current) {
        goal = current.goal;
        route = planRoute(grid, user, goal);
      }
      if (!route) {
        const trip = planItinerary(model.floors, model.connectors, { floorId: active.floorId, point: user },
          { floorId: target.floorId, point: [target.x, target.y] });
        const first = trip?.legs[0], next = trip?.legs[1];
        ride = next?.kind === "ride" ? next : null;
        remainingAfterWalk = trip?.legs.slice(1).reduce((sum, leg) => sum + leg.lengthM, 0) ?? 0;
        if (first?.kind === "walk") {
          route = first;
          goal = first.points[first.points.length - 1];
        } else goal = [target.x, target.y];
        emit({ via: ride ? { name: ride.connector.name, kind: ride.connector.kind, toFloorId: ride.toFloorId } : null });
      }
    } else if (grid && !across) route = planRoute(grid, user, goal);
    if (across && !route) {
      markers.nav = null;
      hideChevrons(markers);
      emit({ waitingForFloor: true, via: null, distanceM: null });
      loadFloor();
      return "";
    }
    const name = ride?.connector.name ?? target.name;
    pin.place(gToXr([...goal, floor + POI_PIN.tipHeightM]), name);
    occlusion.setEnabled(true);
    if (!grid) return "Lokalisasi diterima. Grid walkable rusak, hanya pin yang tampil.";
    // Rute yang gagal juga mencatat posisinya, supaya dicari lagi tiap 1 m dan bukan tiap frame.
    markers.nav = { grid, goal, floor, route, planAt: route ? route.points[0] : user };
    if (!route) {
      hideChevrons(markers);
      return `Lokalisasi diterima. Rute ke ${target.name} tidak ditemukan di grid walkable.`;
    }
    const distanceM = route.lengthM + remainingAfterWalk;
    if (model.connectors.length && !state.arrived) emit({ distanceM });
    return `Lokalisasi diterima. Rute ${distanceM.toFixed(1)} m ke ${target.name}.`;
  }

  function transferOf(trip: Crossing): NonNullable<NavState["transfer"]> {
    const { connector, fromFloorId, toFloorId, up } = trip.ride;
    return { name: connector.name, kind: connector.kind, fromFloorId, toFloorId, up, stage: trip.stage };
  }

  function enterTransfer(run: Run, leg: RideLeg, now: number) {
    const askArrows = leg.connector.kind === "stairs" && model.stairGuidance === "arrows";
    const stage: TransferStage = askArrows ? "ask" : "text";
    crossing = {
      ride: leg,
      start: now,
      tracked: true,
      refSpaceReset: false,
      watch: startTrackingWatch(),
      stage,
      guidance: "teks",
      landingCorrectionM: 0,
      arrows: null,
    };
    if (askArrows) {
      if (walking.length) previewWalkPaused = true;
      walking = [];
    }
    run.epoch++;
    run.batch = [];
    run.blend = null;
    markers.pin.hide();
    hideChevrons(markers);
    minimap?.draw(null, null, null);
    occlusion.setEnabled(false);
    emit({ transfer: transferOf(crossing), suggestedFloorId: null, note: "", distanceM: null, arrived: false });
  }

  function enterLost(trip: Crossing) {
    trip.stage = "lost";
    trip.tracked = false;
    trip.arrows = null;
    walking = [];
    previewWalkPaused = false;
    hideChevrons(markers);
    emit({ transfer: transferOf(trip) });
  }

  function nextWalkPoints(leg: RideLeg): Vec3[] {
    const dest = model.floors.find(f => f.floorId === leg.toFloorId);
    const end = leg.path.at(-1);
    if (!dest || !end || !Number.isFinite(dest.floorZ)) return [];
    const trip = planItinerary(
      model.floors,
      model.connectors,
      { floorId: leg.toFloorId, point: [end[0], end[1]] },
      { floorId: target.floorId, point: [target.x, target.y] },
    );
    const first = trip?.legs[0];
    if (first?.kind !== "walk") return [];
    const z = dest.floorZ as number;
    return first.points.map(([x, y]): Vec3 => [x, y, z]);
  }

  function rideWithoutArrows() {
    if (!session || !crossing || crossing.stage !== "ask") return;
    previewWalkPaused = false;
    crossing.stage = "text";
    crossing.guidance = "teks";
    crossing.arrows = null;
    emit({ transfer: transferOf(crossing) });
  }

  function rideWithArrows() {
    const run = session;
    if (!run || !crossing || crossing.stage !== "ask" || !run.shown) return;
    crossing.guidance = "panah";
    if (crossing.refSpaceReset) {
      enterLost(crossing);
      return;
    }
    const leg = crossing.ride;
    const baseAlignment: Alignment = { yawDeg: run.shown.yawDeg, translation: [...run.shown.translation] as Vec3 };
    const eyeM = run.heights.eye() ?? DEFAULT_EYE_M;
    const seedCam = crossing.watch.last ?? cameraPos(camera);
    const seedG = xrToG(applyAlignment(baseAlignment, seedCam));
    const seedFootM: Vec3 = [seedG[0], seedG[1], seedG[2] - eyeM];
    crossing.stage = "arrows";
    crossing.arrows = {
      path: stairPath(leg.path),
      stairs: crossing.tracked ? startStairs() : markStairsBroken(startStairs()),
      baseAlignment,
      eyeM,
      lastFootM: seedFootM,
      paused: crossing.watch.lostAtMs !== null,
      targetOffsetZ: 0,
      tailPoints: nextWalkPoints(leg),
    };
    occlusion.setEnabled(false);
    emit({ transfer: transferOf(crossing) });
    if (previewing && previewWalkPaused) {
      previewWalkPaused = false;
      walking = leg.path.map(([x, y, z]): Vec3 => [x, y, z + DEFAULT_EYE_M]);
    }
  }

  function finishAutoTransfer(run: Run, trip: Crossing, floorId: string, alignment: Alignment, returned: boolean) {
    const floor = model.floors.find(f => f.floorId === floorId);
    if (!floor) return;
    const pose = { position: cameraPos(camera), rotation: cameraRotation() };
    crossing = null;
    active = floor;
    lastAreaId = null;
    floorCheck = settledFloorCheck();
    resetPosition(run);
    waitLeaveStop = returned ? trip.ride.connector.id : null;
    run.lastPose = null;
    run.guard.evaluate({
      proposed: alignment,
      camPosXr: pose.position,
      camYawDeg: headingDeg(xrForward(pose.rotation)),
      inliers: 1,
    });
    run.shown = placed = alignment;
    setRootAlignment(markers.root, alignment);
    emit({
      floorId,
      waitingForFloor: waiting(),
      via: null,
      transfer: null,
      suggestedFloorId: null,
      note: "",
      distanceM: null,
      arrived: false,
      inliers: null,
      latencyMs: null,
    });
    record({
      time: new Date().toISOString(),
      mode: "pindah",
      status: trip.ride.connector.name,
      floorId,
      cara: "otomatis",
      panduan: trip.guidance,
      koreksiBordesM: trip.landingCorrectionM,
      penempatan: "keep",
      durasiS: (performance.now() - trip.start) / 1000,
      putus: trip.watch.losses,
      proposed: alignment,
      pose,
    });
    loadFloor();
    if (state.waitingForFloor) return;
    if (run.shown) {
      note(placeMarkers(run.shown, null, null));
      if (previewing) lookAhead();
      renderTick(run, performance.now(), 0, false);
    }
  }

  // Dipanggil tiap frame: hitung ulang rute bila bergeser 1 m, lalu taruh chevron yang mengalir ke tujuan.
  function updateChevrons(run: Run, alignment: Alignment | null, nowMs: number, dtS: number) {
    const nav = markers.nav;
    if (!nav || !alignment) return;
    const user = cameraG(camera, alignment);
    if (ride) {
      const atStop = reachedStop(xrToG(applyAlignment(alignment, cameraPos(camera))), ride.path[0]);
      if (waitLeaveStop === ride.connector.id) {
        if (!atStop) waitLeaveStop = null;
      } else if (atStop) {
        enterTransfer(run, ride, nowMs);
        return;
      }
    }
    const arrived = !ride && Math.hypot(user[0] - nav.goal[0], user[1] - nav.goal[1]) < ARRIVED_M;
    if (arrived) {
      hideChevrons(markers);
      if (!state.arrived) {
        const d = Math.hypot(user[0] - nav.goal[0], user[1] - nav.goal[1]);
        record({ time: new Date().toISOString(), mode: "tiba", target: target.name, appDistanceM: d });
        emit({ arrived: true, distanceM: 0, note: `Sampai di ${target.name} (${d.toFixed(2)} m menurut aplikasi).` });
      }
      return;
    }
    if (!nav.planAt || Math.hypot(user[0] - nav.planAt[0], user[1] - nav.planAt[1]) > REPLAN_M) {
      nav.route = work.measure("rute_ulang", () => planRoute(nav.grid, user, nav.goal));
      nav.planAt = user;
      if (!nav.route && model.connectors.length) {
        markers.nav = null;
        note(placeMarkers(alignment, lastAreaId, null));
        return;
      }
    }
    if (nowMs - run.lastHudMs >= HUD_INTERVAL_MS) {
      run.lastHudMs = nowMs;
      const remaining = nav.route
        ? remainingAfterWalk + Math.max(0, nav.route.lengthM - Math.hypot(user[0] - nav.route.points[0][0], user[1] - nav.route.points[0][1]))
        : null;
      emit({ distanceM: remaining, arrived: false });
    }
    const route = nav.route;
    if (!route) {
      hideChevrons(markers);
      return;
    }
    const walk3 = route.points.map(([x, y]): Vec3 => [x, y, nav.floor]);
    const line3 = ride && ride.connector.kind === "stairs" && model.stairGuidance === "arrows"
      ? appendPath3(walk3, ride.path)
      : walk3;
    work.measure("chevron", () => markers.chevrons.update(
      line3, nowMs, dtS, applyAlignment(alignment, cameraPos(camera)),
    ));
  }

  function guardSummary(g: GuardResult) {
    return {
      decision: g.decision, trust: g.trust, support: g.support, fixes: g.fixes, challengerSupport: g.challengerSupport,
      required: g.required, jumpM: g.jumpM, yawDiffDeg: g.yawDiffDeg, reason: g.reason, applied: g.applied,
    };
  }

  // Penjaga memutuskan; penanda bergeser halus ke penyelarasan anchor bila keputusan mengubahnya.
  function applyGuard(run: Run, g: GuardResult, areaId: string | null, mapVersion: number | null): string {
    run.lastApply = "ditahan";
    if ((g.decision !== "accepted" && g.decision !== "confirmed") || !g.applied) {
      const why = g.decision === "candidate"
        ? `penantang ${g.challengerSupport}/${g.required}, loncat ${g.jumpM.toFixed(1)} m`
        : (g.reason ?? g.decision);
      return `Koreksi ditahan (${why}). Pin tetap.${sameViewHint(g.reason)}`;
    }
    if (mapSet) {
      lastAreaId = areaId;
      checkFloor({ kind: "fix" });
    }
    // Pin tampil begitu 2 fix kuat sepakat (frame sepakat batch multi ikut dihitung).
    if (g.trust === "provisional" && g.fixes < 2) {
      run.lastApply = "tunggu";
      return "Posisi awal ditemukan, menunggu satu fix lagi untuk konfirmasi.";
    }
    const targetAlignment = g.applied;
    // Zona diam (pola MultiSet): koreksi kecil tidak menggeser konten, jadi gerak konten hanya dari tracking HP.
    if (run.shown && markers.nav && !exceedsDeadband(run.shown, targetAlignment, cameraPos(camera))) {
      run.lastApply = "zona_diam";
      return `Koreksi kecil, konten tidak digeser. [${g.decision}, ${g.trust}, dukungan ${g.support}]`;
    }
    run.lastApply = "geser";
    run.blend = run.shown ? { from: run.shown, to: targetAlignment, start: performance.now() } : null;
    if (!run.shown) {
      run.shown = targetAlignment;
      setRootAlignment(markers.root, targetAlignment);
    }
    const note = work.measure("rute_pertama", () => placeMarkers(targetAlignment, areaId, mapVersion));
    return note ? `${note} [${g.decision}, ${g.trust}, dukungan ${g.support}]` : "";
  }

  // Putus tracking dan pindah lantai sama-sama membatalkan semua frame yang masih diproses.
  function resetPosition(run: Run) {
    placed = null;
    ride = null;
    waitLeaveStop = null;
    remainingAfterWalk = 0;
    previewWalkPaused = false;
    walking = [];
    state.via = null;
    run.epoch++;
    run.guard.reset();
    run.heights.reset();
    run.lowInlierStreak = 0;
    run.shown = null;
    run.blend = null;
    run.batch = [];
    run.intervalMs = FAST_INTERVAL_MS;
    run.nextCapture = 0;
    run.pendingJumpCaptureMs = null;
    hideChevrons(markers);
    markers.nav = null;
    markers.pin.hide();
    occlusion.setEnabled(false);
  }

  function trackingBreak(run: Run, reason: string) {
    if (crossing) {
      crossing.tracked = false;
      if (reason === "reset_ruang_referensi") crossing.refSpaceReset = true;
      run.breaks++;
      record({ time: new Date().toISOString(), mode: "tracking", status: reason, breaks: run.breaks });
      if (reason === "reset_ruang_referensi" && crossing.stage === "arrows") enterLost(crossing);
      return;
    }
    if (state.waitingForFloor) return;
    if (!floorCheck.denied) floorCheck = startFloorCheck();
    resetPosition(run);
    run.breaks++;
    record({ time: new Date().toISOString(), mode: "tracking", status: reason, breaks: run.breaks });
    emit({ suggestedFloorId: null, note: `Tracking berubah (${reason}). Melokalisasi ulang.`, distanceM: null, arrived: false });
  }

  // Tiap putus dan pulih dicatat, supaya uji lapangan memberi tahu seberapa sering dan seberapa jauh posisi bergeser.
  function watchCrossing(run: Run, pose: ViewerPose | null, now: number) {
    if (!crossing) return;
    const { watch, event } = watchTracking(crossing.watch, pose && !pose.emulated ? pose.position : null, now);
    crossing.watch = watch;
    if (event?.kind === "lost") trackingBreak(run, "tracking_hilang");
    else if (event) {
      record({ time: new Date().toISOString(), mode: "tracking", status: "tracking_pulih", putusS: event.lostS, geserM: event.movedM });
    }
  }

  function resumeHere(run: Run, relocalize: boolean) {
    crossing = null;
    previewWalkPaused = false;
    walking = [];
    if (relocalize) {
      resetPosition(run);
      lastAreaId = null;
      floorCheck = startFloorCheck();
      record({ time: new Date().toISOString(), mode: "lantai", status: active.label, floorId: active.floorId });
    }
    run.nextCapture = 0;
    emit({ transfer: null, distanceM: null, suggestedFloorId: null, note: "" });
    if (run.shown) note(placeMarkers(run.shown, lastAreaId, null));
  }

  function setFloor(floorId: string) {
    const floor = model.floors.find(f => f.floorId === floorId);
    if (!floor || floor === active) return;
    const run = session;
    const trip = crossing;
    const leg = trip?.ride;
    const stop = leg?.path.at(-1);
    const destination = leg?.toFloorId === floorId;
    const before = run?.shown;
    const eyeM = run?.heights.eye() ?? DEFAULT_EYE_M;
    const pose = { position: cameraPos(camera), rotation: cameraRotation() };
    const placement = before && destination && stop && trip ? placeOnFloor({
      user: xrToG(applyAlignment(before, pose.position)), stop, eyeM, tracked: trip.tracked, ride: trip.ride.connector.kind,
    }) : { kind: "reset" as const };
    const alignment = before && placement.kind !== "reset" ? shiftAlignment(before, placement.shiftM) : null;
    crossing = null;
    active = floor;
    lastAreaId = null;
    floorCheck = alignment ? settledFloorCheck() : startFloorCheck();
    if (run) {
      resetPosition(run);
      run.lastPose = null;
      if (alignment) {
        run.guard.evaluate({ proposed: alignment, camPosXr: pose.position,
          camYawDeg: headingDeg(xrForward(pose.rotation)), inliers: 1 });
        run.shown = placed = alignment;
        setRootAlignment(markers.root, alignment);
      }
    }
    emit({ floorId, waitingForFloor: waiting(), via: null, transfer: null, suggestedFloorId: null,
      note: "", distanceM: null, arrived: false, inliers: null, latencyMs: null });
    if (run && trip) {
      record({ time: new Date().toISOString(), mode: "pindah", status: trip.ride.connector.name, floorId,
        cara: "tombol", panduan: trip.guidance, koreksiBordesM: trip.landingCorrectionM,
        penempatan: placement.kind, durasiS: (performance.now() - trip.start) / 1000, putus: trip.watch.losses,
        proposed: alignment, pose });
    } else if (run) record({ time: new Date().toISOString(), mode: "lantai", status: floor.label, floorId });
    loadFloor();
    if (!run || state.waitingForFloor) return;
    if (previewing && destination && stop && !alignment) {
      camera.setPosition(...gToXr([stop[0], stop[1], stop[2] + DEFAULT_EYE_M]));
      run.shown = { yawDeg: 0, translation: [0, 0, 0] };
      setRootAlignment(markers.root, run.shown);
    }
    if (run.shown) {
      note(placeMarkers(run.shown, null, null));
      if (previewing) lookAhead();
      renderTick(run, performance.now(), 0, false);
    }
  }

  function cameraRotation(): Quat {
    const q = camera.getRotation();
    return [q.x, q.y, q.z, q.w];
  }

  function logPlacement(entry: LogEntry, g: GuardResult, position: Vec3) {
    if (!placed || !g.applied || (g.decision !== "accepted" && g.decision !== "confirmed")) return;
    entry.geserSetelahPindahM = cameraGapM(placed, g.applied, position);
    entry.putarSetelahPindahDeg = yawDiffDeg(placed.yawDeg, g.applied.yawDeg);
    placed = null;
  }

  function originOf(result: VpsResult): FixOrigin {
    return { areaId: result.area_id ?? null, mapVersion: result.map_version ?? null, mapSetRevision: result.map_set_revision ?? null };
  }

  function checkFloor(event: FloorEvent) {
    floorCheck = nextFloorCheck(floorCheck, event);
    const id = suggestedFloor(floorCheck);
    if (id !== state.suggestedFloorId) emit({ suggestedFloorId: id });
  }

  function rejectedByFloor(run: Run, entry: LogEntry, result: VpsResult, qualityOk: boolean): boolean {
    const gate = gateAfterQuality(model, active.floorId, originOf(result), qualityOk);
    if (gate && !gate.ok && gate.reason === "lantai_lain") {
      checkFloor({ kind: "other", floorId: gate.member?.floorId ?? null });
    } else if (!gate && result.reason === "other_floor") {
      const member = model.members.find(m => m.areaId === result.other_area_id);
      checkFloor({ kind: "other", floorId: member?.floorId ?? null });
      run.intervalMs = FAST_INTERVAL_MS;
      note("Foto ini lebih cocok ke lantai lain. Arahkan HP pelan ke sekeliling.");
      return true;
    } else if (result.status === "ok") {
      checkFloor({ kind: "answer" });
    }
    if (!gate || gate.ok) return false;
    entry.gate = gate.reason;
    run.intervalMs = FAST_INTERVAL_MS;
    note(gateNote(gate, model));
    return true;
  }

  // Tinggi kamera VPS di atas lantai dipakai untuk menyaring fix yang salah (QUALITY di navcore/guard).
  function qualityOf(run: Run, inliers: number | null, result: VpsResult): Quality & { heightM: number | null; referenceM: number | null } {
    const poseBuilding = result.pose_building;
    const floorZ = mapSet ? memberOf(model, originOf(result))?.floorZ : active.floorZ;
    const heightM = typeof floorZ === "number" && Number.isFinite(floorZ) && poseBuilding?.position
      ? poseBuilding.position[2] - floorZ : null;
    if (heightM === null) return { ...fixQuality({ inliers, cameraHeightM: 1.5 }), heightM, referenceM: null };
    const reference = run.heights.reference();
    return { ...fixQuality({ inliers, cameraHeightM: heightM, referenceHeightM: reference }), heightM, referenceM: reference };
  }

  function rememberHeight(run: Run, g: GuardResult, quality: { heightM: number | null }) {
    if ((g.decision !== "accepted" && g.decision !== "confirmed") || quality.heightM === null) return;
    run.heights.accept(quality.heightM);
  }

  function takeFrameStats(run: Run) {
    const stats = { worstFrameMs: Math.round(run.worstFrameMs), slowFrames: run.slowFrames };
    run.worstFrameMs = 0;
    run.slowFrames = 0;
    return stats;
  }

  // Dibatalkan saat sesi berakhir atau batas waktu habis (jaringan macet), mana yang lebih dulu.
  async function postForm(url: string, form: FormData, run: Run, timeout: AbortSignal, entry: LogEntry): Promise<VpsResult> {
    if (mapSet) {
      const hint = hintAreaId(model, active.floorId, lastAreaId);
      if (hint !== null) form.append("hint_area_id", hint);
      for (const [key, value] of floorFields(model, active.floorId, floorCheck)) form.append(key, value);
      Object.assign(entry, { compareFloors: form.has("compare_floors"), otherAreaId: null,
        hint, areaId: null, mapVersion: null, mapSetRevision: null, candidates: null });
    }
    const response = await fetch(mapSet ? "/v2" + url : url, { method: "POST", body: form, signal: AbortSignal.any([run.abort.signal, timeout]) });
    const result: VpsResult = response.ok ? await response.json() : { status: `http_${response.status}` };
    if (mapSet) Object.assign(entry, originOf(result), { otherAreaId: result.other_area_id ?? null, candidates: result.candidates ?? null, reason: result.reason ?? null });
    return result;
  }

  function noteLowInliers(run: Run, status: string, inliers: number | null) {
    run.lowInlierStreak = nextLowInlierStreak(run.lowInlierStreak, status, inliers, QUALITY.minInliers);
    if (run.lowInlierStreak >= LOW_LIGHT_STREAK) {
      if (mapSet) checkFloor({ kind: "low_streak" });
      note("Inlier rendah berturut-turut. Arahkan HP ke area yang lebih terang dan bertekstur.");
    }
  }

  function failureNote(status: string): string {
    return status === "batas_waktu" ? "Server tidak menjawab dalam batas waktu. Mencoba frame baru." : "Permintaan lokalisasi gagal.";
  }

  async function localizeMulti(run: Run, batch: Captured[]) {
    const entry: LogEntry = {
      time: new Date().toISOString(), mode: "multi", width: batch[0].width, height: batch[0].height,
      sharpness: batch.map((f) => f.sharpness), luma: batch.map((f) => f.luma), status: null, inliers: null, latencyMs: null, accepted: false, fps: run.fps,
      poses: batch.map((f) => ({ position: f.poseXr.position, rotation: f.poseXr.rotation })),
      speeds: batch.map((f) => f.speeds), motionSkips: run.motionSkips,
      readMs: batch.map((f) => Math.round(f.readMs)), ...takeFrameStats(run), target: target.name,
    };
    const form = new FormData();
    form.append("frames", JSON.stringify(batch.map((f) => ({ ...xrPoseToUnity(f.poseXr.position, f.poseXr.rotation), ...f.intrinsics }))));
    batch.forEach((f, i) => form.append(`image_${i}`, f.jpeg, `frame${i}.jpg`));
    const timeout = AbortSignal.timeout(LOCALIZE_TIMEOUT_MS.multi);
    const start = performance.now();
    let frameInliers: number[] | null = null;
    const current = () => session === run && (!mapSet || run.epoch === batch[0].epoch);
    try {
      note(`Mengirim ${batch.length} frame ke VPS.`);
      const result = await postForm("/localize-multi", form, run, timeout, entry);
      if (mapSet && run.epoch !== batch[0].epoch) {
        entry.status = "basi_tracking";
        return;
      }
      entry.status = result.status ?? "respons_tidak_valid";
      entry.reason = result.reason ?? null;
      entry.framesAgreeing = result.frames_agreeing ?? null;
      entry.viewSpreadDeg = result.view_spread_deg ?? null;
      entry.serverSeconds = result.t_s ?? null;
      frameInliers = result.frames?.map((f) => f.inliers ?? 0) ?? null;
      entry.frameInliers = frameInliers;
      const inliers = frameInliers ? Math.max(...frameInliers) : null;
      entry.inliers = inliers;
      entry.viewDiverse = result.view_diverse ?? null;
      entry.frames = result.frames ?? null;
      const alignment = result.status === "ok" && result.alignment ? unityAlignmentToXr(result.alignment) : null;
      entry.proposed = alignment;
      const perFrame = (result.frames ?? []).map((f, i) => {
        const pb = f.pose_building, pose = batch[i]?.poseXr;
        return {
          inliers: f.inliers ?? 0, camPosXr: pose?.position ?? [0, 0, 0] as Vec3,
          alignment: pb && pose ? solveYawTranslation(pose.position, pose.forward, pb.position, colmapForwardG(pb.rotation_xyzw)) : null,
        };
      });
      const strongestAgrees = alignment ? strongestFrameAgrees(perFrame, alignment) : false;
      const quality = qualityOf(run, inliers, result);
      entry.strongestAgrees = strongestAgrees;
      entry.quality = quality;
      if (mapSet && current() && rejectedByFloor(run, entry, result, !!alignment && strongestAgrees && quality.ok)) return;
      if (session === run && run.epoch !== batch[0].epoch) {
        entry.status = "basi_tracking";
      } else if (session === run && alignment && (!strongestAgrees || !quality.ok)) {
        note(`Hasil multi diabaikan (${!strongestAgrees ? "frame terkuat tidak sepakat" : quality.reason}).`);
      } else if (session === run && alignment) {
        const last = batch[batch.length - 1].poseXr;
        const g = run.guard.evaluateMulti({
          proposed: alignment, camPosXr: last.position, camYawDeg: headingDeg(last.forward),
          inliers: inliers ?? 100, framesAgreeing: result.frames_agreeing ?? 0, viewDiverse: !!result.view_diverse,
        });
        entry.guard = guardSummary(g);
        rememberHeight(run, g, quality);
        entry.accepted = g.decision === "accepted" || g.decision === "confirmed";
        logPlacement(entry, g, last.position);
        note(applyGuard(run, g, result.area_id ?? null, result.map_version ?? null));
        entry.contentUpdate = run.lastApply;
      } else if (session === run && mapSet && result.reason === "ambiguous_member") {
        note("Dua peta memberi posisi berbeda. Arahkan HP pelan ke sekeliling.");
      } else if (session === run) {
        note(`Konsensus belum ada (${entry.reason ?? entry.status}). Arahkan HP pelan ke kiri atau kanan.`);
      }
    } catch {
      entry.status = requestFailureStatus(run.abort.signal.aborted, timeout.aborted);
      if (current()) note(failureNote(String(entry.status)));
    } finally {
      const latencyMs = performance.now() - start;
      entry.latencyMs = latencyMs;
      record(entry);
      if (current() && (!mapSet || (!entry.gate && entry.reason !== "ambiguous_member" && entry.reason !== "other_floor"))) noteLowInliers(run, String(entry.status), frameInliers ? Math.max(...frameInliers) : null);
      if (current()) emit({ inliers: frameInliers?.join(" / ") ?? null, latencyMs });
    }
  }

  async function localize(run: Run, frame: Captured) {
    const { width, height, intrinsics, poseXr, jpeg } = frame;
    const entry: LogEntry = {
      time: new Date().toISOString(), width, height, intrinsics,
      status: null, inliers: null, latencyMs: null, accepted: false, fps: run.fps,
      mode: "single", sharpness: frame.sharpness, luma: frame.luma,
      pose: { position: poseXr.position, rotation: poseXr.rotation }, speeds: frame.speeds, motionSkips: run.motionSkips,
      readMs: Math.round(frame.readMs), ...takeFrameStats(run), target: target.name,
    };
    const form = new FormData();
    form.append("image", jpeg, "frame.jpg");
    for (const [key, value] of Object.entries(intrinsics)) form.append(key, String(value));
    // Petunjuk posisi setelah anchor didukung (MultiSet: hintFromLastPose). Server menyaring kandidat peta.
    const prior = run.guard.prior(poseXr.position);
    entry.prior = prior;
    if (prior) {
      form.append("prior_x", String(prior.x));
      form.append("prior_y", String(prior.y));
      form.append("prior_radius_m", String(prior.radiusM));
    }
    const timeout = AbortSignal.timeout(LOCALIZE_TIMEOUT_MS.single);
    const start = performance.now();
    let inliers: number | null = null;
    let guarded = false;
    const current = () => session === run && (!mapSet || run.epoch === frame.epoch);
    try {
      note("Mengirim frame ke VPS.");
      const result = await postForm("/localize", form, run, timeout, entry);
      if (mapSet && run.epoch !== frame.epoch) {
        entry.status = "basi_tracking";
        return;
      }
      entry.status = result.status ?? "respons_tidak_valid";
      inliers = typeof result.inliers === "number" && Number.isFinite(result.inliers) ? result.inliers : null;
      entry.inliers = inliers;
      entry.areaId = result.area_id ?? null;
      entry.mapVersion = result.map_version ?? null;
      entry.serverSeconds = result.t_s ?? null;
      entry.inlierRatio = result.inlier_ratio ?? null;
      entry.reprojectionErrorPx = result.reprojection_error_px_median ?? null;
      entry.ambiguous = result.ambiguous ?? null;
      entry.priorUsed = result.prior_used ?? null;
      entry.outsidePrior = result.outside_prior ?? null;
      const pose = result.pose_building;
      entry.poseBuilding = pose ?? null;
      const alignment = result.status === "ok" && pose?.position?.length === 3 && pose.rotation_xyzw?.length === 4
        ? solveYawTranslation(poseXr.position, poseXr.forward, pose.position, colmapForwardG(pose.rotation_xyzw))
        : null;
      entry.proposed = alignment;
      const quality = qualityOf(run, inliers, result);
      entry.quality = quality;
      if (mapSet && current() && rejectedByFloor(run, entry, result, !!alignment && quality.ok)) return;
      if (session === run && run.epoch !== frame.epoch) {
        entry.status = "basi_tracking";
      } else if (session === run && alignment && !quality.ok) {
        if (quality.reason === "tinggi_menyimpang" && quality.heightM !== null && run.heights.deviated(quality.heightM)) {
          record({ time: new Date().toISOString(), mode: "tinggi", status: "acuan_baru",
            heightM: quality.heightM, referenceM: run.heights.reference() });
        }
        note(`Fix diabaikan (${quality.reason}${quality.heightM !== null ? `, tinggi ${quality.heightM.toFixed(2)} m` : ""}).`);
      } else if (session === run && alignment) {
        const g = run.guard.evaluate({
          proposed: alignment, camPosXr: poseXr.position, camYawDeg: headingDeg(poseXr.forward),
          inliers: inliers ?? 0, ambiguous: !!result.ambiguous, outsidePrior: !!result.outside_prior,
        });
        guarded = true;
        entry.guard = guardSummary(g);
        rememberHeight(run, g, quality);
        entry.accepted = g.decision === "accepted" || g.decision === "confirmed";
        logPlacement(entry, g, poseXr.position);
        note(applyGuard(run, g, (entry.areaId as string | null), (entry.mapVersion as number | null)));
        entry.contentUpdate = run.lastApply;
        run.intervalMs = correctionIntervalMs(g);
      } else if (session === run && mapSet && result.reason === "ambiguous_member") {
        note("Dua peta memberi posisi berbeda. Arahkan HP pelan ke sekeliling.");
      } else if (session === run) {
        note(`Pose belum diterima (${entry.status}). Periksa inlier dan arah kamera.`);
      }
    } catch {
      entry.status = requestFailureStatus(run.abort.signal.aborted, timeout.aborted);
      if (current()) note(failureNote(String(entry.status)));
    } finally {
      const latencyMs = performance.now() - start;
      entry.latencyMs = latencyMs;
      // Jeda adaptif: 3 s sampai anchor stabil, 15 s sesudahnya, kembali 3 s bila fix gagal atau ditolak.
      if (!guarded && (!mapSet || current())) run.intervalMs = FAST_INTERVAL_MS;
      entry.nextIntervalMs = run.intervalMs;
      if (session === run && run.epoch === frame.epoch && frame.capturedAt !== undefined) {
        run.nextCapture = frame.capturedAt + run.intervalMs;
      }
      record(entry);
      if (current() && (!mapSet || (!entry.gate && entry.reason !== "ambiguous_member" && entry.reason !== "other_floor"))) noteLowInliers(run, String(entry.status), inliers);
      if (current()) emit({ inliers: inliers === null ? null : String(inliers), latencyMs });
    }
  }

  // Bagian tampilan per frame (dipakai sesi AR dan pratinjau): penghalusan koreksi, chevron, pin, minimap.
  function renderTick(run: Run, now: number, dtS: number, poseLost: boolean) {
    if (run.blend) {
      const k = (now - run.blend.start) / BLEND_MS;
      run.shown = blendAlignment(run.blend.from, run.blend.to, k);
      setRootAlignment(markers.root, run.shown);
      if (k >= 1) run.blend = null;
    }
    if (crossing) {
      if (crossing.stage === "arrows" && crossing.arrows) {
        const a = crossing.arrows;
        if (poseLost) {
          hideChevrons(markers);
          a.paused = true;
          return;
        }
        const camG = xrToG(applyAlignment(a.baseAlignment, cameraPos(camera)));
        const footM: Vec3 = [camG[0], camG[1], camG[2] - a.eyeM];
        if (a.paused) {
          a.paused = false;
          if (a.lastFootM) {
            const resumed = resumeStairs(a.stairs, a.lastFootM, footM);
            if (!resumed) {
              enterLost(crossing);
              return;
            }
            a.stairs = resumed;
          } else {
            a.stairs = markStairsBroken(a.stairs);
          }
          crossing.tracked = false;
        }
        a.lastFootM = footM;
        const step = stepStairs(a.path, a.stairs, footM, now);
        if (step.event === null && Math.abs(step.state.offsetZ - a.targetOffsetZ) > 1e-4) {
          crossing.landingCorrectionM = step.state.offsetZ;
          a.targetOffsetZ = step.state.offsetZ;
          const to = shiftAlignment(a.baseAlignment, [0, 0, step.state.offsetZ]);
          run.blend = run.shown ? { from: run.shown, to, start: now } : null;
          if (!run.shown) {
            run.shown = to;
            setRootAlignment(markers.root, to);
          }
        }
        a.stairs = step.state;
        if (step.event === "arrived" || step.event === "returned") {
          const returned = step.event === "returned";
          const destId = returned ? crossing.ride.fromFloorId : crossing.ride.toFloorId;
          const finalAlignment = shiftAlignment(a.baseAlignment, [0, 0, step.state.offsetZ]);
          finishAutoTransfer(run, crossing, destId, finalAlignment, returned);
          return;
        }
        if (step.event === "confirm") {
          hideChevrons(markers);
          crossing.stage = "text";
          crossing.tracked = false;
          crossing.arrows = null;
          emit({ transfer: transferOf(crossing) });
          return;
        }
        if (step.event === "lost") {
          enterLost(crossing);
          return;
        }
        const line = appendPath3(remainingStairPoints(a.path, a.stairs.s), a.tailPoints);
        work.measure("chevron", () => markers.chevrons.update(
          line, now, dtS, run.shown ? applyAlignment(run.shown, cameraPos(camera)) : null,
        ));
        return;
      }
      if ((crossing.stage === "text" || crossing.stage === "ask") && crossing.tracked && run.shown &&
          leftStop(xrToG(applyAlignment(run.shown, cameraPos(camera))),
            crossing.ride.path[0], run.heights.eye() ?? DEFAULT_EYE_M)) {
        resumeHere(run, false);
      }
      return;
    }
    updateChevrons(run, run.shown, now, dtS);
    if (!run.shown || crossing || state.waitingForFloor) return;
    const user = cameraG(camera, run.shown);
    if (markers.pin.visible) {
      const goal = markers.nav?.goal ?? [target.x, target.y];
      work.measure("pin", () => markers.pin.update(now, cameraPos(camera), Math.hypot(user[0] - goal[0], user[1] - goal[1])));
    }
    if (minimap && now - lastMinimapMs >= MINIMAP_INTERVAL_MS) {
      lastMinimapMs = now;
      const f = camera.forward;
      const turn: Alignment = { yawDeg: run.shown.yawDeg, translation: [0, 0, 0] };
      const [hx, hy] = xrToG(applyAlignment(turn, [f.x, f.y, f.z]));
      work.measure("minimap", () => minimap?.draw(markers.nav?.route ?? null, user, [hx, hy]));
    }
  }

  // Diagnosis layar buram (uji 5 Des 22.37): ukuran framebuffer XR, gambar kamera, layar fisik, dan skala asli.
  function logScreen(cameraImage: XrCameraImage | null) {
    const device = app.graphicsDevice;
    const xrSession = xr.session as XRSession | null;
    const layer = (globalThis as { XRWebGLLayer?: { getNativeFramebufferScaleFactor?(s: XRSession): number } }).XRWebGLLayer;
    const nativeScale = xrSession && layer?.getNativeFramebufferScaleFactor ? layer.getNativeFramebufferScaleFactor(xrSession) : null;
    const dpr = window.devicePixelRatio || 1;
    const screenSize = [Math.round(window.screen.width * dpr), Math.round(window.screen.height * dpr)];
    const cameraSize = cameraImage ? [cameraImage.width, cameraImage.height] : null;
    record({
      time: new Date().toISOString(), mode: "layar",
      status: `${device.width}x${device.height} | kamera ${cameraSize ? cameraSize.join("x") : "-"} | layar ${screenSize.join("x")}`
        + ` | skala asli ${nativeScale === null ? "-" : nativeScale.toFixed(2)}`,
      framebuffer: [device.width, device.height], camera: cameraSize, screen: screenSize, nativeScale,
    });
  }

  function onFrame() {
    const run = session;
    if (!run || state.waitingForFloor) return;
    const now = performance.now();
    run.fpsStart ??= now;
    const elapsed = now - run.fpsStart;
    run.frames++;
    if (elapsed >= 1000) {
      run.fps = (run.frames - 1) * 1000 / elapsed;
      run.fpsStart = now;
      run.frames = 1;
      emit({ fps: run.fps });
    }
    const frameMs = run.lastFrameMs ? now - run.lastFrameMs : 0;
    const slow = work.take();
    if (frameMs > HITCH_FRAME_MS) {
      const roundedMs = Math.round(frameMs);
      record({ time: new Date().toISOString(), mode: "macet", status: `${roundedMs} ms`, frameMs: roundedMs, work: slow });
    }
    run.worstFrameMs = Math.max(run.worstFrameMs, frameMs);
    if (frameMs > 50) run.slowFrames++;
    const dtS = Math.min(0.1, frameMs / 1000);
    run.lastFrameMs = now;
    const pose = currentPose();
    const poseLost = !pose || pose.emulated;
    const hadCrossing = crossing !== null;
    watchCrossing(run, pose, now);
    renderTick(run, now, dtS, poseLost);
    if (crossing || state.waitingForFloor) {
      if (!hadCrossing && crossing) watchCrossing(run, pose, now);
      if (crossing?.stage === "arrows") {
        work.measure("kedalaman", () => depth.update(
          xr.views.list[0] ?? null, depthInfo && isReadableDepthFormat(depthInfo.format) ? depthInfo.format : null,
        ));
      }
      return;
    }
    if (screenLoggedFor !== run) {
      // Gambar kamera bisa belum ada di frame pertama: tunggu sampai ada, paling lama 30 frame.
      const cameraImage = (xr.views.get(pc.XREYE_NONE) as unknown as XrViewInternal | null)?._xrView?.camera ?? null;
      if (screenLogDue(screenFrames++, cameraImage !== null)) {
        screenLoggedFor = run;
        screenFrames = 0;
        logScreen(cameraImage);
      }
    }
    work.measure("kedalaman", () => depth.update(
      xr.views.list[0] ?? null, depthInfo && isReadableDepthFormat(depthInfo.format) ? depthInfo.format : null,
    ));
    // Loncatan memajukan jadwal koreksi. Reset penjaga tetap khusus tracking hilang atau ruang referensi reset.
    if (pose && isTrackingJump(run.lastPose, pose)) {
      record({ time: new Date().toISOString(), mode: "tracking", status: "loncatan_pose_dicatat" });
      run.nextCapture = nextCaptureAfterTrackingJump(run.nextCapture, now, run.lastCaptureMs);
      if (run.busy) {
        run.pendingJumpCaptureMs = nextCaptureAfterTrackingJump(
          run.pendingJumpCaptureMs ?? Infinity, now, run.lastCaptureMs,
        );
      }
    } else if (pose?.emulated && !run.emulated) {
      trackingBreak(run, "tracking_hilang");
    }
    run.emulated = !!pose?.emulated;
    run.speeds = pose && run.lastPose ? motionSpeeds(run.lastPose, pose) : null;
    run.lastPose = pose;
    if (run.emulated || run.busy || now < run.nextCapture) return;
    // Gerbang gerak: tunggu HP cukup diam supaya frame tidak buram (port FrameSelector native).
    if (!motionAllowsCapture(run.speeds)) {
      run.motionSkips++;
      if (run.motionSkips % 15 === 0) note("Tahan HP lebih stabil sebentar.");
      return;
    }
    const speeds = run.speeds;
    run.busy = true;
    run.lastCaptureMs = now;
    // Readback mulai sebelum callback XR berakhir. Encode dan HTTP boleh selesai belakangan.
    const captureEpoch = run.epoch;
    void captureFrame()
      .then((captured) => {
        if (!captured || session !== run || (mapSet && run.epoch !== captureEpoch)) return;
        captured.speeds = speeds;
        captured.epoch = run.epoch;
        captured.capturedAt = now;
        // Batch multi hanya sampai fix pertama diterima penjaga, sesudahnya koreksi tunggal.
        if (run.guard.trust !== "none") {
          run.nextCapture = now + FAST_INTERVAL_MS;
          return localize(run, captured);
        }
        run.batch.push(captured);
        if (run.batch.length < MULTI_FRAMES) {
          run.nextCapture = now + MULTI_GAP_MS;
          note(`Frame ${run.batch.length}/${MULTI_FRAMES}. Arahkan HP pelan ke kiri atau kanan.`);
          return;
        }
        const batch = run.batch;
        run.batch = [];
        run.nextCapture = now + FAST_INTERVAL_MS;
        return localizeMulti(run, batch);
      })
      .catch((error: Error) => {
        if (mapSet && run.epoch !== captureEpoch) return;
        run.nextCapture = now + FAST_INTERVAL_MS;
        if (session === run) note(`Frame gagal diambil (${error.message}).`);
      })
      .finally(() => finishCapture(run));
  }

  function started() {
    session = {
      abort: new AbortController(), nextCapture: 0, lastCaptureMs: null, busy: false, pendingJumpCaptureMs: null,
      fps: null, fpsStart: null, frames: 0, batch: [],
      guard: createJumpGuard(), shown: null, blend: null, lastPose: null, speeds: null, motionSkips: 0, lowInlierStreak: 0,
      heights: createHeightRef(), epoch: 0, emulated: false, breaks: 0,
      intervalMs: FAST_INTERVAL_MS, worstFrameMs: 0, slowFrames: 0, lastApply: null, lastFrameMs: null, lastHudMs: 0,
    };
    floorCheck = startFloorCheck();
    lastAreaId = null;
    record({
      time: new Date().toISOString(), mode: "sesi", status: "mulai", target: target.name, client: "dashboard-nav",
      ...(mapSet ? { mapSetRevision: model.mapSetRevision, floorId: active.floorId } : {}),
    });
    emit({ phase: "active", suggestedFloorId: null, note: state.waitingForFloor ? "" : "Menunggu frame kamera.", inliers: null, latencyMs: null, fps: null, distanceM: null, arrived: false });
  }

  function ended() {
    crossing = null;
    if (session) resetPosition(session);
    state.transfer = null;
    session?.abort.abort();
    session = null;
    hideChevrons(markers);
    markers.nav = null;
    markers.pin.hide();
    occlusion.setEnabled(false);
    depth.update(null, null);
    if (!destroyed) emit({ phase: xr.isAvailable(pc.XRTYPE_AR) ? "ready" : "unsupported", waitingForFloor: waiting(), note: "Sesi berakhir." });
  }

  xr.on(`available:${pc.XRTYPE_AR}`, (supported: boolean) => {
    if (!session) emit({ phase: supported ? "ready" : "unsupported" });
  });
  xr.views.on("add", (view: { textureColor?: { upload(): void } }) => view.textureColor?.upload());
  xr.on("start", () => {
    // Dicatat sebelum keluar lebih awal, supaya log menjelaskan bila kedalaman membuat kamera hilang.
    depthInfo = { supported: xr.views.supportedDepth, available: xr.views.availableDepth, format: xr.views.depthFormat || null };
    record({
      time: new Date().toISOString(), mode: "kedalaman", status: occlusionStatus(depthInfo, depthUserEnabled, requestDepth),
      requested: requestDepth, camera: xr.views.availableColor, supported: depthInfo.supported,
      available: depthInfo.available, usage: xr.views.depthUsage || null, format: depthInfo.format,
    });
    if (shouldRetryWithoutDepth(requestDepth, false, xr.views.availableColor)) {
      requestDepth = false;
      retryAfterEnd = true;
      note("Kamera tidak tersedia bersama kedalaman. Mengulang tanpa oklusi kedalaman.");
      xr.end();
      return;
    }
    // PlayCanvas meminta kedua fitur sebagai opsional. Navigasi baru berjalan bila keduanya diberikan.
    if (!xr.views.availableColor || !xr.domOverlay.state) {
      emit({ phase: "error", note: "Sesi AR tidak memberi akses kamera dan DOM overlay." });
      xr.end();
      return;
    }
    ready = true;
    // Kedalaman opsional: tanpa dukungan, AR tetap jalan tanpa oklusi kamera (status "tidak didukung").
    refreshOcclusion();
    // Reset ruang referensi = WebXR memindahkan asal koordinat (pola MultiSet: anggap tracking putus).
    referenceSpace()?.addEventListener("reset", () => {
      if (session) trackingBreak(session, "reset_ruang_referensi");
    });
    started();
  });
  xr.on("update", (frame: XRFrame) => {
    lastFrame = frame;
    if (ready) onFrame();
  });
  xr.on("end", () => {
    ready = false;
    lastFrame = null;
    if (readFramebuffer) gl.deleteFramebuffer(readFramebuffer);
    if (scaledFramebuffer) gl.deleteFramebuffer(scaledFramebuffer);
    if (scaledRenderbuffer) gl.deleteRenderbuffer(scaledRenderbuffer);
    readFramebuffer = null;
    scaledFramebuffer = null;
    scaledRenderbuffer = null;
    scaledSize = "";
    ended();
    // ponytail: ulang otomatis bisa ditolak browser karena aktivasi pengguna sudah habis; ketukan Mulai AR
    // berikutnya tetap berjalan tanpa kedalaman.
    if (retryAfterEnd && !destroyed) {
      retryAfterEnd = false;
      startXr();
    }
  });

  app.start();
  emit({ phase: xr.isAvailable(pc.XRTYPE_AR) ? "ready" : "checking" });
  // PlayCanvas hanya mengirim event "available" bila WebXR ada; tanpa navigator.xr (desktop, iPhone) status akan
  // tertahan di "checking". Tanya browser langsung supaya halaman bisa menyebut AR tidak tersedia.
  const webXr = (navigator as Navigator & { xr?: XRSystem }).xr;
  if (!webXr) {
    emit({ phase: "unsupported" });
  } else {
    void webXr.isSessionSupported("immersive-ar")
      .then((supported) => {
        if (!destroyed && !session && state.phase === "checking") emit({ phase: supported ? "ready" : "unsupported" });
      })
      .catch(() => {
        if (!destroyed && !session && state.phase === "checking") emit({ phase: "unsupported" });
      });
  }

  function startXr() {
    emit({ phase: "starting", note: "Memulai sesi AR." });
    xr.domOverlay.root = overlay;
    const withDepth = requestDepth;
    // cameraColor ada di PlayCanvas 2.23.3 tetapi belum di tipe opsinya.
    const options = {
      cameraColor: true,
      // Oklusi kedalaman seperti AROcclusionManager native; opsional, diulang tanpa kedalaman bila merusak kamera.
      ...(withDepth ? { depthSensing: { usagePreference: pc.XRDEPTHSENSINGUSAGE_GPU, dataFormatPreference: pc.XRDEPTHSENSINGFORMAT_F32 } } : {}),
      callback(error: Error | null) {
        if (!error) return;
        if (shouldRetryWithoutDepth(withDepth, true, false)) {
          requestDepth = false;
          record({ time: new Date().toISOString(), mode: "kedalaman", status: `sesi_gagal_dengan_kedalaman (${error.message})` });
          startXr();
          return;
        }
        emit({ phase: "error", note: "Sesi AR gagal dimulai. Periksa dukungan perangkat dan izin kamera, lalu ketuk Mulai AR lagi." });
      },
    } as unknown as Parameters<typeof xr.start>[3];
    xr.start(camera.camera!, pc.XRTYPE_AR, pc.XRSPACE_LOCAL, options);
  }

  // Titik kamera pratinjau berada di M, sedangkan kamera PlayCanvas berada di ruang sesi.
  function previewPosition(p: Vec3, a: Alignment): Vec3 {
    const v = gToXr(p);
    return applyAlignment({ yawDeg: -a.yawDeg, translation: [0, 0, 0] },
      [v[0] - a.translation[0], v[1] - a.translation[1], v[2] - a.translation[2]]);
  }

  function lookAhead() {
    const nav = markers.nav, a = session?.shown;
    if (!nav || !a) return;
    const here = xrToG(applyAlignment(a, cameraPos(camera)));
    const next = nav.route?.points.find(p => Math.hypot(p[0] - here[0], p[1] - here[1]) > 0.1) ?? nav.goal;
    const look = previewPosition([next[0], next[1], nav.floor + 0.7], a);
    camera.lookAt(...look);
  }

  function walk() {
    const nav = markers.nav;
    if (!previewing || !session?.shown || walking.length || crossing || !nav?.route || state.arrived) return;
    walking = nav.route.points.slice(1).map(([x, y]) => [x, y, nav.floor + DEFAULT_EYE_M]);
    if (ride && ride.connector.kind === "stairs" && model.stairGuidance === "arrows") {
      previewWalkPaused = true;
    } else if (ride) {
      walking.push(...ride.path.map(([x, y, z]): Vec3 => [x, y, z + DEFAULT_EYE_M]));
    }
  }

  function advance(run: Run, dt: number) {
    if (!walking.length || !run.shown) return;
    const a = run.shown;
    let budget = (crossing?.stage === "arrows" ? 1.0 : 1.5) * dt;
    let here = xrToG(applyAlignment(a, cameraPos(camera)));
    while (walking.length && budget > 0) {
      const goal = walking[0];
      const length = distance3(here, goal);
      if (length <= budget) {
        here = goal;
        walking.shift();
        budget -= length;
      } else {
        const t = budget / length;
        here = [here[0] + (goal[0] - here[0]) * t, here[1] + (goal[1] - here[1]) * t, here[2] + (goal[2] - here[2]) * t];
        budget = 0;
      }
    }
    camera.setPosition(...previewPosition(here, a));
    const ahead = walking.find(p => Math.hypot(p[0] - here[0], p[1] - here[1]) > 0.1);
    if (ahead) {
      const horiz = Math.hypot(ahead[0] - here[0], ahead[1] - here[1]);
      const lookZ = crossing?.stage === "arrows" ? ahead[2] - 1.25 : here[2] - 0.3 * horiz;
      camera.lookAt(...previewPosition([ahead[0], ahead[1], lookZ], a));
    }
  }

  return {
    start() {
      startXr();
    },
    end() {
      if (previewing) { previewing = false; ended(); }
      else xr.end();
    },
    setFloor,
    stayOnFloor() {
      if (session && crossing) resumeHere(session, true);
    },
    rideWithArrows,
    rideWithoutArrows,
    walk,
    keepFloor() { checkFloor({ kind: "deny" }); },
    preview(from) {
      if (session || state.waitingForFloor || from.floorId !== active.floorId || !Number.isFinite(active.floorZ)) return;
      previewing = true;
      started();
      const run = session as unknown as Run;
      // Penyelarasan identitas: ruang sesi = gedung bersumbu XR, jadi kamera bisa ditaruh langsung di koordinat G.
      const alignment: Alignment = { yawDeg: 0, translation: [0, 0, 0] };
      run.shown = alignment;
      setRootAlignment(markers.root, alignment);
      const floor = active.floorZ as number;
      camera.camera!.clearColor = new pc.Color(0.12, 0.13, 0.15, 1);
      camera.setPosition(...gToXr([from.x, from.y, floor + DEFAULT_EYE_M]));
      const look = gToXr([target.x, target.y, floor + 1.2]);
      camera.lookAt(look[0], look[1], look[2]);
      note(work.measure("rute_pertama", () => placeMarkers(alignment, model.members[0].areaId, model.members[0].mapVersion)));
      if (model.connectors.length) lookAhead();
      let last = performance.now();
      app.on("update", () => {
        if (session !== run || state.waitingForFloor) return;
        // Kembali ke lantai tujuan dalam pratinjau memakai kamera virtual yang sama.
        if (!run.shown) {
          run.shown = alignment;
          note(placeMarkers(alignment, model.members[0].areaId, model.members[0].mapVersion));
        }
        const now = performance.now();
        const dt = Math.min(0.1, (now - last) / 1000);
        advance(run, dt);
        renderTick(run, now, dt, false);
        last = now;
      });
    },
    downloadLog(filename = "nav-ar-log.json") {
      const url = URL.createObjectURL(new Blob([JSON.stringify(log, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    readLog() {
      return log;
    },
    setDepthOcclusion(on) {
      depthUserEnabled = on;
      record({ time: new Date().toISOString(), mode: "debug", status: `oklusi ${on ? "nyala" : "mati"}` });
      refreshOcclusion();
    },
    setDepthView(on) {
      depth.setView(on);
    },
    setOccluderView(on) {
      occlusion.setDebug(on);
    },
    markGroundTruth(truth) {
      const pointName = truth.name;
      const shown = session?.shown;
      if (!active.grid || truth.floorId !== active.floorId || !shown) return "Belum ada graf atau belum ada posisi";
      const appXY = cameraG(camera, shown);
      const errorM = Math.hypot(appXY[0] - truth.x, appXY[1] - truth.y);
      const f = camera.forward;
      const [hx, hy] = xrToG(applyAlignment({ yawDeg: shown.yawDeg, translation: [0, 0, 0] }, [f.x, f.y, f.z]));
      const message = `${pointName}: galat ${errorM.toFixed(2).replace(".", ",")} m dicatat`;
      record({
        time: new Date().toISOString(), mode: "ground_truth", status: message, point: pointName,
        appXY, truthXY: [truth.x, truth.y], errorM, appYawDeg: Math.atan2(hy, hx) * 180 / Math.PI,
      });
      return message;
    },
    destroy() {
      destroyed = true;
      if (xr.active) xr.end();
      app.destroy();
    },
  };
}
