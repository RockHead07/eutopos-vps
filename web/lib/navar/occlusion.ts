// Oklusi dengan mesh penghalang peta (/occluder.bin), seperti OccluderView.cs native: mesh digambar hanya ke buffer
// kedalaman di layer tersendiri SEBELUM layer dunia, sehingga pin dan chevron di balik pilar atau dinding tertutup.
// Mesh tidak memuat lantai, jadi chevron di lantai hanya diuji terhadap pilar dan dinding (spec 5.2b).
// Mode debug (?occluder=debug) menampilkan mesh sebagai oranye transparan, sama dengan tampilan debug native.
import * as pc from "playcanvas";
import type { OccluderMesh } from "@/lib/navcore/occluder";

export type OcclusionView = { show(mesh: OccluderMesh): void; setEnabled(enabled: boolean): void };

export function createOcclusion(app: pc.Application, camera: pc.Entity, parent: pc.Entity, debug: boolean): OcclusionView {
  const layers = app.scene.layers;
  const world = layers.getLayerById(pc.LAYERID_WORLD)!;
  const layer = new pc.Layer({ name: "Penghalang" });
  layers.insert(layer, layers.getOpaqueIndex(world));
  camera.camera!.layers = [layer.id, ...camera.camera!.layers];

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

  const entity = new pc.Entity("Mesh penghalang");
  entity.enabled = false;
  parent.addChild(entity);
  let loaded = false;
  let wanted = false;

  return {
    show(occluder) {
      const mesh = new pc.Mesh(app.graphicsDevice);
      mesh.setPositions(occluder.positionsXr);
      mesh.setIndices(occluder.indices);
      mesh.update();
      entity.addComponent("render", { meshInstances: [new pc.MeshInstance(mesh, material)], layers: [layer.id] });
      loaded = true;
      entity.enabled = wanted;
    },
    setEnabled(enabled) {
      wanted = enabled;
      entity.enabled = enabled && loaded;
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
