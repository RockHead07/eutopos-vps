import * as pc from "playcanvas";

export type CutMesh = {
  mesh: pc.Mesh;
  instances: pc.MeshInstance[];
  original: number[];
  heights: Float32Array;
};

export function ceilingMeshes(entity: pc.Entity): CutMesh[] {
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

export function cutCeiling(cuts: CutMesh[], ceiling: number) {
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
