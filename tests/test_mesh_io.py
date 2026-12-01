"""Uji pembacaan dan penulisan berkas mesh (PLY, .vis, GLB tekstur, dan pack)."""

import io
import json
import struct
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from server import mesh_geometry, mesh_io, navmesh

_PLY_DTYPE = np.dtype(
    [
        ("x", "<f4"),
        ("y", "<f4"),
        ("z", "<f4"),
        ("nx", "<f4"),
        ("ny", "<f4"),
        ("nz", "<f4"),
        ("red", "u1"),
        ("green", "u1"),
        ("blue", "u1"),
    ]
)


def _write_fused_ply(path: Path, rows: np.ndarray, *, extra_prop: bytes | None = None) -> None:
    lines = [
        b"ply\n",
        b"format binary_little_endian 1.0\n",
        f"element vertex {len(rows)}\n".encode(),
        b"property float x\n",
        b"property float y\n",
        b"property float z\n",
        b"property float nx\n",
        b"property float ny\n",
        b"property float nz\n",
        b"property uchar red\n",
        b"property uchar green\n",
        b"property uchar blue\n",
    ]
    if extra_prop is not None:
        lines.append(extra_prop)
    lines.append(b"end_header\n")
    with path.open("wb") as f:
        for line in lines:
            f.write(line)
        rows.astype(_PLY_DTYPE).tofile(f)


def _write_vis(path: Path, records: list[list[int]], *, header_count: int | None = None) -> None:
    count = len(records) if header_count is None else header_count
    buf = bytearray(struct.pack("<Q", count))
    for imgs in records:
        buf.extend(struct.pack(f"<I{len(imgs)}I", len(imgs), *imgs))
    path.write_bytes(buf)


def _sample_rows(n: int = 5) -> np.ndarray:
    rows = np.zeros(n, dtype=_PLY_DTYPE)
    for i in range(n):
        rows[i] = (float(i), float(i * 2), float(i) * 0.5, 0.0, 0.0, 1.0, i * 10, i * 20, i * 30)
    return rows


def _make_png_bytes(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    img = Image.new("RGB", (width, height), rgb)
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def _make_textured_glb(
    path: Path,
    primitives_spec: list[dict],
    material_images: list[bytes],
    *,
    parent_translation: tuple[float, float, float] = (0.0, 0.0, 0.0),
    pos_byte_stride: int = 0,
) -> None:
    """Bangun GLB sintetis menyerupai keluaran TextureMesh dengan transform node induk."""
    doc: dict = {
        "asset": {"version": "2.0", "generator": "test-helper"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [
            {"translation": list(parent_translation), "children": [1]},
            {"mesh": 0},
        ],
        "meshes": [{"primitives": []}],
        "accessors": [],
        "bufferViews": [],
        "materials": [],
        "textures": [],
        "images": [],
        "buffers": [],
    }
    data = bytearray()

    def add_view(payload: bytes, *, target: int | None = None, stride: int = 0) -> int:
        start = len(data)
        data.extend(payload)
        data.extend(b"\0" * ((-len(data)) % 4))
        bv: dict = {"buffer": 0, "byteOffset": start, "byteLength": len(payload)}
        if target is not None:
            bv["target"] = target
        if stride:
            bv["byteStride"] = stride
        doc["bufferViews"].append(bv)
        return len(doc["bufferViews"]) - 1

    for img_bytes in material_images:
        img_id = len(doc["images"])
        doc["images"].append({"bufferView": add_view(img_bytes), "mimeType": "image/png"})
        tex_id = len(doc["textures"])
        doc["textures"].append({"source": img_id})
        doc["materials"].append({"pbrMetallicRoughness": {"baseColorTexture": {"index": tex_id}}})

    shift = np.asarray(parent_translation, dtype=np.float64)
    for spec in primitives_spec:
        local_pos = (np.asarray(spec["positions"], dtype=np.float64) - shift).astype("<f4")
        if pos_byte_stride:
            pad_cols = pos_byte_stride - 12
            assert pad_cols >= 0
            raw = np.zeros((len(local_pos), pos_byte_stride), dtype=np.uint8)
            raw[:, :12] = np.ascontiguousarray(local_pos).view(np.uint8).reshape(-1, 12)
            pos_bv = add_view(raw.tobytes(), target=34962, stride=pos_byte_stride)
        else:
            pos_bv = add_view(np.ascontiguousarray(local_pos).tobytes(), target=34962)
        pos_acc = len(doc["accessors"])
        doc["accessors"].append(
            {
                "bufferView": pos_bv,
                "componentType": 5126,
                "count": len(local_pos),
                "type": "VEC3",
                "min": local_pos.min(axis=0).tolist(),
                "max": local_pos.max(axis=0).tolist(),
            }
        )

        uv = np.ascontiguousarray(spec["uv"], dtype="<f4")
        uv_acc = len(doc["accessors"])
        doc["accessors"].append(
            {
                "bufferView": add_view(uv.tobytes(), target=34962),
                "componentType": 5126,
                "count": len(uv),
                "type": "VEC2",
            }
        )

        prim: dict = {
            "attributes": {"POSITION": pos_acc, "TEXCOORD_0": uv_acc},
            "material": spec["material"],
            "mode": 4,
        }
        if spec.get("faces") is not None:
            idx = np.ascontiguousarray(spec["faces"], dtype="<u4").ravel()
            idx_acc = len(doc["accessors"])
            doc["accessors"].append(
                {
                    "bufferView": add_view(idx.tobytes(), target=34963),
                    "componentType": 5125,
                    "count": len(idx),
                    "type": "SCALAR",
                }
            )
            prim["indices"] = idx_acc
        doc["meshes"][0]["primitives"].append(prim)

    doc["buffers"] = [{"byteLength": len(data)}]
    header = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    header += b" " * ((-len(header)) % 4)
    total = 28 + len(header) + len(data)
    with path.open("wb") as f:
        f.write(struct.pack("<4sIIII", b"glTF", 2, total, len(header), 0x4E4F534A))
        f.write(header)
        f.write(struct.pack("<II", len(data), 0x004E4942))
        f.write(data)


def _read_glb_json(data: bytes) -> dict:
    chunk_len, chunk_type = struct.unpack_from("<II", data, 12)
    assert chunk_type == 0x4E4F534A
    return json.loads(data[20 : 20 + chunk_len].decode("utf-8"))


def test_filter_fused_keeps_rows_and_visibility(tmp_path):
    rows = _sample_rows(5)
    records = [[0, 2], [1], [2, 3, 4], [0, 4], [3]]
    src = tmp_path / "fused.ply"
    dst = tmp_path / "filtered.ply"
    _write_fused_ply(src, rows)
    _write_vis(Path(str(src) + ".vis"), records)

    keep = np.array([True, False, True, False, True], dtype=bool)
    stats = mesh_io.filter_fused(src, dst, keep, num_images=5)

    assert stats == {
        "before": 5,
        "after": 3,
        "removed": 2,
        "removed_pct": pytest.approx(40.0),
        "visibility_indices": 5,
    }
    header, kept_rows = mesh_io.read_fused_ply(dst)
    assert any(line.strip() == b"element vertex 3" for line in header)
    assert np.array_equal(kept_rows, rows[keep])

    vis_bytes = Path(str(dst) + ".vis").read_bytes()
    expected_vis = bytearray(struct.pack("<Q", 3))
    for imgs in (records[0], records[2], records[4]):
        expected_vis.extend(struct.pack(f"<I{len(imgs)}I", len(imgs), *imgs))
    assert vis_bytes == bytes(expected_vis)


@pytest.mark.parametrize(
    "case",
    ["count_mismatch", "truncated_record", "id_out_of_range", "trailing_bytes", "nothing_kept"],
)
def test_filter_fused_rejects_corrupt_visibility(tmp_path, case):
    rows = _sample_rows(3)
    src = tmp_path / "fused.ply"
    dst = tmp_path / "filtered.ply"
    src_vis = Path(str(src) + ".vis")
    dst_vis = Path(str(dst) + ".vis")
    _write_fused_ply(src, rows)

    keep = np.array([True, False, True], dtype=bool)
    if case == "count_mismatch":
        _write_vis(src_vis, [[0], [1], [2]], header_count=2)
    elif case == "truncated_record":
        _write_vis(src_vis, [[0], [1], [2]])
        src_vis.write_bytes(src_vis.read_bytes()[:-2])
    elif case == "id_out_of_range":
        _write_vis(src_vis, [[0], [5], [2]])
    elif case == "trailing_bytes":
        _write_vis(src_vis, [[0], [1], [2]])
        src_vis.write_bytes(src_vis.read_bytes() + b"\x00\x00\x00\x00")
    elif case == "nothing_kept":
        _write_vis(src_vis, [[0], [1], [2]])
        keep = np.array([False, False, False], dtype=bool)

    with pytest.raises(ValueError):
        mesh_io.filter_fused(src, dst, keep, num_images=4)
    assert not dst.exists()
    assert not dst_vis.exists()


def test_read_fused_ply_rejects_unexpected_fields(tmp_path):
    bad = tmp_path / "bad.ply"
    _write_fused_ply(bad, _sample_rows(2), extra_prop=b"property uchar alpha\n")
    with pytest.raises(ValueError):
        mesh_io.read_fused_ply(bad)


def test_read_textured_glb_applies_node_transforms_and_strides(tmp_path):
    glb_path = tmp_path / "strided.glb"
    world_pos = np.array(
        [
            [1.0, 2.0, 3.0],
            [2.0, 2.0, 3.0],
            [1.0, 3.0, 3.0],
        ],
        dtype=np.float64,
    )
    uv = np.array([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]], dtype=np.float32)
    png = _make_png_bytes(4, 4, (200, 40, 20))

    _make_textured_glb(
        glb_path,
        [{"positions": world_pos, "uv": uv, "faces": None, "material": 0}],
        [png],
        parent_translation=(10.0, -5.0, 2.5),
        pos_byte_stride=20,
    )

    prims = mesh_io.read_textured_glb(glb_path)
    assert len(prims) == 1
    p = prims[0]
    assert p["positions"].dtype == np.float64
    assert np.allclose(p["positions"], world_pos, atol=1e-5)
    assert p["uv"].dtype == np.float32
    assert np.allclose(p["uv"], uv)
    assert p["faces"].dtype == np.int64
    assert p["faces"].tolist() == [[0, 1, 2]]
    assert p["material"] == 0
    assert p["image"] == png


def test_read_textured_glb_rejects_buffer_outside_folder(tmp_path):
    doc = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": []}],
        "nodes": [],
        "meshes": [],
        "buffers": [{"uri": "../x.bin", "byteLength": 16}],
    }
    header = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    header += b" " * ((-len(header)) % 4)
    glb_path = tmp_path / "escape.glb"
    glb_path.write_bytes(
        struct.pack("<4sIIII", b"glTF", 2, 20 + len(header), len(header), 0x4E4F534A) + header
    )

    with pytest.raises(ValueError):
        mesh_io.read_textured_glb(glb_path)


def test_pack_uses_source_positions_and_atlas_uv(tmp_path):
    # Sumber: 2 sel clean (4 muka) + 1 sel fill (2 muka), di kerangka model.
    clean_v, clean_f = mesh_geometry.fill_mesh(np.array([[0, 0], [1, 0]]), z_floor=0.0, cell=0.10)
    fill_v, fill_f = mesh_geometry.fill_mesh(np.array([[2, 0]]), z_floor=0.0, cell=0.10)
    src_v = np.vstack((clean_v, fill_v))
    src_f = np.vstack((clean_f, fill_f + len(clean_v)))
    n_clean = len(clean_f)

    # Pecah muka per seam UV dan geser posisi atlas secara acak sampai 0.02 unit model.
    rng = np.random.default_rng(42)
    drifts: list[float] = []
    prim_specs: list[dict] = []
    input_uv_by_face: dict[int, np.ndarray] = {}
    splits = [(0, [0, 1, 4]), (1, [2, 3, 5])]  # dua atlas, masing-masing memuat clean dan fill
    for mat_id, face_indices in splits:
        pos_list = []
        uv_list = []
        faces_local = []
        for local_i, fi in enumerate(face_indices):
            tri = src_v[src_f[fi]]
            dirs = rng.normal(size=(3, 3))
            dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
            mags = rng.uniform(0.002, 0.02, size=(3, 1))
            drifts.extend(mags.ravel().tolist())
            pos_list.append(tri + dirs * mags)
            tri_uv = rng.uniform(0.05, 0.95, size=(3, 2)).astype(np.float32)
            uv_list.append(tri_uv)
            input_uv_by_face[fi] = tri_uv
            faces_local.append([3 * local_i, 3 * local_i + 1, 3 * local_i + 2])
        prim_specs.append(
            {
                "positions": np.vstack(pos_list),
                "uv": np.vstack(uv_list),
                "faces": np.array(faces_local, dtype=np.int64),
                "material": mat_id,
            }
        )

    img0 = _make_png_bytes(8, 6, (220, 30, 30))
    img1 = _make_png_bytes(10, 4, (30, 80, 220))
    textured_path = tmp_path / "textured.glb"
    _make_textured_glb(
        textured_path,
        prim_specs,
        [img0, img1],
        parent_translation=(5.0, -3.0, 1.5),
    )

    scale = 2.5

    def to_output(pts_model: np.ndarray) -> np.ndarray:
        return mesh_geometry.to_gltf_yup(pts_model * scale)

    packed_bytes, metrics = mesh_io.pack_textured(
        textured_path, src_v, src_f, n_clean, to_output, distance_scale=scale
    )

    assert metrics["size_bytes"] == len(packed_bytes)
    assert metrics["textures"] == 2
    assert metrics["texture_sizes"] == [[8, 6], [10, 4]]
    assert metrics["faces_by_mesh"] == {"clean": 4, "isi_lantai": 2}
    assert metrics["verified_input_faces"] == 6
    assert metrics["max_source_distance_m"] == pytest.approx(max(drifts) * scale, abs=1e-5)

    doc = _read_glb_json(packed_bytes)
    assert [n["name"] for n in doc["nodes"]] == ["clean", "isi_lantai"]
    assert doc["asset"]["generator"] == "eutopos mesh worker"
    assert "KHR_materials_unlit" in doc["extensionsUsed"]
    assert all(img["mimeType"] == "image/jpeg" for img in doc["images"])

    # Validasi navmesh.glb_bounds (memastikan semua node identitas dan bounds lengkap).
    bmin, bmax = navmesh.glb_bounds(packed_bytes)
    expected_out_all = to_output(src_v).astype(np.float32)
    assert np.allclose(bmin, expected_out_all.min(axis=0), atol=1e-6)
    assert np.allclose(bmax, expected_out_all.max(axis=0), atol=1e-6)

    # Baca balik hasil pack dengan read_textured_glb: posisi tepat sama dengan to_output(sumber).
    packed_path = tmp_path / "packed.glb"
    packed_path.write_bytes(packed_bytes)
    read_back = mesh_io.read_textured_glb(packed_path)
    expected_src_out = to_output(src_v).astype(np.float32)
    seen_out_faces: list[int] = []
    for prim in read_back:
        v_map, f_map, dist = mesh_geometry.match_atlas_faces(
            expected_src_out, src_f, prim["positions"], prim["faces"]
        )
        assert dist == pytest.approx(0.0, abs=1e-6)
        assert np.allclose(prim["positions"], expected_src_out[v_map], atol=1e-6)
        for local_f, src_fi in zip(prim["faces"], f_map, strict=True):
            assert np.allclose(prim["uv"][local_f], input_uv_by_face[int(src_fi)], atol=1e-6)
        seen_out_faces.extend(f_map.tolist())
    assert sorted(seen_out_faces) == list(range(len(src_f)))


def test_pack_fails_when_texture_drops_a_face(tmp_path):
    src_v, src_f = mesh_geometry.fill_mesh(np.array([[0, 0], [1, 0]]), z_floor=0.0, cell=0.10)
    # Hanya kirim 3 dari 4 muka.
    dropped_f = src_f[:3]
    textured_path = tmp_path / "dropped.glb"
    _make_textured_glb(
        textured_path,
        [
            {
                "positions": src_v,
                "uv": np.zeros((len(src_v), 2), dtype=np.float32),
                "faces": dropped_f,
                "material": 0,
            }
        ],
        [_make_png_bytes(4, 4, (10, 20, 30))],
    )

    with pytest.raises(ValueError, match="texture output removed or duplicated faces"):
        mesh_io.pack_textured(
            textured_path, src_v, src_f, len(src_f), mesh_geometry.to_gltf_yup, distance_scale=1.0
        )


def test_pack_omits_empty_fill_node(tmp_path):
    src_v, src_f = mesh_geometry.fill_mesh(np.array([[0, 0]]), z_floor=0.0, cell=0.10)
    textured_path = tmp_path / "clean_only.glb"
    _make_textured_glb(
        textured_path,
        [
            {
                "positions": src_v,
                "uv": np.zeros((len(src_v), 2), dtype=np.float32),
                "faces": src_f,
                "material": 0,
            }
        ],
        [_make_png_bytes(4, 4, (50, 150, 50))],
    )

    packed_bytes, metrics = mesh_io.pack_textured(
        textured_path, src_v, src_f, len(src_f), mesh_geometry.to_gltf_yup, distance_scale=1.0
    )
    doc = _read_glb_json(packed_bytes)
    assert [n["name"] for n in doc["nodes"]] == ["clean"]
    assert metrics["faces_by_mesh"] == {"clean": 2, "isi_lantai": 0}
    navmesh.glb_bounds(packed_bytes)


def test_pack_rejects_oversized_atlas(tmp_path):
    src_v, src_f = mesh_geometry.fill_mesh(np.array([[0, 0]]), z_floor=0.0, cell=0.10)
    textured_path = tmp_path / "oversized.glb"
    _make_textured_glb(
        textured_path,
        [
            {
                "positions": src_v,
                "uv": np.zeros((len(src_v), 2), dtype=np.float32),
                "faces": src_f,
                "material": 0,
            }
        ],
        [_make_png_bytes(4097, 1, (10, 10, 10))],
    )

    with pytest.raises(ValueError, match="4096"):
        mesh_io.pack_textured(
            textured_path, src_v, src_f, len(src_f), mesh_geometry.to_gltf_yup, distance_scale=1.0
        )
