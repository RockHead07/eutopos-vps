// Lapisan chevron rute: persegi bertekstur di lantai yang mengalir ke tujuan. Gambar dari gaya rute (bentuk V
// RouteView native bila tidak ada gambar kustom), ukuran, warna, jarak, dan kecepatan dari route-style.json.
// Posisi dari flowChevrons3 (identitas stabil, memudar masuk dan keluar), jadi alirannya kontinu tanpa sentakan.
import * as pc from "playcanvas";
import { gToXr, type Vec3 } from "@/lib/navcore/frame";
import { depthBiasScale, grazingBiasM } from "@/lib/navcore/depth";
import { flowChevrons3 } from "@/lib/navcore/route";
import { DEFAULT_ROUTE_STYLE, type ChevronStyle } from "@/lib/navcore/routeStyle";

const MIN_AHEAD_M = 0.5;
const FADE_NEAR_M = 0.8;
const FADE_GOAL_M = 0.6;
const FOLLOW = 10;
const FLOOR_LIFT_M = 0.03;
const SLOPE_LIFT_M = 0.15;
const SLOPED_DZ = 0.01;
const ARM_M = 0.18;

type View = { entity: pc.Entity; material: pc.StandardMaterial; shown: boolean; pos: Vec3; yaw: number; pitch: number };

export type ChevronLayer = {
  /** Terapkan gaya; imageUrl null = bentuk V native. Gambar gagal dimuat jatuh ke bentuk V. */
  applyStyle(style: ChevronStyle, imageUrl: string | null): void;
  /** cameraLocal: posisi kamera di kerangka induk, untuk bias kedalaman 0,20 sampai 1,50 m seperti native; null = tanpa bias. */
  update(points: readonly Vec3[] | null, nowMs: number, dtS: number, cameraLocal: Vec3 | null): void;
  hide(): void;
};

// Persegi 1 x 1 di bidang lantai XZ, maju ke +Z. Tekstur tanpa flipY (baris atas gambar di v = 0): sisi depan (+Z)
// memakai v = 0, jadi ujung panah di sisi atas gambar menunjuk arah jalan. Dilihat dari atas dengan depan ke atas
// layar, kanan layar adalah -X, jadi u = 0 di x = +0,5 supaya gambar tidak tercermin.
function floorQuad(device: pc.GraphicsDevice): pc.Mesh {
  const mesh = new pc.Mesh(device);
  mesh.setPositions([0.5, 0, 0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, -0.5]);
  mesh.setUvs(0, [0, 0, 1, 0, 1, 1, 0, 1]);
  mesh.setIndices([0, 1, 2, 0, 2, 3]);
  mesh.update();
  return mesh;
}

// Bentuk V native (RouteView.BuildChevron) digambar putih ke kanvas; warna gaya mewarnainya lewat emissive.
function nativeChevronTexture(device: pc.GraphicsDevice, style: ChevronStyle): pc.Texture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d")!;
  const hl = style.lengthM / 2, hw = style.widthM / 2, notch = hl - 0.28 * (style.lengthM / 0.5);
  const arm = ARM_M * (style.widthM / 0.55);
  const px = (x: number, z: number): [number, number] => [(x + hw) / (2 * hw) * size, (hl - z) / (2 * hl) * size];
  context.fillStyle = "#ffffff";
  context.beginPath();
  const points: [number, number][] = [[0, hl], [hw, -hl], [hw - arm, -hl], [0, notch], [-(hw - arm), -hl], [-hw, -hl]];
  points.forEach(([x, z], i) => (i === 0 ? context.moveTo(...px(x, z)) : context.lineTo(...px(x, z))));
  context.closePath();
  context.fill();
  const texture = new pc.Texture(device, {
    width: size, height: size, format: pc.PIXELFORMAT_RGBA8, mipmaps: true,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE,
  });
  texture.setSource(canvas);
  return texture;
}

export function createChevronLayer(app: pc.Application, parent: pc.Entity, onLog?: (status: string) => void): ChevronLayer {
  const device = app.graphicsDevice;
  let style: ChevronStyle = DEFAULT_ROUTE_STYLE.chevron;
  let views: View[] = [];
  let ownTexture: pc.Texture | null = null;

  function build(texture: pc.Texture) {
    for (const view of views) view.entity.destroy();
    views = [];
    // Mesh baru tiap bangun ulang: PlayCanvas menghancurkan mesh saat MeshInstance terakhir yang memakainya dihancurkan.
    const quad = floorQuad(device);
    const color = new pc.Color().fromString(style.color);
    const pool = Math.ceil(style.maxAheadM / style.spacingM) + 2;
    for (let i = 0; i < pool; i++) {
      const m = new pc.StandardMaterial();
      m.useLighting = false;
      m.diffuse = new pc.Color(0, 0, 0);
      m.emissive = color;
      m.emissiveMap = texture;
      m.opacityMap = texture;
      m.opacityMapChannel = "a";
      m.blendType = pc.BLEND_NORMAL;
      m.depthWrite = false;
      m.cull = pc.CULLFACE_NONE;
      m.opacity = style.opacity;
      m.update();
      const entity = new pc.Entity(`Chevron ${i}`);
      entity.addComponent("render", { meshInstances: [new pc.MeshInstance(quad, m)] });
      entity.setLocalScale(style.widthM, 1, style.lengthM);
      entity.enabled = false;
      parent.addChild(entity);
      views.push({ entity, material: m, shown: false, pos: [0, 0, 0], yaw: 0, pitch: 0 });
    }
  }

  function useNative() {
    ownTexture?.destroy();
    ownTexture = nativeChevronTexture(device, style);
    build(ownTexture);
  }

  useNative();

  return {
    applyStyle(next, imageUrl) {
      style = next;
      if (!imageUrl) {
        useNative();
        return;
      }
      app.assets.loadFromUrl(imageUrl, "texture", (error, asset) => {
        if (error || !asset?.resource) {
          onLog?.(`gambar_chevron_gagal: ${String(error ?? "kosong")}`);
          useNative();
          return;
        }
        const texture = asset.resource as pc.Texture;
        texture.addressU = pc.ADDRESS_CLAMP_TO_EDGE;
        texture.addressV = pc.ADDRESS_CLAMP_TO_EDGE;
        build(texture);
      });
    },
    hide() {
      for (const view of views) {
        view.entity.enabled = false;
        view.shown = false;
      }
    },
    update(points, nowMs, dtS, cameraLocal) {
      const placed = flowChevrons3(points, {
        spacingM: style.spacingM, flowM: nowMs / 1000 * style.flowSpeedMps, maxAheadM: style.maxAheadM,
        fadeFarM: style.fadeM, fadeNearM: FADE_NEAR_M, fadeGoalM: FADE_GOAL_M, minAheadM: MIN_AHEAD_M,
      });
      const k = 1 - Math.exp(-FOLLOW * dtS);
      const used = new Set<number>();
      const n = views.length;
      for (const c of placed) {
        const slot = ((c.id % n) + n) % n;
        const view = views[slot];
        const lift = Math.abs(c.direction[2]) > SLOPED_DZ ? SLOPE_LIFT_M : FLOOR_LIFT_M;
        const pos = gToXr([c.position[0], c.position[1], c.position[2] + lift]);
        const horiz = Math.hypot(c.direction[0], c.direction[1]);
        const yaw = horiz > 1e-6 ? Math.atan2(c.direction[0], -c.direction[1]) * 180 / Math.PI : view.yaw;
        // Sumbu +Z persegi panah menghadap maju; putaran X negatif mengangkat ujung panah ke +Y saat ruas naik.
        const pitch = -Math.asin(Math.max(-1, Math.min(1, c.direction[2]))) * 180 / Math.PI;
        if (!view.shown) {
          view.pos = pos;
          view.yaw = yaw;
          view.pitch = pitch;
          view.shown = true;
          view.entity.enabled = true;
        } else {
          // Rute dihitung ulang saat pengguna bergerak: dihaluskan supaya chevron tidak melompat.
          view.pos = [0, 1, 2].map((i) => view.pos[i] + k * (pos[i] - view.pos[i])) as Vec3;
          view.yaw += k * ((((yaw - view.yaw) + 540) % 360) - 180);
          view.pitch += k * (pitch - view.pitch);
        }
        // Bias kedalaman (EutoposRouteArrow.shader native): maju ke kamera 0,20 sampai 1,50 m (membesar saat sudut
        // pandang landai) dengan skala sebanding, jadi tampak sama di layar tetapi tidak tertelan lantai atau mesh.
        const bias = cameraLocal ? depthBiasScale(view.pos, cameraLocal, grazingBiasM(view.pos, cameraLocal)) : 1;
        const shown = cameraLocal ? view.pos.map((v, i) => cameraLocal[i] + (v - cameraLocal[i]) * bias) as Vec3 : view.pos;
        view.entity.setLocalPosition(...shown);
        view.entity.setLocalScale(style.widthM * bias, 1, style.lengthM * bias);
        view.entity.setLocalEulerAngles(view.pitch, view.yaw, 0);
        view.material.opacity = style.opacity * c.alpha;
        view.material.update();
        used.add(slot);
      }
      views.forEach((view, i) => {
        if (!used.has(i) && view.shown) {
          view.shown = false;
          view.entity.enabled = false;
        }
      });
    },
  };
}
