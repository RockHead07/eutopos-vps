// Pin POI 3D untuk tujuan terpilih: model Map Pointer (sama dengan native PoiPin.cs, CC BY 4.0, lihat
// public/models/map-pointer.LICENSE.md) melayang dengan ujung 0,75 m di atas lantai, bergoyang, selalu menghadap
// pengguna, dengan label "nama, jarak" yang selalu terlihat. Jatuh ke bola oranye bila model gagal dimuat.
import * as pc from "playcanvas";
import type { Vec3 } from "@/lib/navcore/frame";
import { bobOffsetM, formatPoiLabel, labelMetresPerPixel, POI_PIN, pointerScale, tipOffsetY } from "@/lib/navcore/poi";
import { xrayMaterial } from "./occlusion";

export const MAP_POINTER_URL = "/models/map-pointer.glb";
const BALL_M = 0.2;
const FALLBACK_LABEL_CLEARANCE_M = 0.18;
const ORANGE = new pc.Color(0.878, 0.478, 0.18);

export type PoiPinView = {
  /** Posisi ujung penunjuk di kerangka akar (gedung bersumbu XR). */
  place(tipLocal: Vec3, name: string): void;
  hide(): void;
  /** Tiap frame selama pin tampil: goyang, menghadap kamera, skala label, teks paling cepat 5 kali per detik. */
  update(nowMs: number, cameraWorld: Vec3, distanceM: number): void;
  readonly visible: boolean;
  readonly modelState: "loading" | "model" | "fallback";
};

function labelQuad(device: pc.GraphicsDevice): pc.Mesh {
  // Persegi 1 x 1 di bidang XY, terbaca dari sisi +Z. Tekstur kanvas diunggah tanpa flipY (baris atas gambar di
  // v = 0), jadi sudut atas persegi memakai v = 0 supaya teks tegak (diperiksa lewat pratinjau ?preview=1).
  const mesh = new pc.Mesh(device);
  mesh.setPositions([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);
  mesh.setUvs(0, [0, 1, 1, 1, 1, 0, 0, 0]);
  mesh.setIndices([0, 1, 2, 0, 2, 3]);
  mesh.update();
  return mesh;
}

export function createPoiPin(app: pc.Application, parent: pc.Entity, onLog?: (status: string) => void): PoiPinView {
  const device = app.graphicsDevice;
  const root = new pc.Entity("Pin tujuan");
  const marker = new pc.Entity("Penunjuk");
  root.addChild(marker);
  root.enabled = false;
  parent.addChild(root);

  let labelLiftM = POI_PIN.pointerHeightM + POI_PIN.labelClearanceM;
  let modelState: PoiPinView["modelState"] = "loading";
  let tip: Vec3 = [0, 0, 0];
  let name = "";
  let lastTextMs = -Infinity;
  let lastText = "";

  function useFallback(reason: string) {
    if (modelState === "model") return;
    modelState = "fallback";
    const ball = new pc.Entity("Bola cadangan");
    const m = new pc.StandardMaterial();
    m.useLighting = false;
    m.diffuse = new pc.Color(0, 0, 0);
    m.emissive = ORANGE;
    m.update();
    ball.addComponent("render", { type: "sphere", material: m });
    ball.setLocalScale(BALL_M, BALL_M, BALL_M);
    ball.setLocalPosition(0, BALL_M / 2, 0);
    marker.addChild(ball);
    const xray = new pc.Entity("Bola x-ray");
    xray.addComponent("render", { type: "sphere", material: xrayMaterial(ORANGE) });
    xray.setLocalScale(BALL_M, BALL_M, BALL_M);
    xray.setLocalPosition(0, BALL_M / 2, 0);
    marker.addChild(xray);
    labelLiftM = BALL_M + FALLBACK_LABEL_CLEARANCE_M;
    onLog?.(`model_pin_cadangan: ${reason}`);
  }

  app.assets.loadFromUrl(MAP_POINTER_URL, "container", (error, asset) => {
    if (error || !asset) {
      useFallback(String(error ?? "aset kosong"));
      return;
    }
    const model = (asset.resource as pc.ContainerResource).instantiateRenderEntity();
    let minY = Infinity, maxY = -Infinity;
    for (const render of model.findComponents("render") as pc.RenderComponent[]) {
      for (const instance of render.meshInstances) {
        if (!instance.mesh) continue;
        const box = instance.mesh.aabb;
        minY = Math.min(minY, box.center.y - box.halfExtents.y);
        maxY = Math.max(maxY, box.center.y + box.halfExtents.y);
      }
    }
    const scale = pointerScale(maxY - minY, POI_PIN.pointerHeightM);
    if (scale <= 0) {
      model.destroy();
      useFallback("batas model tidak sah");
      return;
    }
    model.setLocalScale(scale, scale, scale);
    model.setLocalPosition(0, tipOffsetY(minY, scale), 0);
    marker.addChild(model);
    // Salinan x-ray: mesh yang sama, tampil samar oranye hanya di bagian yang tertutup penghalang.
    const xray = model.clone() as pc.Entity;
    const tint = xrayMaterial(ORANGE);
    for (const render of xray.findComponents("render") as pc.RenderComponent[]) {
      for (const instance of render.meshInstances) instance.material = tint;
    }
    marker.addChild(xray);
    modelState = "model";
  });

  // Label: kanvas 420 x 110 (sama dengan kanvas dunia native) sebagai tekstur, selalu di depan (tanpa uji kedalaman).
  const [labelW, labelH] = POI_PIN.labelPx;
  const canvas = document.createElement("canvas");
  canvas.width = labelW;
  canvas.height = labelH;
  const context = canvas.getContext("2d")!;
  // Label selalu diperkecil di layar (sekitar 0,2 rad), jadi mipmap yang menghilangkan kesan burik saat label jauh.
  // Ketajaman di layar HP ditentukan resolusi framebuffer (lihat ?fb=native di session.ts).
  const texture = new pc.Texture(device, {
    width: labelW, height: labelH, format: pc.PIXELFORMAT_RGBA8, mipmaps: true, anisotropy: 4,
    minFilter: pc.FILTER_LINEAR_MIPMAP_LINEAR, magFilter: pc.FILTER_LINEAR,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE,
  });
  texture.setSource(canvas);
  const labelMaterial = new pc.StandardMaterial();
  labelMaterial.useLighting = false;
  labelMaterial.diffuse = new pc.Color(0, 0, 0);
  labelMaterial.emissive = new pc.Color(1, 1, 1);
  labelMaterial.emissiveMap = texture;
  labelMaterial.opacityMap = texture;
  labelMaterial.opacityMapChannel = "a";
  labelMaterial.blendType = pc.BLEND_NORMAL;
  labelMaterial.depthTest = false;
  labelMaterial.depthWrite = false;
  labelMaterial.cull = pc.CULLFACE_NONE;
  labelMaterial.update();
  const label = new pc.Entity("Label");
  label.addComponent("render", { meshInstances: [new pc.MeshInstance(labelQuad(device), labelMaterial)] });
  root.addChild(label);

  function drawText(text: string) {
    context.clearRect(0, 0, labelW, labelH);
    context.fillStyle = "rgba(0, 0, 0, 0.55)";
    context.fillRect(0, 0, labelW, labelH);
    context.fillStyle = "#ffffff";
    context.font = "44px sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, labelW / 2, labelH / 2, labelW - 24);
    texture.upload();
  }

  return {
    get visible() { return root.enabled; },
    get modelState() { return modelState; },
    place(tipLocal, targetName) {
      tip = tipLocal;
      name = targetName;
      root.enabled = true;
    },
    hide() {
      root.enabled = false;
    },
    update(nowMs, cameraWorld, distanceM) {
      if (!root.enabled) return;
      const bob = bobOffsetM(nowMs / 1000);
      marker.setLocalPosition(tip[0], tip[1] + bob, tip[2]);
      label.setLocalPosition(tip[0], tip[1] + bob + labelLiftM, tip[2]);
      const p = label.getPosition();
      const dx = cameraWorld[0] - p.x, dy = cameraWorld[1] - p.y, dz = cameraWorld[2] - p.z;
      // Hanya yaw: penunjuk dan label tetap tegak. Muka label (+Z) dan penunjuk menghadap kamera.
      if (dx * dx + dz * dz > 1e-6) {
        const yaw = Math.atan2(dx, dz) * 180 / Math.PI;
        marker.setEulerAngles(0, yaw, 0);
        label.setEulerAngles(0, yaw, 0);
      }
      const perPixel = labelMetresPerPixel(Math.hypot(dx, dy, dz));
      label.setLocalScale(labelW * perPixel, labelH * perPixel, 1);
      if (nowMs - lastTextMs >= POI_PIN.textEveryMs) {
        lastTextMs = nowMs;
        const text = formatPoiLabel(name, distanceM);
        if (text !== lastText) {
          lastText = text;
          drawText(text);
        }
      }
    },
  };
}
