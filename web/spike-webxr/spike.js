import * as pc from "/playcanvas.mjs";
import {
  applyAlignment, blendAlignment, captureSize, correctionIntervalMs, exceedsDeadband, FAST_INTERVAL_MS, fixQuality, isTrackingJump, median, strongestFrameAgrees, colmapForwardG, decodeWalkable, placeChevrons, planRoute, scaleIntrinsics, createJumpGuard, gToXr, headingDeg,
  intrinsicsFromProjection, isFullyCovered, laplacianVariance, motionAllowsCapture, motionSpeeds,
  solveYawTranslation,
  unityAlignmentToXr, xrPoseToUnity, xrToG,
} from "/lib.mjs";

// Mode (?mode=): auto (bawaan) = fix pertama lewat /localize-multi, lalu koreksi tunggal tiap 3 s (pola native);
// single = selalu /localize; multi = selalu /localize-multi. Batch 3 frame berjarak 300 ms: uji 5 Des menunjukkan
// frame ke-4 paling lemah dan jeda 500 ms terasa lama; gerbang gerak tetap menjaga frame tidak buram.
const MODE = ["single", "multi"].includes(new URLSearchParams(location.search).get("mode"))
  ? new URLSearchParams(location.search).get("mode") : "auto";
const MULTI_FRAMES = 3;
const MULTI_GAP_MS = 300;
const JPEG_QUALITY = 0.8;
const HEIGHT_WINDOW = 15;
// Koreksi pin dihaluskan, bukan meloncat (pola native: 0,3 sampai 0,5 s).
const BLEND_MS = 400;
const hud = Object.fromEntries(["scene", "overlay", "start", "end", "download", "session", "image", "inliers", "latency", "fps", "note"]
  .map((id) => [id, document.getElementById(id)]));
const log = [];

// Diagnosis fokus: variansi Laplacian pada abu-abu yang diambil tiap piksel ke-2 (cukup untuk membandingkan frame).
function sharpnessOf(rgba, width, height) {
  const w = Math.floor(width / 2), h = Math.floor(height / 2);
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * 2 * width + x * 2) * 4;
    gray[y * w + x] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return Math.round(laplacianVariance(gray, w, h));
}

function createTracking(app, camera, overlay, events) {
  const xr = app.xr;
  const gl = app.graphicsDevice.gl;
  const small = document.createElement("canvas");
  const smallContext = small.getContext("2d");
  let readFramebuffer;
  let scaledFramebuffer;
  let scaledRenderbuffer;
  let scaledSize = "";

  // Perkecil tekstur kamera di GPU (blit LINEAR, faktor sekitar 1,9 sehingga mendekati rata-rata kotak) sekaligus
  // membalik baris (tekstur Chromium ber-origin kiri bawah), lalu baca hanya gambar kecil itu. Sebelumnya 851x1920
  // dibaca penuh lalu dibalik dan diperkecil di JS pada thread utama, membuat render tersendat tiap capture.
  function readCameraScaled(source, width, height, outW, outH) {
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
  let lastView;
  let ready = false;
  let lastFrame = null;

  // Pose viewer frame XR saat ini untuk gerbang gerak dan deteksi loncatan tracking (tanpa readback piksel).
  // emulatedPosition true berarti WebXR hanya menebak posisi (tracking hilang).
  function currentPose() {
    const viewer = lastFrame?.getViewerPose(xr._referenceSpace);
    if (!viewer) return null;
    const { position: p, orientation: q } = viewer.transform;
    return {
      timeMs: performance.now(), position: [p.x, p.y, p.z], rotation: [q.x, q.y, q.z, q.w],
      emulated: !!viewer.emulatedPosition,
    };
  }

  async function captureFrame() {
    const view = xr.views.get(pc.XREYE_NONE);
    // XrView 2.23.3 belum menyediakan getter untuk XRView dan transform mentah.
    const xrView = view?._xrView;
    const cameraImage = xrView?.camera;
    if (!cameraImage) return null;
    const { width, height } = cameraImage;
    if (width <= 0 || height <= 0) return null;
    // Baca tekstur kamera Chromium langsung (pola MultiSet). Salinan PlayCanvas (view.textureColor) tetap
    // berukuran viewport CSS (360x810 di HP uji), sehingga frame 851x1920 hanya terisi pojok kiri atas.
    const source = xr.graphicsBinding?.getCameraImage(cameraImage);
    if (!source) return null;
    const { position, orientation } = xrView.transform;
    const rotation = new pc.Quat(orientation.x, orientation.y, orientation.z, orientation.w);
    const ahead = rotation.transformVector(pc.Vec3.FORWARD);
    const poseXr = {
      position: [position.x, position.y, position.z],
      rotation: [rotation.x, rotation.y, rotation.z, rotation.w],
      forward: [ahead.x, ahead.y, ahead.z],
    };
    const intrinsics = intrinsicsFromProjection(xrView.projectionMatrix, width, height);

    // Perkecil ke ukuran yang memang dipakai server (sisi terpanjang 1024) di GPU, lalu baca dan encode.
    const size = captureSize(width, height);
    const readStart = performance.now();
    const pixels = readCameraScaled(source, width, height, size.width, size.height);
    const readMs = performance.now() - readStart;
    if (!isFullyCovered(pixels, size.width, size.height)) throw new Error("Readback kamera terpotong (alfa 0 di pojok frame).");
    const sharpness = sharpnessOf(pixels, size.width, size.height);
    if (small.width !== size.width || small.height !== size.height) {
      small.width = size.width;
      small.height = size.height;
    }
    smallContext.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), size.width, size.height), 0, 0);
    const jpeg = await new Promise((resolve) => small.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!jpeg) throw new Error("JPEG kamera gagal dibuat.");
    return {
      jpeg, width: size.width, height: size.height, sourceWidth: width, sourceHeight: height,
      intrinsics: scaleIntrinsics(intrinsics, size.scale), poseXr, sharpness, readMs,
    };
  }

  xr.on(`available:${pc.XRTYPE_AR}`, events.available);
  xr.views.on("add", (view) => view.textureColor?.upload());
  xr.on("start", () => {
    // PlayCanvas meminta kedua fitur sebagai opsional. Spike baru berjalan bila keduanya diberikan.
    if (!xr.views.availableColor || !xr.domOverlay.state) {
      events.error("Sesi AR tidak memberi akses kamera dan DOM overlay.");
      xr.end();
      return;
    }
    ready = true;
    // Reset ruang referensi = WebXR memindahkan asal koordinat (pola MultiSet: anggap tracking putus).
    xr._referenceSpace?.addEventListener("reset", () => events.trackingBreak("reset_ruang_referensi"));
    events.started();
  });
  xr.on("update", (frame) => {
    lastFrame = frame;
    if (ready) events.frame();
  });
  xr.on("end", () => {
    ready = false;
    lastFrame = null;
    lastView = null;
    if (readFramebuffer) gl.deleteFramebuffer(readFramebuffer);
    if (scaledFramebuffer) gl.deleteFramebuffer(scaledFramebuffer);
    if (scaledRenderbuffer) gl.deleteRenderbuffer(scaledRenderbuffer);
    readFramebuffer = null;
    scaledFramebuffer = null;
    scaledRenderbuffer = null;
    scaledSize = "";
    events.ended();
  });

  return {
    available: () => xr.isAvailable(pc.XRTYPE_AR),
    captureFrame,
    currentPose,
    start() {
      xr.domOverlay.root = overlay;
      xr.start(camera.camera, pc.XRTYPE_AR, pc.XRSPACE_LOCAL, {
        cameraColor: true,
        callback(error) {
          if (error) events.error("Sesi AR gagal dimulai. Periksa dukungan perangkat dan izin kamera.");
        },
      });
    },
    end: () => xr.end(),
  };
}

function material(r, g, b) {
  const value = new pc.StandardMaterial();
  value.useLighting = false;
  value.diffuse = new pc.Color(0, 0, 0);
  value.emissive = new pc.Color(r, g, b);
  value.cull = pc.CULLFACE_NONE;
  value.update();
  return value;
}

// Rute ala native RouteView: kolam 12 chevron biru di lantai, spasi 0,9 m, sampai 8 m di depan, memudar 2 m,
// mengalir ke tujuan 0,6 m/s, posisi dihaluskan (Follow 10), rute dihitung ulang tiap pengguna bergeser 1 m.
const CHEVRON = { spacingM: 0.9, lengthM: 0.5, widthM: 0.55, armM: 0.18, maxAheadM: 8, fadeM: 2, phaseSpeed: 0.6, follow: 10, pool: 12 };
const REPLAN_M = 1;
const ARRIVED_M = 1;

function chevronMesh(device) {
  const hl = CHEVRON.lengthM / 2, hw = CHEVRON.widthM / 2, notch = hl - 0.28, arm = CHEVRON.armM;
  const mesh = new pc.Mesh(device);
  // Menghadap +Z lokal: ujung, sayap kanan luar/dalam, takik, sayap kiri dalam/luar (sama dengan BuildChevron native).
  mesh.setPositions([0, 0, hl, hw, 0, -hl, hw - arm, 0, -hl, 0, 0, notch, -(hw - arm), 0, -hl, -hw, 0, -hl]);
  mesh.setIndices([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5]);
  mesh.update();
  return mesh;
}

function createMarkers(app) {
  const root = new pc.Entity("Kerangka gedung");
  const mesh = chevronMesh(app.graphicsDevice);
  const chevrons = [];
  for (let i = 0; i < CHEVRON.pool; i++) {
    const m = material(0.18, 0.44, 0.87);
    m.blendType = pc.BLEND_NORMAL;
    m.depthWrite = false;
    m.opacity = 0.9;
    m.update();
    const entity = new pc.Entity(`Chevron ${i}`);
    entity.addComponent("render", { meshInstances: [new pc.MeshInstance(mesh, m)] });
    entity.enabled = false;
    root.addChild(entity);
    chevrons.push({ entity, material: m, shown: false, pos: null, yaw: 0 });
  }

  const pin = new pc.Entity("POI Lift");
  const pinColor = material(1, 0.48, 0.12);
  const post = new pc.Entity("Tangkai");
  post.addComponent("render", { type: "cylinder", material: pinColor });
  post.setLocalScale(0.06, 0.6, 0.06);
  post.setLocalPosition(0, 0.3, 0);
  pin.addChild(post);
  const head = new pc.Entity("Kepala pin");
  head.addComponent("render", { type: "sphere", material: pinColor });
  head.setLocalScale(0.22, 0.22, 0.22);
  head.setLocalPosition(0, 0.64, 0);
  pin.addChild(head);
  pin.enabled = false;
  root.addChild(pin);
  app.root.addChild(root);
  return { root, chevrons, pin, nav: null };
}

function hideChevrons(markers) {
  for (const c of markers.chevrons) {
    c.entity.enabled = false;
    c.shown = false;
  }
}

// Akar penanda = kebalikan penyelarasan (gedung bersumbu XR -> ruang sesi XR).
function setRootAlignment(root, alignment) {
  const inverse = { yawDeg: -alignment.yawDeg, translation: [0, 0, 0] };
  root.setPosition(...applyAlignment(inverse, alignment.translation.map((axis) => -axis)));
  root.setEulerAngles(0, inverse.yawDeg, 0);
}

function cameraG(camera, alignment) {
  const p = camera.getPosition();
  const [x, y] = xrToG(applyAlignment(alignment, [p.x, p.y, p.z]));
  return [x, y];
}

function placeMarkers(markers, camera, alignment, navgraph, areaId, mapVersion) {
  const { pin } = markers;
  pin.enabled = false;
  if (!navgraph || navgraph.area_id !== areaId || navgraph.map_version !== mapVersion ||
      !Number.isFinite(navgraph.floor_z)) {
    markers.nav = null;
    hideChevrons(markers);
    return "Navgraph dan tinggi lantai belum tersedia untuk versi ini.";
  }
  const floor = navgraph.floor_z;
  const lift = navgraph.walkable?.targets?.find((target) => target.name === "Lift");
  if (!lift || !Number.isFinite(lift.x) || !Number.isFinite(lift.y)) return "Lokalisasi diterima. Target Lift tidak ada di navgraph.";
  pin.setLocalPosition(...gToXr([lift.x, lift.y, floor + 0.03]));
  pin.enabled = true;
  try {
    navgraph.grid ??= decodeWalkable(navgraph.walkable);
  } catch {
    return "Lokalisasi diterima. Grid walkable rusak, hanya pin yang tampil.";
  }
  const goal = [lift.x, lift.y];
  const route = planRoute(navgraph.grid, cameraG(camera, alignment), goal);
  markers.nav = { grid: navgraph.grid, goal, floor, route, planAt: route ? route.points[0] : null };
  if (!route) {
    hideChevrons(markers);
    return "Lokalisasi diterima. Rute ke Lift tidak ditemukan di grid walkable.";
  }
  return `Lokalisasi diterima. Rute ${route.lengthM.toFixed(1)} m ke Lift.`;
}

// Dipanggil tiap frame: hitung ulang rute bila bergeser 1 m, lalu taruh chevron yang mengalir ke tujuan.
function updateChevrons(markers, camera, alignment, nowMs, dtS) {
  const nav = markers.nav;
  if (!nav || !alignment) return;
  const user = cameraG(camera, alignment);
  if (Math.hypot(user[0] - nav.goal[0], user[1] - nav.goal[1]) < ARRIVED_M) {
    hideChevrons(markers);
    return;
  }
  if (!nav.planAt || Math.hypot(user[0] - nav.planAt[0], user[1] - nav.planAt[1]) > REPLAN_M) {
    nav.route = planRoute(nav.grid, user, nav.goal);
    nav.planAt = user;
  }
  if (!nav.route) {
    hideChevrons(markers);
    return;
  }
  const phase = (nowMs / 1000 * CHEVRON.phaseSpeed) % CHEVRON.spacingM;
  const placed = placeChevrons(nav.route.points, CHEVRON.spacingM, phase, CHEVRON.maxAheadM, CHEVRON.fadeM);
  const k = 1 - Math.exp(-CHEVRON.follow * dtS);
  const used = new Set();
  for (const c of placed) {
    const slot = ((c.index % CHEVRON.pool) + CHEVRON.pool) % CHEVRON.pool;
    const view = markers.chevrons[slot];
    const pos = gToXr([c.position[0], c.position[1], nav.floor + 0.03]);
    const yaw = Math.atan2(c.direction[0], -c.direction[1]) * 180 / Math.PI;
    if (!view.shown) {
      view.pos = pos;
      view.yaw = yaw;
      view.shown = true;
      view.entity.enabled = true;
    } else {
      // Rute dihitung ulang saat pengguna bergerak: dihaluskan supaya chevron tidak melompat.
      view.pos = view.pos.map((v, i) => v + k * (pos[i] - v));
      view.yaw += k * ((((yaw - view.yaw) + 540) % 360) - 180);
    }
    view.entity.setLocalPosition(...view.pos);
    view.entity.setLocalEulerAngles(0, view.yaw, 0);
    view.material.opacity = 0.9 * c.alpha;
    view.material.update();
    used.add(slot);
  }
  markers.chevrons.forEach((view, i) => {
    if (!used.has(i) && view.shown) {
      view.shown = false;
      view.entity.enabled = false;
    }
  });
}

function initialize() {
  const app = new pc.Application(hud.scene, { graphicsDeviceOptions: { alpha: true } });
  app.setCanvasFillMode(pc.FILLMODE_NONE);
  app.setCanvasResolution(pc.RESOLUTION_AUTO);
  const camera = new pc.Entity("Kamera");
  camera.addComponent("camera", { clearColor: new pc.Color(0, 0, 0, 0), nearClip: 0.05, farClip: 100 });
  app.root.addChild(camera);
  const markers = createMarkers(app);
  let session = null;

  function started() {
    session = {
      abort: new AbortController(), nextCapture: 0, busy: false, navgraph: null,
      fps: null, fpsStart: null, frames: 0, imageLabel: "", batch: [],
      guard: createJumpGuard(), shown: null, blend: null, lastPose: null, speeds: null, motionSkips: 0,
      heights: [], epoch: 0, emulated: false, breaks: 0,
      intervalMs: FAST_INTERVAL_MS, worstFrameMs: 0, slowFrames: 0, lastApply: null,
    };
    const run = session;
    hud.session.textContent = `AR aktif, mode ${MODE} (v7, lancar)`;
    // Awal sesi dicatat supaya waktu sampai pin pertama bisa diukur dari log.
    log.push({ time: new Date().toISOString(), mode: "sesi", status: "mulai", version: "v7" });
    hud.end.hidden = false;
    for (const key of ["image", "inliers", "latency", "fps"]) hud[key].textContent = "Belum ada";
    hud.note.textContent = "Menunggu frame kamera.";
    void fetch("/navgraph", { signal: run.abort.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((graph) => { run.navgraph = graph; })
      .catch(() => {
        if (session === run) hud.note.textContent = "Navgraph gagal dimuat.";
      });
  }

  function guardSummary(g) {
    return {
      decision: g.decision, trust: g.trust, support: g.support, fixes: g.fixes, challengerSupport: g.challengerSupport,
      required: g.required, jumpM: g.jumpM, yawDiffDeg: g.yawDiffDeg, reason: g.reason, applied: g.applied,
    };
  }

  // Penjaga memutuskan; penanda bergeser halus ke penyelarasan anchor bila keputusan mengubahnya.
  function applyGuard(run, g, areaId, mapVersion) {
    run.lastApply = "ditahan";
    if (!["accepted", "confirmed"].includes(g.decision) || !g.applied) {
      const why = g.decision === "candidate"
        ? `penantang ${g.challengerSupport}/${g.required}, loncat ${g.jumpM.toFixed(1)} m`
        : (g.reason ?? g.decision);
      return `Koreksi ditahan (${why}). Pin tetap.`;
    }
    // Pin tampil begitu 2 fix kuat sepakat (frame sepakat batch multi ikut dihitung), tanpa menunggu sudut pandang baru.
    if (g.trust === "provisional" && g.fixes < 2) {
      run.lastApply = "tunggu";
      return "Posisi awal ditemukan, menunggu satu fix lagi untuk konfirmasi.";
    }
    const target = g.applied;
    // Zona diam (pola MultiSet): koreksi kecil tidak menggeser konten, jadi gerak konten hanya dari tracking HP.
    const cam = camera.getPosition();
    if (run.shown && markers.nav && !exceedsDeadband(run.shown, target, [cam.x, cam.y, cam.z])) {
      run.lastApply = "zona_diam";
      return `Koreksi kecil, konten tidak digeser. [${g.decision}, ${g.trust}, dukungan ${g.support}]`;
    }
    run.lastApply = "geser";
    run.blend = run.shown ? { from: run.shown, to: target, start: performance.now() } : null;
    if (!run.shown) {
      run.shown = target;
      setRootAlignment(markers.root, target);
    }
    const note = placeMarkers(markers, camera, target, run.navgraph, areaId, mapVersion);
    return `${note} [${g.decision}, ${g.trust}, dukungan ${g.support}]`;
  }

  // Tracking WebXR putus atau mengoreksi diri: anchor lama tidak berlaku. Reset penjaga, sembunyikan penanda,
  // dan buang hasil VPS yang masih dalam perjalanan (epoch berganti).
  function trackingBreak(run, reason) {
    run.epoch++;
    run.breaks++;
    run.guard.reset();
    run.heights = [];
    run.shown = null;
    run.blend = null;
    run.batch = [];
    run.intervalMs = FAST_INTERVAL_MS;
    run.nextCapture = 0;
    hideChevrons(markers);
    markers.nav = null;
    markers.pin.enabled = false;
    log.push({ time: new Date().toISOString(), mode: "tracking", status: reason, breaks: run.breaks });
    hud.download.disabled = false;
    hud.note.textContent = `Tracking berubah (${reason}). Melokalisasi ulang.`;
  }

  // Tinggi kamera VPS di atas lantai dipakai untuk menyaring fix yang salah (lihat QUALITY di lib).
  function qualityOf(run, inliers, poseBuilding) {
    const floorZ = run.navgraph?.floor_z;
    const heightM = Number.isFinite(floorZ) && poseBuilding?.position ? poseBuilding.position[2] - floorZ : null;
    if (heightM === null) return { ...fixQuality({ inliers, cameraHeightM: 1.5 }), heightM };
    const reference = run.heights.length >= 3 ? median(run.heights) : null;
    return { ...fixQuality({ inliers, cameraHeightM: heightM, referenceHeightM: reference }), heightM };
  }

  function rememberHeight(run, g, quality) {
    if (!["accepted", "confirmed"].includes(g.decision) || quality.heightM === null) return;
    run.heights.push(quality.heightM);
    if (run.heights.length > HEIGHT_WINDOW) run.heights.shift();
  }

  // Frame terlama dan jumlah frame > 50 ms sejak entri log sebelumnya (FPS rata-rata per detik menyembunyikan tersendat).
  function takeFrameStats(run) {
    const stats = { worstFrameMs: Math.round(run.worstFrameMs), slowFrames: run.slowFrames };
    run.worstFrameMs = 0;
    run.slowFrames = 0;
    return stats;
  }

  async function localizeMulti(run, batch) {
    const entry = {
      time: new Date().toISOString(), mode: "multi", width: batch[0].width, height: batch[0].height,
      sharpness: batch.map((f) => f.sharpness), status: null, inliers: null, latencyMs: null, accepted: false, fps: run.fps,
      poses: batch.map((f) => ({ position: f.poseXr.position, rotation: f.poseXr.rotation })),
      speeds: batch.map((f) => f.speeds), motionSkips: run.motionSkips,
      readMs: batch.map((f) => Math.round(f.readMs)), ...takeFrameStats(run),
    };
    const form = new FormData();
    form.append("frames", JSON.stringify(batch.map((f) => ({
      ...xrPoseToUnity(f.poseXr.position, f.poseXr.rotation), ...f.intrinsics,
    }))));
    batch.forEach((f, i) => form.append(`image_${i}`, f.jpeg, `frame${i}.jpg`));
    const start = performance.now();
    try {
      hud.note.textContent = `Mengirim ${batch.length} frame ke VPS.`;
      const response = await fetch("/localize-multi", { method: "POST", body: form, signal: run.abort.signal });
      const result = response.ok ? await response.json() : { status: `http_${response.status}` };
      entry.status = result.status ?? "respons_tidak_valid";
      entry.reason = result.reason ?? null;
      entry.framesAgreeing = result.frames_agreeing ?? null;
      entry.viewSpreadDeg = result.view_spread_deg ?? null;
      entry.frameInliers = result.frames?.map((f) => f.inliers) ?? null;
      entry.inliers = entry.frameInliers ? Math.max(...entry.frameInliers) : null;
      entry.viewDiverse = result.view_diverse ?? null;
      entry.frames = result.frames ?? null;
      const alignment = result.status === "ok" && result.alignment ? unityAlignmentToXr(result.alignment) : null;
      entry.proposed = alignment;
      // Penyelarasan per frame (kerangka spike) untuk memeriksa apakah frame terkuat ikut sepakat.
      const perFrame = (result.frames ?? []).map((f, i) => {
        const pb = f.pose_building, pose = batch[i]?.poseXr;
        return {
          inliers: f.inliers ?? 0, camPosXr: pose?.position,
          alignment: pb && pose ? solveYawTranslation(pose.position, pose.forward, pb.position, colmapForwardG(pb.rotation_xyzw)) : null,
        };
      });
      const strongestAgrees = alignment ? strongestFrameAgrees(perFrame, alignment) : false;
      const quality = qualityOf(run, entry.inliers, result.pose_building);
      entry.strongestAgrees = strongestAgrees;
      entry.quality = quality;
      if (session === run && run.epoch !== batch[0].epoch) {
        entry.status = "basi_tracking";
      } else if (session === run && alignment && (!strongestAgrees || !quality.ok)) {
        hud.note.textContent = `Hasil multi diabaikan (${!strongestAgrees ? "frame terkuat tidak sepakat" : quality.reason}).`;
      } else if (session === run && alignment) {
        const last = batch[batch.length - 1].poseXr;
        const g = run.guard.evaluateMulti({
          proposed: alignment, camPosXr: last.position, camYawDeg: headingDeg(last.forward),
          inliers: entry.inliers ?? 100, framesAgreeing: entry.framesAgreeing ?? 0, viewDiverse: !!entry.viewDiverse,
        });
        entry.guard = guardSummary(g);
        rememberHeight(run, g, quality);
        entry.accepted = ["accepted", "confirmed"].includes(g.decision);
        hud.note.textContent = applyGuard(run, g, result.area_id ?? null, result.map_version ?? null);
        entry.contentUpdate = run.lastApply;
      } else if (session === run) {
        hud.note.textContent = `Konsensus belum ada (${entry.reason ?? entry.status}). Arahkan HP pelan ke kiri atau kanan.`;
      }
    } catch {
      entry.status = run.abort.signal.aborted ? "sesi_berakhir" : "galat_permintaan";
      if (session === run) hud.note.textContent = "Permintaan lokalisasi gagal.";
    } finally {
      entry.latencyMs = performance.now() - start;
      log.push(entry);
      hud.download.disabled = false;
      if (session === run) {
        hud.inliers.textContent = entry.frameInliers?.join(" / ") ?? "Tidak tersedia";
        hud.latency.textContent = `${entry.latencyMs.toFixed(1)} ms`;
      }
    }
  }

  async function localize(run, frame) {
    const { width, height, intrinsics, poseXr, jpeg } = frame;
    const orientation = width > height ? "landscape" : width < height ? "portrait" : "persegi";
    const screenOrientation = screen.orientation?.type ?? null;
    const mismatch = screenOrientation && orientation !== "persegi" && !screenOrientation.startsWith(orientation);
    const entry = {
      time: new Date().toISOString(), width, height, orientation, screenOrientation, intrinsics,
      status: null, inliers: null, latencyMs: null, accepted: false, fps: run.fps,
      mode: "single", sharpness: frame.sharpness,
      pose: { position: poseXr.position, rotation: poseXr.rotation }, speeds: frame.speeds, motionSkips: run.motionSkips,
      readMs: Math.round(frame.readMs), ...takeFrameStats(run),
    };
    const imageLabel = `${width} × ${height} (${orientation})${mismatch ? ", berbeda dari layar" : ""}`;
    if (imageLabel !== run.imageLabel) {
      hud.image.textContent = imageLabel;
      run.imageLabel = imageLabel;
    }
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
    const start = performance.now();
    try {
      hud.note.textContent = "Mengirim frame ke VPS.";
      const response = await fetch("/localize", { method: "POST", body: form, signal: run.abort.signal });
      const result = response.ok ? await response.json() : { status: `http_${response.status}` };
      entry.status = result.status ?? "respons_tidak_valid";
      entry.inliers = Number.isFinite(result.inliers) ? result.inliers : null;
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
      const alignment = result.status === "ok" &&
        pose?.position?.length === 3 && pose.rotation_xyzw?.length === 4
        ? solveYawTranslation(poseXr.position, poseXr.forward, pose.position, colmapForwardG(pose.rotation_xyzw))
        : null;
      entry.proposed = alignment;
      const quality = qualityOf(run, entry.inliers, pose);
      entry.quality = quality;
      if (session === run && run.epoch !== frame.epoch) {
        entry.status = "basi_tracking";
      } else if (session === run && alignment && !quality.ok) {
        hud.note.textContent = `Fix diabaikan (${quality.reason}${quality.heightM !== null ? `, tinggi ${quality.heightM.toFixed(2)} m` : ""}).`;
      } else if (session === run && alignment) {
        const g = run.guard.evaluate({
          proposed: alignment, camPosXr: poseXr.position, camYawDeg: headingDeg(poseXr.forward),
          inliers: entry.inliers, ambiguous: !!result.ambiguous, outsidePrior: !!result.outside_prior,
        });
        entry.guard = guardSummary(g);
        rememberHeight(run, g, quality);
        entry.accepted = ["accepted", "confirmed"].includes(g.decision);
        hud.note.textContent = applyGuard(run, g, entry.areaId, entry.mapVersion);
        entry.contentUpdate = run.lastApply;
        run.intervalMs = correctionIntervalMs(g);
      } else if (session === run) {
        hud.note.textContent = `Pose belum diterima (${entry.status}). Periksa inlier dan arah kamera.`;
      }
    } catch {
      entry.status = run.abort.signal.aborted ? "sesi_berakhir" : "galat_permintaan";
      if (session === run) hud.note.textContent = "Permintaan lokalisasi gagal.";
    } finally {
      entry.latencyMs = performance.now() - start;
      // Jeda adaptif: 3 s sampai anchor stabil, 15 s sesudahnya, kembali 3 s bila fix gagal atau ditolak.
      if (!entry.guard) run.intervalMs = FAST_INTERVAL_MS;
      entry.nextIntervalMs = run.intervalMs;
      if (session === run && run.epoch === frame.epoch) run.nextCapture = frame.capturedAt + run.intervalMs;
      log.push(entry);
      hud.download.disabled = false;
      if (session === run) {
        hud.inliers.textContent = entry.inliers ?? "Tidak tersedia";
        hud.latency.textContent = `${entry.latencyMs.toFixed(1)} ms`;
      }
    }
  }

  function frame() {
    const run = session;
    if (!run) return;
    const now = performance.now();
    run.fpsStart ??= now;
    const elapsed = now - run.fpsStart;
    run.frames++;
    if (elapsed >= 1000) {
      run.fps = (run.frames - 1) * 1000 / elapsed;
      hud.fps.textContent = run.fps.toFixed(1);
      run.fpsStart = now;
      run.frames = 1;
    }
    const frameMs = run.lastFrameMs ? now - run.lastFrameMs : 0;
    run.worstFrameMs = Math.max(run.worstFrameMs, frameMs);
    if (frameMs > 50) run.slowFrames++;
    const dtS = Math.min(0.1, frameMs / 1000);
    run.lastFrameMs = now;
    if (run.blend) {
      const k = (now - run.blend.start) / BLEND_MS;
      run.shown = blendAlignment(run.blend.from, run.blend.to, k);
      setRootAlignment(markers.root, run.shown);
      if (k >= 1) run.blend = null;
    }
    updateChevrons(markers, camera, run.shown, now, dtS);
    const pose = tracking.currentPose();
    // Loncatan kecepatan hanya dicatat: uji v5 menunjukkan penyelarasan sebelum dan sesudahnya hanya beda 0,05 sampai
    // 1,15 m (setara derau fix), jadi reset penuh di sana hanya membuang waktu. Reset tetap untuk tracking hilang
    // dan event reset ruang referensi.
    if (pose && isTrackingJump(run.lastPose, pose)) {
      log.push({ time: new Date().toISOString(), mode: "tracking", status: "loncatan_pose_dicatat" });
    } else if (pose?.emulated && !run.emulated) {
      trackingBreak(run, "tracking_hilang");
    }
    run.emulated = !!pose?.emulated;
    run.speeds = pose && run.lastPose ? motionSpeeds(run.lastPose, pose) : null;
    run.lastPose = pose;
    if (run.emulated || run.busy || now < run.nextCapture) return;
    // Gerbang gerak: tunggu HP cukup diam supaya frame tidak buram (port FrameSelector native, 30 derajat/s, 0,8 m/s).
    if (!motionAllowsCapture(run.speeds)) {
      run.motionSkips++;
      if (run.motionSkips % 15 === 0) hud.note.textContent = "Tahan HP lebih stabil sebentar.";
      return;
    }
    const speeds = run.speeds;
    run.busy = true;
    // Readback mulai sebelum callback XR berakhir. Encode dan HTTP boleh selesai belakangan.
    void tracking.captureFrame()
      .then((captured) => {
        if (!captured || session !== run) return;
        captured.speeds = speeds;
        captured.epoch = run.epoch;
        captured.capturedAt = now;
        // Mode auto: batch multi hanya sampai fix pertama diterima penjaga, sesudahnya koreksi tunggal.
        const useMulti = MODE === "multi" || (MODE === "auto" && run.guard.trust === "none");
        if (!useMulti) {
          run.nextCapture = now + FAST_INTERVAL_MS;
          return localize(run, captured);
        }
        run.batch.push(captured);
        if (run.batch.length < MULTI_FRAMES) {
          run.nextCapture = now + MULTI_GAP_MS;
          hud.note.textContent = `Frame ${run.batch.length}/${MULTI_FRAMES}. Arahkan HP pelan ke kiri atau kanan.`;
          return;
        }
        const batch = run.batch;
        run.batch = [];
        run.nextCapture = now + FAST_INTERVAL_MS;
        return localizeMulti(run, batch);
      })
      .catch((error) => {
        run.nextCapture = now + FAST_INTERVAL_MS;
        if (session === run) hud.note.textContent = `Frame gagal diambil (${error.message}).`;
      })
      .finally(() => { run.busy = false; });
  }

  function ended() {
    session?.abort.abort();
    session = null;
    hideChevrons(markers);
    markers.nav = null;
    markers.pin.enabled = false;
    hud.end.hidden = true;
    hud.start.disabled = !tracking.available();
    hud.session.textContent = "Sesi berakhir";
  }

  function available(supported) {
    hud.start.disabled = !supported || !!session;
    if (!session) hud.session.textContent = supported ? "Siap memulai AR" : "AR tidak tersedia";
  }

  const tracking = createTracking(app, camera, hud.overlay, {
    started, frame, ended, available,
    trackingBreak(reason) {
      if (session) trackingBreak(session, reason);
    },
    error(message) {
      hud.session.textContent = "Sesi tidak siap";
      hud.note.textContent = message;
      hud.start.disabled = !tracking.available();
    },
  });
  app.start();
  available(tracking.available());
  hud.start.addEventListener("click", () => {
    hud.start.disabled = true;
    hud.session.textContent = "Memulai sesi AR";
    tracking.start();
  });
  hud.end.addEventListener("click", () => tracking.end());
}

hud.download.addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(log, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "spike-webxr.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
try {
  initialize();
} catch {
  hud.session.textContent = "WebGL tidak tersedia";
}
