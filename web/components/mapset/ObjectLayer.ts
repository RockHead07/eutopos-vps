import * as pc from "playcanvas";
import { buildingToPlayCanvas, playCanvasToBuilding } from "@/lib/splatAxes";
import { clampYaw } from "@/lib/navbake/editorLogic";
import type { SetObject } from "@/lib/mapset/content";
import type { GizmoMode } from "@/lib/editorUi";

type Item = { entity: pc.Entity; material: pc.StandardMaterial; instance: pc.MeshInstance };
export function objectLayer(root: pc.Entity) {
  const records = new Map<string, Item>();
  const hits = new Map<pc.MeshInstance, string>();

  function create(o: SetObject) {
    const entity = new pc.Entity(o.name);
    const material = new pc.StandardMaterial();
    material.useLighting = false;
    material.blendType = pc.BLEND_NORMAL;
    material.depthWrite = false;
    material.cull = pc.CULLFACE_NONE;
    entity.addComponent("render", { type: "box", material });
    const instance = entity.render!.meshInstances[0];
    root.addChild(entity);
    hits.set(instance, o.id);
    const item = { entity, material, instance };
    records.set(o.id, item);
    return item;
  }

  function sync(objects: SetObject[], hidden: ReadonlySet<string>, selected: string | null, dragging: pc.Entity | undefined, pick: boolean) {
    const active = new Set(objects.map(o => o.id));
    for (const [id, r] of records) {
      if (active.has(id) || r.entity === dragging) continue;
      hits.delete(r.instance);
      r.entity.destroy();
      r.material.destroy();
      records.delete(id);
    }
    for (const o of objects) {
      const { entity, material, instance } = records.get(o.id) ?? create(o);
      if (entity === dragging) continue;
      entity.enabled = !hidden.has(o.id);
      instance.pick = pick;
      material.emissive.fromString(o.role === "walkable" ? "#59d994" : o.role === "obstacle" || o.role === "no_walk" ? "#eb675e" : "#639fea");
      material.opacity = selected === o.id ? 0.72 : 0.4;
      material.update();
      entity.setPosition(buildingToPlayCanvas(new pc.Vec3(...o.center)));
      entity.setEulerAngles(0, o.yaw_deg, 0);
      entity.setLocalScale(o.size[0], o.shape === "plane" ? 0.04 : o.size[2], o.size[1]);
    }
  }
  return { hits, sync, get: (id: string) => records.get(id)?.entity };
}

// Batas dan pembulatan sama dengan transformPatch editor area.
export function transformed(entity: pc.Entity, before: SetObject, mode: GizmoMode, floorZ: number): SetObject {
  const round = (n: number) => Math.round(n * 10000) / 10000;
  if (mode === "move") {
    const p = playCanvasToBuilding(entity.getPosition());
    return { ...before, center: [round(p.x), round(p.y), before.shape === "plane" ? floorZ : round(p.z)] };
  }
  if (mode === "rotate") {
    const q = entity.getRotation();
    const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
    return { ...before, yaw_deg: clampYaw(round(yaw * 180 / Math.PI)) };
  }
  const { x, y, z } = entity.getLocalScale();
  const snap = (value: number, base: number, max: number) =>
    Math.abs(value - base) < 0.0001 ? base : Math.max(0.1, Math.min(max, Math.round(value * 10) / 10));
  return { ...before, size: [snap(x, before.size[0], 100), snap(z, before.size[1], 100),
    before.shape === "plane" ? 0 : snap(y, before.size[2], 20)] };
}
