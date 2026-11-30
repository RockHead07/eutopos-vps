/** Parser GLB v2 murni ke posisi kerangka G dan indeks segitiga, tanpa dependensi eksternal. */

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"
const TOL = 1e-9;

const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const IDENTITY_ROTATION = [0, 0, 0, 1];
const IDENTITY_SCALE = [1, 1, 1];
const IDENTITY_TRANSLATION = [0, 0, 0];

type GltfNode = {
  mesh?: number;
  children?: number[];
  matrix?: unknown;
  rotation?: unknown;
  scale?: unknown;
  translation?: unknown;
};

type GltfPrimitive = {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
};

type GltfAccessor = {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
};

type GltfBufferView = {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
};

type GltfDoc = {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GltfNode[];
  meshes?: { primitives?: GltfPrimitive[] }[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
};

function closeVec(val: unknown, target: number[]): boolean {
  if (!Array.isArray(val) || val.length !== target.length) return false;
  for (let i = 0; i < target.length; i++) {
    const x = val[i];
    if (typeof x !== "number" || !Number.isFinite(x) || Math.abs(x - target[i]) > TOL) {
      return false;
    }
  }
  return true;
}

function validateNodeTransforms(nodes: GltfNode[]): void {
  for (const node of nodes) {
    if (node.matrix !== undefined && !closeVec(node.matrix, IDENTITY_MATRIX)) {
      throw new Error("non-identity node matrix");
    }
    if (node.rotation !== undefined && !closeVec(node.rotation, IDENTITY_ROTATION)) {
      throw new Error("non-identity node rotation");
    }
    if (node.scale !== undefined && !closeVec(node.scale, IDENTITY_SCALE)) {
      throw new Error("non-identity node scale");
    }
    if (node.translation !== undefined && !closeVec(node.translation, IDENTITY_TRANSLATION)) {
      throw new Error("non-identity node translation");
    }
  }
}

function collectSceneMeshIndices(gltf: GltfDoc): number[] {
  const meshes = gltf.meshes ?? [];
  const nodes = gltf.nodes ?? [];
  const scenes = gltf.scenes ?? [];
  if (scenes.length === 0) {
    return meshes.map((_, idx) => idx);
  }
  const sceneIdx = gltf.scene ?? 0;
  const scene = scenes[sceneIdx];
  if (!scene) {
    throw new Error("invalid scene index in GLB");
  }
  const out: number[] = [];
  const stack: number[] = [...(scene.nodes ?? [])].reverse();
  const visited = new Set<number>();
  while (stack.length > 0) {
    const ni = stack.pop() as number;
    if (visited.has(ni)) continue;
    visited.add(ni);
    const node = nodes[ni];
    if (!node) throw new Error(`invalid node index: ${ni}`);
    if (node.mesh !== undefined) {
      if (node.mesh < 0 || node.mesh >= meshes.length) {
        throw new Error(`invalid mesh index: ${node.mesh}`);
      }
      out.push(node.mesh);
    }
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }
  return out;
}

/** Ekstrak semua segitiga GLB v2 menjadi posisi di kerangka G `(x, -z, y)` dan indeks uint32. */
export function glbTriangles(buf: ArrayBuffer): {
  positionsG: Float32Array;
  indices: Uint32Array;
} {
  if (buf.byteLength < 20) throw new Error("not a GLB v2 file");
  const view = new DataView(buf);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const totalLen = view.getUint32(8, true);
  if (magic !== GLB_MAGIC || version !== 2 || totalLen < 20 || totalLen > buf.byteLength) {
    throw new Error("not a GLB v2 file");
  }

  const jsonLen = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== CHUNK_JSON || 20 + jsonLen > totalLen) {
    throw new Error("first GLB chunk is not JSON");
  }

  let gltf: GltfDoc;
  try {
    const text = new TextDecoder("utf-8").decode(new Uint8Array(buf, 20, jsonLen));
    gltf = JSON.parse(text) as GltfDoc;
  } catch {
    throw new Error("invalid GLB JSON chunk");
  }
  if (!gltf || typeof gltf !== "object") throw new Error("invalid GLB JSON chunk");

  let binStart = -1;
  let binLen = 0;
  let offset = 20 + jsonLen;
  while (offset + 8 <= totalLen) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    if (offset + 8 + chunkLen > totalLen) throw new Error("truncated GLB chunk");
    if (chunkType === CHUNK_BIN) {
      binStart = offset + 8;
      binLen = chunkLen;
      break;
    }
    offset += 8 + chunkLen;
  }
  if (binStart < 0) throw new Error("GLB missing BIN chunk");
  const binEnd = binStart + binLen;

  validateNodeTransforms(gltf.nodes ?? []);

  const accessors = gltf.accessors ?? [];
  const bufferViews = gltf.bufferViews ?? [];
  const meshes = gltf.meshes ?? [];
  const meshIndices = collectSceneMeshIndices(gltf);

  const prims: {
    posAcc: GltfAccessor;
    posBv: GltfBufferView;
    idxAcc?: GltfAccessor;
    idxBv?: GltfBufferView;
  }[] = [];

  let totalVerts = 0;
  let totalIndices = 0;

  for (const mi of meshIndices) {
    const mesh = meshes[mi];
    for (const prim of mesh.primitives ?? []) {
      const mode = prim.mode ?? 4;
      if (mode !== 4) throw new Error(`unsupported primitive mode: ${mode}`);
      const posIdx = prim.attributes?.POSITION;
      if (posIdx === undefined) throw new Error("primitive missing POSITION attribute");
      const posAcc = accessors[posIdx];
      if (!posAcc || posAcc.componentType !== 5126 || posAcc.type !== "VEC3") {
        throw new Error("POSITION accessor must be FLOAT VEC3");
      }
      if (posAcc.bufferView === undefined || !bufferViews[posAcc.bufferView]) {
        throw new Error("POSITION accessor missing bufferView");
      }
      const posBv = bufferViews[posAcc.bufferView];

      let idxAcc: GltfAccessor | undefined;
      let idxBv: GltfBufferView | undefined;
      if (prim.indices !== undefined) {
        idxAcc = accessors[prim.indices];
        if (!idxAcc || idxAcc.bufferView === undefined || !bufferViews[idxAcc.bufferView]) {
          throw new Error("invalid indices accessor");
        }
        if (
          idxAcc.componentType !== 5121 &&
          idxAcc.componentType !== 5123 &&
          idxAcc.componentType !== 5125
        ) {
          throw new Error(`unsupported index componentType: ${idxAcc.componentType}`);
        }
        idxBv = bufferViews[idxAcc.bufferView];
        totalIndices += idxAcc.count;
      } else {
        totalIndices += posAcc.count;
      }
      totalVerts += posAcc.count;
      prims.push({ posAcc, posBv, idxAcc, idxBv });
    }
  }

  const positionsG = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIndices);
  let vertBase = 0;
  let idxWrite = 0;

  for (const { posAcc, posBv, idxAcc, idxBv } of prims) {
    const stride = posBv.byteStride ?? 12;
    if (stride < 12) throw new Error("POSITION byteStride smaller than 12");
    const posBase = binStart + (posBv.byteOffset ?? 0) + (posAcc.byteOffset ?? 0);
    if (posAcc.count > 0 && posBase + (posAcc.count - 1) * stride + 12 > binEnd) {
      throw new Error("POSITION accessor out of BIN bounds");
    }
    for (let i = 0; i < posAcc.count; i++) {
      const o = posBase + i * stride;
      const x = view.getFloat32(o, true);
      const y = view.getFloat32(o + 4, true);
      const z = view.getFloat32(o + 8, true);
      const dst = (vertBase + i) * 3;
      // GLB (x, y, z) -> G (x, -z, y)
      positionsG[dst] = x;
      positionsG[dst + 1] = z === 0 ? 0 : -z;
      positionsG[dst + 2] = y;
    }

    if (idxAcc && idxBv) {
      const ct = idxAcc.componentType;
      const elemSize = ct === 5121 ? 1 : ct === 5123 ? 2 : 4;
      const idxStride = idxBv.byteStride ?? elemSize;
      const idxBase = binStart + (idxBv.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0);
      if (idxAcc.count > 0 && idxBase + (idxAcc.count - 1) * idxStride + elemSize > binEnd) {
        throw new Error("indices accessor out of BIN bounds");
      }
      for (let i = 0; i < idxAcc.count; i++) {
        const o = idxBase + i * idxStride;
        const v =
          ct === 5121
            ? view.getUint8(o)
            : ct === 5123
              ? view.getUint16(o, true)
              : view.getUint32(o, true);
        indices[idxWrite++] = vertBase + v;
      }
    } else {
      for (let i = 0; i < posAcc.count; i++) {
        indices[idxWrite++] = vertBase + i;
      }
    }
    vertBase += posAcc.count;
  }

  return { positionsG, indices };
}
