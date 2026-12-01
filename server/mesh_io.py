"""Pembacaan PLY/.vis padat, pembacaan GLB tekstur, dan pengemasan GLB akhir mesh.

Spesifikasi `docs/specs/2026-11-30-mesh-worker-otomatis-design.md` bagian 5 dan 6.
Modul berkas murni tanpa pekerja, tanpa subprocess, dan tanpa database.
"""

import base64
import binascii
import io
import json
import struct
from collections.abc import Callable
from pathlib import Path

import numpy as np
from PIL import Image

from server import mesh_geometry

_MAX_PLY_HEADER_LINES = 40
_EXPECTED_PLY_FIELDS = [
    ["float", "x"],
    ["float", "y"],
    ["float", "z"],
    ["float", "nx"],
    ["float", "ny"],
    ["float", "nz"],
    ["uchar", "red"],
    ["uchar", "green"],
    ["uchar", "blue"],
]
_PLY_DTYPE = np.dtype(
    [(name, "<f4" if kind == "float" else "u1") for kind, name in _EXPECTED_PLY_FIELDS]
)

_GLTF_COMPONENT_TYPES = {
    5121: np.dtype("<u1"),
    5123: np.dtype("<u2"),
    5125: np.dtype("<u4"),
    5126: np.dtype("<f4"),
}
_GLTF_TYPE_COUNTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
_GLB_CHUNK_JSON = 0x4E4F534A
_GLB_CHUNK_BIN = 0x004E4942
_MAX_ATLAS_SIDE = 4096


def read_fused_ply(path: Path) -> tuple[list[bytes], np.ndarray]:
    """Baca berkas PLY biner hasil fusi padat dan validasi header serta jumlah barisnya."""
    ply_path = Path(path)
    with ply_path.open("rb") as f:
        header: list[bytes] = []
        for _ in range(_MAX_PLY_HEADER_LINES):
            line = f.readline()
            if not line:
                break
            header.append(line)
            if line.strip() == b"end_header":
                break

        if not header or header[-1].strip() != b"end_header":
            raise ValueError("header PLY tidak memiliki end_header dalam 40 baris pertama")
        if header[0].strip() != b"ply":
            raise ValueError("berkas bukan PLY yang sah")
        if len(header) < 2 or header[1].strip() != b"format binary_little_endian 1.0":
            raise ValueError("format PLY harus binary_little_endian 1.0")

        element_lines = [line for line in header if line.startswith(b"element ")]
        if len(element_lines) != 1 or not element_lines[0].startswith(b"element vertex "):
            raise ValueError("header PLY harus memiliki tepat satu baris element vertex")
        parts = element_lines[0].split()
        if len(parts) != 3:
            raise ValueError("baris element vertex pada header PLY tidak valid")
        try:
            n_vertices = int(parts[2])
        except ValueError as exc:
            raise ValueError("jumlah vertex pada header PLY bukan bilangan bulat") from exc
        if n_vertices <= 0:
            raise ValueError("jumlah vertex PLY harus lebih dari nol")

        try:
            fields = [
                line.decode("utf-8").split()[1:] for line in header if line.startswith(b"property ")
            ]
        except UnicodeDecodeError as exc:
            raise ValueError("baris property PLY bukan UTF-8 yang sah") from exc
        if fields != _EXPECTED_PLY_FIELDS:
            raise ValueError("daftar property PLY tidak sesuai format fusi padat")

        raw = f.read()

    expected_bytes = n_vertices * _PLY_DTYPE.itemsize
    if len(raw) != expected_bytes:
        raise ValueError(
            f"panjang data biner PLY tidak cocok: dapat {len(raw)} byte, butuh {expected_bytes}"
        )
    rows = np.frombuffer(raw, dtype=_PLY_DTYPE).copy()
    return header, rows


def filter_fused(src: Path, dst: Path, keep: np.ndarray, *, num_images: int) -> dict:
    """Saring berkas PLY fusi padat beserta berkas `.vis` pasangannya secara konsisten."""
    if num_images <= 0:
        raise ValueError("num_images harus lebih dari nol")
    src_path = Path(src)
    dst_path = Path(dst)
    src_vis = Path(f"{src_path}.vis")
    dst_vis = Path(f"{dst_path}.vis")

    header, rows = read_fused_ply(src_path)
    keep_arr = np.asarray(keep)
    if keep_arr.dtype != np.bool_ or keep_arr.ndim != 1 or len(keep_arr) != len(rows):
        raise ValueError("mask keep harus array boolean 1D dengan panjang sama dengan jumlah titik")
    kept = int(keep_arr.sum())
    if kept <= 0:
        raise ValueError("minimal satu titik harus dipertahankan saat penyaringan")

    if not src_vis.is_file():
        raise ValueError(f"berkas visibilitas tidak ditemukan: {src_vis}")
    vis = src_vis.read_bytes()
    vis_len = len(vis)
    if vis_len < 8:
        raise ValueError("berkas visibilitas terlalu pendek")
    vis_count = struct.unpack_from("<Q", vis, 0)[0]
    if vis_count != len(rows):
        raise ValueError(
            f"jumlah titik di berkas visibilitas ({vis_count}) tidak cocok dengan PLY ({len(rows)})"
        )

    filtered_vis = bytearray(struct.pack("<Q", kept))
    pos = 8
    views: set[int] = set()
    for retain in keep_arr:
        if pos + 4 > vis_len:
            raise ValueError("berkas visibilitas terpotong sebelum jumlah gambar dibaca")
        n = struct.unpack_from("<I", vis, pos)[0]
        if n == 0 or n > num_images:
            raise ValueError(f"jumlah gambar visibilitas di luar batas: {n}")
        end = pos + 4 * (1 + n)
        if end > vis_len:
            raise ValueError("rekaman visibilitas melewati akhir berkas")
        ids = struct.unpack_from(f"<{n}I", vis, pos + 4)
        if any(img_id >= num_images for img_id in ids):
            raise ValueError("indeks gambar visibilitas di luar rentang num_images")
        views.update(ids)
        if retain:
            filtered_vis.extend(vis[pos:end])
        pos = end
    if pos != vis_len:
        raise ValueError("berkas visibilitas memiliki byte sisa di akhir berkas")

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with dst_path.open("wb") as f:
            for line in header:
                if line.startswith(b"element vertex "):
                    ending = b"\r\n" if line.endswith(b"\r\n") else b"\n"
                    f.write(f"element vertex {kept}".encode("ascii") + ending)
                else:
                    f.write(line)
            rows[keep_arr].tofile(f)
        dst_vis.write_bytes(filtered_vis)
    except BaseException:
        dst_path.unlink(missing_ok=True)
        dst_vis.unlink(missing_ok=True)
        raise

    before = len(rows)
    removed = before - kept
    return {
        "before": before,
        "after": kept,
        "removed": removed,
        "removed_pct": 100.0 * removed / before,
        "visibility_indices": len(views),
    }


def _resolve_uri_bytes(uri: str, base_dir: Path) -> bytes:
    """Ambil byte dari data URI base64 atau berkas sefolder (menolak keluar folder)."""
    if not isinstance(uri, str) or not uri:
        raise ValueError("URI buffer atau gambar tidak valid")
    if uri.startswith("data:"):
        if "," not in uri:
            raise ValueError("data URI tidak memiliki pemisah koma")
        payload = uri.split(",", 1)[1]
        try:
            return base64.b64decode(payload, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValueError("payload base64 pada data URI tidak valid") from exc
    if Path(uri).name != uri or "/" in uri or "\\" in uri or uri in {".", ".."}:
        raise ValueError(f"URI eksternal harus berupa nama berkas di folder yang sama: {uri}")
    target = base_dir / uri
    if not target.is_file():
        raise ValueError(f"berkas URI eksternal tidak ditemukan: {uri}")
    return target.read_bytes()


def _parse_glb(path: Path) -> tuple[dict, bytes | None]:
    """Urai kontainer biner GLB versi 2 menjadi dokumen JSON dan chunk BIN."""
    blob = Path(path).read_bytes()
    if len(blob) < 12:
        raise ValueError("berkas bukan GLB v2 yang sah")
    magic, version, total_len = struct.unpack_from("<4sII", blob, 0)
    if magic != b"glTF" or version != 2 or total_len < 12 or total_len > len(blob):
        raise ValueError("berkas bukan GLB v2 yang sah")

    offset = 12
    doc: dict | None = None
    bin_chunk: bytes | None = None
    while offset < total_len:
        if offset + 8 > total_len:
            raise ValueError("header chunk GLB terpotong")
        chunk_len, chunk_type = struct.unpack_from("<II", blob, offset)
        end = offset + 8 + chunk_len
        if end > total_len:
            raise ValueError("isi chunk GLB melewati panjang berkas")
        chunk = blob[offset + 8 : end]
        if chunk_type == _GLB_CHUNK_JSON:
            try:
                parsed = json.loads(chunk.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError("chunk JSON GLB tidak valid") from exc
            if not isinstance(parsed, dict):
                raise ValueError("chunk JSON GLB harus berupa objek")
            doc = parsed
        elif chunk_type == _GLB_CHUNK_BIN:
            bin_chunk = chunk
        offset = end

    if doc is None:
        raise ValueError("GLB tidak memiliki chunk JSON")
    return doc, bin_chunk


def _read_accessor(doc: dict, buffers: list[bytes], accessor_idx: int) -> np.ndarray:
    """Baca satu accessor glTF lengkap dengan byteOffset dan byteStride."""
    try:
        acc = doc["accessors"][accessor_idx]
        bv = doc["bufferViews"][acc["bufferView"]]
        buf = buffers[bv.get("buffer", 0)]
    except (KeyError, IndexError, TypeError) as exc:
        raise ValueError(f"referensi accessor tidak valid: {accessor_idx}") from exc

    comp_type = acc.get("componentType")
    acc_type = acc.get("type")
    if comp_type not in _GLTF_COMPONENT_TYPES or acc_type not in _GLTF_TYPE_COUNTS:
        raise ValueError(f"tipe accessor tidak didukung: {comp_type}, {acc_type}")

    dt = _GLTF_COMPONENT_TYPES[comp_type]
    nc = _GLTF_TYPE_COUNTS[acc_type]
    count = int(acc["count"])
    if count < 0:
        raise ValueError("count accessor negatif")
    if count == 0:
        return np.empty((0, nc), dtype=dt)

    start = int(bv.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    stride = int(bv.get("byteStride", 0))
    item_bytes = dt.itemsize * nc
    if start < 0:
        raise ValueError("byteOffset accessor negatif")

    if stride and stride != item_bytes:
        if stride < item_bytes:
            raise ValueError("byteStride lebih kecil dari ukuran elemen accessor")
        end = start + (count - 1) * stride + item_bytes
        if end > len(buf):
            raise ValueError("accessor melebihi batas buffer")
        raw = np.frombuffer(buf, dtype=np.uint8, count=end - start, offset=start)
        strided = np.lib.stride_tricks.as_strided(
            raw, shape=(count, item_bytes), strides=(stride, 1)
        )
        return np.ascontiguousarray(strided).view(dt).reshape(count, nc)

    end = start + count * item_bytes
    if end > len(buf):
        raise ValueError("accessor melebihi batas buffer")
    return np.frombuffer(buf, dtype=dt, count=count * nc, offset=start).reshape(count, nc).copy()


def _node_local_matrix(node: dict) -> np.ndarray:
    """Matriks transformasi lokal 4x4 sebuah node glTF (matrix atau TRS)."""
    if "matrix" in node:
        mat = np.asarray(node["matrix"], dtype=np.float64)
        if mat.shape != (16,):
            raise ValueError("matrix node glTF harus berisi 16 bilangan")
        return mat.reshape(4, 4).T

    x, y, z, w = (float(v) for v in node.get("rotation", [0.0, 0.0, 0.0, 1.0]))
    rot = np.array(
        [
            [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
            [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
            [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
        ],
        dtype=np.float64,
    )
    mat = np.eye(4, dtype=np.float64)
    mat[:3, :3] = rot * np.asarray(node.get("scale", [1.0, 1.0, 1.0]), dtype=np.float64)
    mat[:3, 3] = np.asarray(node.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64)
    return mat


def _scene_mesh_transforms(doc: dict) -> list[tuple[int, np.ndarray]]:
    """Kumpulkan pasangan (indeks mesh, matriks dunia) dari pohon node scene bawaan."""
    scenes = doc.get("scenes") or []
    scene_idx = doc.get("scene", 0)
    if not isinstance(scene_idx, int) or not (0 <= scene_idx < len(scenes)):
        raise ValueError("scene bawaan GLB tidak ditemukan")
    nodes = doc.get("nodes") or []
    out: list[tuple[int, np.ndarray]] = []

    def walk(node_idx: int, parent: np.ndarray) -> None:
        node = nodes[node_idx]
        world = parent @ _node_local_matrix(node)
        if "mesh" in node:
            out.append((int(node["mesh"]), world))
        for child_idx in node.get("children") or []:
            walk(int(child_idx), world)

    for root_idx in scenes[scene_idx].get("nodes") or []:
        walk(int(root_idx), np.eye(4, dtype=np.float64))
    return out


def _material_image_bytes(
    doc: dict, buffers: list[bytes], material_idx: int, base_dir: Path
) -> bytes:
    """Ambil byte mentah gambar baseColorTexture dari material glTF."""
    try:
        mat = doc["materials"][material_idx]
        tex_idx = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        img_idx = doc["textures"][tex_idx]["source"]
        img = doc["images"][img_idx]
    except (KeyError, IndexError, TypeError) as exc:
        raise ValueError(f"material {material_idx} tidak memiliki baseColorTexture") from exc

    if "bufferView" in img:
        try:
            bv = doc["bufferViews"][img["bufferView"]]
            buf = buffers[bv.get("buffer", 0)]
        except (KeyError, IndexError, TypeError) as exc:
            raise ValueError("bufferView gambar tidak valid") from exc
        start = int(bv.get("byteOffset", 0))
        length = int(bv["byteLength"])
        if start < 0 or length < 0 or start + length > len(buf):
            raise ValueError("bufferView gambar melebihi batas buffer")
        return buf[start : start + length]
    if "uri" in img:
        return _resolve_uri_bytes(img["uri"], base_dir)
    raise ValueError("gambar tekstur tidak memiliki bufferView maupun uri")


def read_textured_glb(path: Path) -> list[dict]:
    """Baca semua primitive segitiga bertekstur dari GLB v2 dalam koordinat dunia."""
    glb_path = Path(path)
    base_dir = glb_path.parent
    doc, bin_chunk = _parse_glb(glb_path)

    buffers: list[bytes] = []
    for idx, item in enumerate(doc.get("buffers") or []):
        if "uri" not in item:
            if idx != 0 or bin_chunk is None:
                raise ValueError("buffer tanpa uri hanya sah untuk buffer 0 dengan chunk BIN")
            buf_bytes = bin_chunk
        else:
            buf_bytes = _resolve_uri_bytes(item["uri"], base_dir)
        byte_len = int(item["byteLength"])
        if len(buf_bytes) < byte_len:
            raise ValueError(
                f"buffer {idx} lebih pendek dari byteLength ({len(buf_bytes)} < {byte_len})"
            )
        buffers.append(buf_bytes)

    meshes = doc.get("meshes") or []
    result: list[dict] = []
    for mesh_idx, world in _scene_mesh_transforms(doc):
        mesh = meshes[mesh_idx]
        for prim in mesh.get("primitives") or []:
            if prim.get("mode", 4) != 4:
                raise ValueError(f"mode primitive bukan segitiga (4): {prim.get('mode')}")
            attrs = prim.get("attributes") or {}
            if "POSITION" not in attrs or "TEXCOORD_0" not in attrs:
                raise ValueError("primitive wajib memiliki atribut POSITION dan TEXCOORD_0")
            if "material" not in prim:
                raise ValueError("primitive wajib memiliki material bertekstur")

            pos_local = _read_accessor(doc, buffers, attrs["POSITION"]).astype(np.float64)
            positions = pos_local @ world[:3, :3].T + world[:3, 3]
            uv = _read_accessor(doc, buffers, attrs["TEXCOORD_0"]).astype(np.float32)

            if "indices" in prim:
                raw_idx = _read_accessor(doc, buffers, prim["indices"]).reshape(-1)
                if len(raw_idx) % 3 != 0:
                    raise ValueError("jumlah indeks primitive tidak habis dibagi 3")
                faces = raw_idx.reshape(-1, 3).astype(np.int64)
            else:
                if len(positions) % 3 != 0:
                    raise ValueError("jumlah vertex tanpa indices tidak habis dibagi 3")
                faces = np.arange(len(positions), dtype=np.int64).reshape(-1, 3)

            mat_idx = int(prim["material"])
            image_bytes = _material_image_bytes(doc, buffers, mat_idx, base_dir)
            result.append(
                {
                    "positions": positions,
                    "uv": uv,
                    "faces": faces,
                    "material": mat_idx,
                    "image": image_bytes,
                }
            )
    return result


def pack_textured(
    textured_glb: Path,
    source_vertices: np.ndarray,
    source_faces: np.ndarray,
    n_clean: int,
    to_output: Callable[[np.ndarray], np.ndarray],
    distance_scale: float,
) -> tuple[bytes, dict]:
    """Kemas GLB akhir dari posisi mesh sumber, UV keluaran tekstur, dan atlas JPEG tertanam."""
    src_v = np.asarray(source_vertices, dtype=np.float64).reshape(-1, 3)
    src_f = np.asarray(source_faces, dtype=np.int64).reshape(-1, 3)
    primitives = read_textured_glb(textured_glb)

    materials: dict[int, tuple[bytes, list[int]]] = {}
    parts: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int]] = []
    seen_faces: list[np.ndarray] = []
    max_dist = 0.0

    for prim in primitives:
        v_map, f_map, dist = mesh_geometry.match_atlas_faces(
            src_v, src_f, prim["positions"], prim["faces"]
        )
        if dist > max_dist:
            max_dist = dist
        seen_faces.append(f_map)

        mid = prim["material"]
        if mid not in materials:
            with Image.open(io.BytesIO(prim["image"])) as img:
                w, h = img.size
                if max(w, h) > _MAX_ATLAS_SIDE:
                    raise ValueError(f"sisi atlas melebihi {_MAX_ATLAS_SIDE} px: {w}x{h}")
                rgb = img.convert("RGB")
                jpeg_io = io.BytesIO()
                rgb.save(jpeg_io, format="JPEG", quality=90, subsampling=0, optimize=True)
                materials[mid] = (jpeg_io.getvalue(), [w, h])

        out_xyz = np.asarray(to_output(src_v[v_map]), dtype=np.float64).reshape(-1, 3)
        is_fill = f_map >= n_clean
        parts.append((out_xyz, prim["uv"], prim["faces"], is_fill, mid))

    all_seen = np.concatenate(seen_faces) if seen_faces else np.empty(0, dtype=np.int64)
    if not np.array_equal(np.sort(all_seen), np.arange(len(src_f), dtype=np.int64)):
        raise ValueError("texture output removed or duplicated faces")

    doc: dict = {
        "asset": {"version": "2.0", "generator": "eutopos mesh worker"},
        "extensionsUsed": ["KHR_materials_unlit"],
        "nodes": [],
        "scene": 0,
        "meshes": [],
        "accessors": [],
        "bufferViews": [],
        "materials": [],
        "textures": [],
        "images": [],
        "samplers": [{"wrapS": 33071, "wrapT": 33071}],
    }
    data = bytearray()
    used_materials: dict[int, int] = {}
    used_order: list[int] = []
    groups: dict[str, list[dict]] = {"clean": [], "isi_lantai": []}
    face_counts: dict[str, int] = {"clean": 0, "isi_lantai": 0}

    def add_view(payload: bytes, target: int | None = None) -> int:
        start = len(data)
        data.extend(payload)
        data.extend(b"\0" * ((-len(data)) % 4))
        entry: dict = {"buffer": 0, "byteOffset": start, "byteLength": len(payload)}
        if target is not None:
            entry["target"] = target
        doc["bufferViews"].append(entry)
        return len(doc["bufferViews"]) - 1

    def add_accessor(
        array: np.ndarray, kind: str, component: int, target: int, *, position: bool = False
    ) -> int:
        entry: dict = {
            "bufferView": add_view(array.tobytes(), target),
            "componentType": component,
            "count": len(array),
            "type": kind,
        }
        if position:
            entry["min"] = array.min(axis=0).tolist()
            entry["max"] = array.max(axis=0).tolist()
        doc["accessors"].append(entry)
        return len(doc["accessors"]) - 1

    for xyz, uv, faces, is_fill, mid in parts:
        for label, mask in (("clean", ~is_fill), ("isi_lantai", is_fill)):
            ff = faces[mask]
            if len(ff) == 0:
                continue
            if mid not in used_materials:
                image_id = len(doc["images"])
                texture_id = len(doc["textures"])
                doc["images"].append(
                    {"bufferView": add_view(materials[mid][0]), "mimeType": "image/jpeg"}
                )
                doc["textures"].append({"source": image_id, "sampler": 0})
                used_materials[mid] = len(doc["materials"])
                used_order.append(mid)
                doc["materials"].append(
                    {
                        "doubleSided": True,
                        "extensions": {"KHR_materials_unlit": {}},
                        "pbrMetallicRoughness": {
                            "baseColorTexture": {"index": texture_id},
                            "metallicFactor": 0,
                            "roughnessFactor": 1,
                        },
                    }
                )
            ids, fnew = np.unique(ff, return_inverse=True)
            fnew = fnew.ravel().reshape(-1, 3)
            pos_acc = add_accessor(
                np.ascontiguousarray(xyz[ids], dtype="<f4"), "VEC3", 5126, 34962, position=True
            )
            uv_acc = add_accessor(np.ascontiguousarray(uv[ids], dtype="<f4"), "VEC2", 5126, 34962)
            idx_acc = add_accessor(
                np.ascontiguousarray(fnew.ravel(), dtype="<u4"), "SCALAR", 5125, 34963
            )
            groups[label].append(
                {
                    "attributes": {"POSITION": pos_acc, "TEXCOORD_0": uv_acc},
                    "indices": idx_acc,
                    "material": used_materials[mid],
                    "mode": 4,
                }
            )
            face_counts[label] += len(ff)

    if not groups["clean"]:
        raise ValueError("mesh clean tidak memiliki muka")

    for label in ("clean", "isi_lantai"):
        prims = groups[label]
        if not prims:
            continue
        doc["nodes"].append({"mesh": len(doc["meshes"]), "name": label})
        doc["meshes"].append({"name": label, "primitives": prims})

    doc["scenes"] = [{"nodes": list(range(len(doc["nodes"])))}]
    doc["buffers"] = [{"byteLength": len(data)}]

    header_json = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    header_json += b" " * ((-len(header_json)) % 4)
    data.extend(b"\0" * ((-len(data)) % 4))
    total = 28 + len(header_json) + len(data)
    glb_bytes = (
        struct.pack("<4sIIII", b"glTF", 2, total, len(header_json), _GLB_CHUNK_JSON)
        + header_json
        + struct.pack("<II", len(data), _GLB_CHUNK_BIN)
        + bytes(data)
    )
    metrics = {
        "size_bytes": total,
        "textures": len(used_materials),
        "texture_sizes": [materials[mid][1] for mid in used_order],
        "faces_by_mesh": face_counts,
        "max_source_distance_m": float(max_dist * float(distance_scale)),
        "verified_input_faces": len(src_f),
    }
    return glb_bytes, metrics
