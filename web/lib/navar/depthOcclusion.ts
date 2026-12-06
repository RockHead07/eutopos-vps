// Oklusi kedalaman kamera WebXR (setara AROcclusionManager native, cabang feat/oklusi-kedalaman): satu persegi layar
// penuh di layer "Penghalang" (sebelum layer dunia) menulis kedalaman nyata ke buffer kedalaman. Pin, chevron, dan
// salinan x-ray yang sudah ada otomatis tertutup oleh tangan, orang, atau benda nyata tanpa mengubah materialnya.
// "Lihat depth" menggambar kedalaman yang sama secara opak seperti EutoposDepthDebug.shader native: putih = dekat,
// hitam = 8 m atau lebih, biru = tanpa data.
import * as pc from "playcanvas";

const VERTEX = `
attribute vec3 vertex_position;
void main(void) {
  gl_Position = vec4(vertex_position.xy, 0.0, 1.0);
}
`;

// UV layar ke UV peta kedalaman memakai matriks WebXR (normDepthBufferFromNormView), pola manual PlayCanvas untuk
// tampilan mono. Kedalaman WebXR = jarak ke bidang kamera, jadi bisa langsung diubah ke kedalaman jendela dengan
// matriks proyeksi kamera XR.
const FRAGMENT = `
uniform sampler2D depthMap;
uniform mat4 matrix_depth_uv;
uniform float depth_raw_to_meters;
uniform vec4 uScreenSize;
uniform mat4 matrix_projection;
uniform float uDepthView;
void main(void) {
  vec2 uvScreen = gl_FragCoord.xy * uScreenSize.zw;
  vec2 uv = (matrix_depth_uv * vec4(uvScreen.x, 1.0 - uvScreen.y, 0.0, 1.0)).xy;
  #ifdef XRDEPTH_FLOAT
    float raw = texture2D(depthMap, uv).r;
  #else
    vec2 pk = texture2D(depthMap, uv).ra;
    float raw = dot(pk, vec2(255.0, 256.0 * 255.0));
  #endif
  float d = raw * depth_raw_to_meters;
  // Piksel tanpa data (0) tidak boleh menutupi apa pun: dibuang, atau biru di kedalaman terjauh saat dilihat.
  if (d <= 0.0) {
    if (uDepthView < 0.5) discard;
    gl_FragDepth = 1.0;
    gl_FragColor = vec4(0.0, 0.0, 1.0, 1.0);
    return;
  }
  float ndc = (matrix_projection[2][2] * -d + matrix_projection[3][2]) / d;
  gl_FragDepth = clamp(ndc * 0.5 + 0.5, 0.0, 1.0);
  float g = 1.0 - clamp(d / 8.0, 0.0, 1.0);
  gl_FragColor = vec4(g, g, g, 1.0);
}
`;

export type DepthOcclusionView = {
  /** Tiap frame AR: view pertama dan format kedalaman sesi (null = belum ada). */
  update(view: pc.XrView | null, format: string | null): void;
  setEnabled(on: boolean): void;
  setView(on: boolean): void;
};

export function createDepthOcclusion(app: pc.Application, layer: pc.Layer): DepthOcclusionView {
  const mesh = new pc.Mesh(app.graphicsDevice);
  mesh.setPositions([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
  mesh.setIndices([0, 1, 2, 0, 2, 3]);
  mesh.update();
  const entity = new pc.Entity("Kedalaman kamera");
  entity.enabled = false;
  app.root.addChild(entity);
  let material: pc.ShaderMaterial | null = null;
  let enabled = false;
  let viewing = false;

  function applyView() {
    if (!material) return;
    // Opak saat dilihat (alfa ikut ditulis supaya kompositor WebXR tidak mencampurnya dengan kamera).
    material.redWrite = material.greenWrite = material.blueWrite = material.alphaWrite = viewing;
    material.setParameter("uDepthView", viewing ? 1 : 0);
    // Lihat depth tanpa oklusi: tampil saja, tidak menutupi.
    material.depthWrite = enabled;
    material.blendType = pc.BLEND_NONE;
    material.update();
  }

  // Material dibuat saat format kedalaman sesi diketahui (F32 atau LA8), karena menentukan cara membaca tekstur.
  function build(format: string) {
    material = new pc.ShaderMaterial({
      uniqueName: "EutoposKedalamanKamera",
      vertexGLSL: VERTEX,
      fragmentGLSL: FRAGMENT,
      attributes: { vertex_position: pc.SEMANTIC_POSITION },
    });
    material.setDefine("XRDEPTH_FLOAT", format === "float32");
    material.cull = pc.CULLFACE_NONE;
    material.depthTest = true;
    applyView();
    const instance = new pc.MeshInstance(mesh, material);
    instance.cull = false;
    entity.addComponent("render", { meshInstances: [instance], layers: [layer.id] });
  }

  return {
    update(view, format) {
      const texture = view?.textureDepth;
      if (!view || !texture || !format) {
        entity.enabled = false;
        return;
      }
      if (!material) build(format);
      material!.setParameter("depthMap", texture);
      material!.setParameter("matrix_depth_uv", view.depthUvMatrix.data);
      material!.setParameter("depth_raw_to_meters", view.depthValueToMeters);
      entity.enabled = enabled || viewing;
    },
    setEnabled(on) {
      enabled = on;
      applyView();
      if (!on && !viewing) entity.enabled = false;
    },
    setView(on) {
      viewing = on;
      applyView();
      if (!on && !enabled) entity.enabled = false;
    },
  };
}
