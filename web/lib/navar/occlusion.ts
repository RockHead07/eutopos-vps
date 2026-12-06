// Oklusi dengan mesh penghalang peta (/occluder.bin), seperti OccluderView.cs native: mesh digambar hanya ke buffer
// kedalaman di layer tersendiri SEBELUM layer dunia, sehingga pin dan chevron di balik pilar atau dinding tertutup.
// Mesh tidak memuat lantai, jadi chevron di lantai hanya diuji terhadap pilar dan dinding (spec 5.2b).
// Mode debug (?occluder=debug atau tombol "Lihat penghalang") menampilkan mesh oranye transparan seperti native.
// Layer yang sama dipakai pass kedalaman kamera (depthOcclusion.ts).
import * as pc from "playcanvas";
import type { OccluderMesh } from "@/lib/navcore/occluder";

export type OcclusionView = {
  readonly layer: pc.Layer;
  show(mesh: OccluderMesh): void;
  setEnabled(enabled: boolean): void;
  /** Ganti tampilan saat berjalan: depth-only (false) atau oranye transparan (true). */
  setDebug(on: boolean): void;
};

function occluderMaterial(debug: boolean): pc.StandardMaterial {
  const material = new pc.StandardMaterial();
  material.useLighting = false;
  material.cull = pc.CULLFACE_NONE;
  if (debug) {
    material.diffuse = new pc.Color(0, 0, 0);
    material.emissive = new pc.Color(1, 0.45, 0.1);
    material.opacity = 0.35;
    material.blendType = pc.BLEND_NORMAL;
    material.depthWrite = true;
  } else {
    material.redWrite = false;
    material.greenWrite = false;
    material.blueWrite = false;
    material.alphaWrite = false;
    material.depthWrite = true;
  }
  material.update();
  return material;
}

export function createOcclusion(app: pc.Application, camera: pc.Entity, parent: pc.Entity, debug: boolean): OcclusionView {
  const layers = app.scene.layers;
  const world = layers.getLayerById(pc.LAYERID_WORLD)!;
  const layer = new pc.Layer({ name: "Penghalang" });
  layers.insert(layer, layers.getOpaqueIndex(world));
  camera.camera!.layers = [layer.id, ...camera.camera!.layers];

  const materials = { hidden: occluderMaterial(false), shown: occluderMaterial(true) };
  let instance: pc.MeshInstance | null = null;
  let showing = debug;

  const entity = new pc.Entity("Mesh penghalang");
  entity.enabled = false;
  parent.addChild(entity);
  let loaded = false;
  let wanted = false;

  return {
    layer,
    show(occluder) {
      const mesh = new pc.Mesh(app.graphicsDevice);
      mesh.setPositions(occluder.positionsXr);
      mesh.setIndices(occluder.indices);
      mesh.update();
      instance = new pc.MeshInstance(mesh, showing ? materials.shown : materials.hidden);
      entity.addComponent("render", { meshInstances: [instance], layers: [layer.id] });
      loaded = true;
      entity.enabled = wanted;
    },
    setEnabled(enabled) {
      wanted = enabled;
      entity.enabled = enabled && loaded;
    },
    setDebug(on) {
      showing = on;
      if (instance) instance.material = on ? materials.shown : materials.hidden;
    },
  };
}

/** Salinan x-ray pin: tampil samar hanya di bagian yang tertutup penghalang (seperti shader XRayTint native). */
export function xrayMaterial(color: pc.Color, alpha = 0.45): pc.StandardMaterial {
  const material = new pc.StandardMaterial();
  material.useLighting = false;
  material.diffuse = new pc.Color(0, 0, 0);
  material.emissive = color;
  material.opacity = alpha;
  material.blendType = pc.BLEND_NORMAL;
  material.depthWrite = false;
  material.depthFunc = pc.FUNC_GREATER;
  material.update();
  return material;
}
