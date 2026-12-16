"""Bangun mesh penghalang ringan dalam kerangka gedung G."""

import gzip
import math
import struct
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

import numpy as np
from fastapi import Request
from sqlmodel import Session, select

from server import area_api, mesh_io
from server.db import NavBake, NavObject
from server.mapset_math import Pose4

RULES = "occ1"
FLOOR_CLEAR_M = 0.15
CELL_STEPS_M = (0.05, 0.08, 0.10)
MAX_TRIANGLES = 80_000
MAX_GZIP_BYTES = 2_500_000
_HEADER = struct.Struct("<4sIIIf")
_IGNORE_FIELDS = ("cx", "cy", "cz", "sx", "sy", "sz", "yaw_deg")


@dataclass(frozen=True)
class Occluder:
    positions: np.ndarray
    indices: np.ndarray
    floor_z: float
    cell_m: float


def glb_to_g(positions: np.ndarray) -> np.ndarray:
    """Ubah posisi dunia glTF (x, y, z) ke G (x, -z, y)."""
    g = np.asarray(positions, dtype=np.float32)[:, [0, 2, 1]]
    g[:, 1] = -g[:, 1]
    g[g == 0] = 0  # Samakan nol dengan pemetaan editor.
    return g


def _has_area(positions: np.ndarray, faces: np.ndarray) -> np.ndarray:
    a, b, c = positions[faces].transpose(1, 0, 2)
    return np.any(np.cross(b - a, c - a) != 0, axis=1)


def _drop_ignored(positions: np.ndarray, faces: np.ndarray, ignores: list[dict]) -> np.ndarray:
    if not ignores:
        return faces
    x, y, z = positions[faces].mean(axis=1).T
    keep = np.ones(len(faces), dtype=bool)
    for box in ignores:
        yaw = math.radians(box["yaw_deg"])
        dx, dy = x - box["cx"], y - box["cy"]
        lx = dx * math.cos(yaw) + dy * math.sin(yaw)
        ly = -dx * math.sin(yaw) + dy * math.cos(yaw)
        keep &= ~(
            (np.abs(lx) <= box["sx"] / 2)
            & (np.abs(ly) <= box["sy"] / 2)
            & (np.abs(z - box["cz"]) <= box["sz"] / 2)
        )
    return faces[keep]


def _compact(positions: np.ndarray, faces: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    used, inverse = np.unique(faces, return_inverse=True)
    return positions[used], inverse.reshape(faces.shape)


def _cluster(
    positions: np.ndarray, faces: np.ndarray, cell_m: float
) -> tuple[np.ndarray, np.ndarray]:
    cells = np.floor(positions / cell_m).astype(np.int64)
    keys, inverse, counts = np.unique(cells, axis=0, return_inverse=True, return_counts=True)
    inverse = inverse.reshape(-1)
    centers = np.zeros((len(keys), 3), dtype=np.float64)
    np.add.at(centers, inverse, positions)
    centers = (centers / counts[:, None]).astype(np.float32)

    triangles = inverse[faces]
    triangles = triangles[_has_area(centers.astype(np.float64), triangles)]
    # Bandingkan set indeksnya, lalu pertahankan urutan simpul muka pertama.
    _, first = np.unique(np.sort(triangles, axis=1), axis=0, return_index=True)
    return _compact(centers, triangles[np.sort(first)])


def build_occluder(
    positions_g: np.ndarray, faces: np.ndarray, floor_z: float, ignores: list[dict]
) -> Occluder:
    """Buang muka rendah atau di kotak ignore, lalu cari grid yang masuk anggaran."""
    positions = np.asarray(positions_g, dtype=np.float64).reshape(-1, 3)
    faces = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    if not math.isfinite(floor_z) or not np.isfinite(positions).all():
        raise ValueError("koordinat mesh atau floor_z tidak berhingga")
    if faces.size and (faces.min() < 0 or faces.max() >= len(positions)):
        raise ValueError("indeks muka mesh di luar batas vertex")
    faces = faces[np.any(positions[faces, 2] >= floor_z + FLOOR_CLEAR_M, axis=1)]
    faces = _drop_ignored(positions, faces, ignores)
    faces = faces[_has_area(positions, faces)]
    positions, faces = _compact(positions, faces)
    for cell_m in CELL_STEPS_M:
        vertices, triangles = _cluster(positions, faces, cell_m)
        if len(triangles) > MAX_TRIANGLES:
            continue
        occ = Occluder(vertices, triangles.astype(np.uint32), floor_z, cell_m)
        if len(gzip_eocc(encode_eocc(occ))) <= MAX_GZIP_BYTES:
            return occ
    raise ValueError("mesh penghalang melebihi anggaran occ1 pada grid 0,10 m")


def encode_eocc(occ: Occluder) -> bytes:
    """Tulis EOCC v1 little-endian dalam kerangka G."""
    positions = np.asarray(occ.positions, dtype="<f4").reshape(-1, 3)
    indices = np.asarray(occ.indices, dtype="<u4").reshape(-1)
    return (
        _HEADER.pack(b"EOCC", 1, len(positions), len(indices), occ.floor_z)
        + positions.tobytes()
        + indices.tobytes()
    )


def decode_eocc(data: bytes) -> Occluder:
    """Baca EOCC v1. Ukuran grid simplifikasi tidak disimpan dalam format ini."""
    if len(data) < _HEADER.size:
        raise ValueError("header EOCC terpotong")
    magic, version, vertex_count, index_count, floor_z = _HEADER.unpack_from(data)
    if magic != b"EOCC" or version != 1:
        raise ValueError("magic atau versi EOCC tidak dikenal")
    index_start = _HEADER.size + 12 * vertex_count
    if index_count % 3 or len(data) != index_start + 4 * index_count:
        raise ValueError("panjang EOCC tidak cocok")
    positions = np.frombuffer(data, dtype="<f4", count=vertex_count * 3, offset=_HEADER.size)
    indices = np.frombuffer(data, dtype="<u4", count=index_count, offset=index_start)
    if indices.size and indices.max() >= vertex_count:
        raise ValueError("indeks EOCC di luar batas vertex")
    return Occluder(positions.reshape(-1, 3), indices.reshape(-1, 3), floor_z, cell_m=0.0)


def gzip_eocc(data: bytes) -> bytes:
    """Kompresi EOCC yang sama untuk anggaran dan respons."""
    return gzip.compress(data, compresslevel=6, mtime=0)


def _read_mesh(path: Path) -> tuple[np.ndarray, np.ndarray]:
    parts = mesh_io.read_textured_glb(path)
    if not parts:
        raise ValueError("mesh tidak memiliki primitive segitiga")
    positions, faces = [], []
    offset = 0
    for part in parts:
        vertices, triangles = part["positions"], part["faces"]
        if triangles.size and (triangles.min() < 0 or triangles.max() >= len(vertices)):
            raise ValueError("indeks primitive mesh di luar batas vertex")
        positions.append(glb_to_g(vertices))
        faces.append(triangles + offset)
        offset += len(vertices)
    return np.concatenate(positions), np.concatenate(faces)


@lru_cache(maxsize=9)
def _cached_mesh(path: Path, mesh_sha: str, floor_z: float, rules: str):
    # Setiap entri menyimpan satu hasil untuk geometri ignore terbaru.
    @lru_cache(maxsize=1)
    def for_ignores(boxes: tuple[tuple[float, ...], ...]) -> tuple[bytes, str]:
        positions, faces = _read_mesh(path)
        ignores = [dict(zip(_IGNORE_FIELDS, box, strict=True)) for box in boxes]
        data = encode_eocc(build_occluder(positions, faces, floor_z, ignores))
        if area_api.mesh_sha(path) != mesh_sha:
            raise ValueError("mesh berubah saat membangun penghalang")
        return data, sha256(data).hexdigest()

    return for_ignores


def occluder_for_mesh(s: Session, area_id: str, path: Path | None) -> tuple[bytes, str] | None:
    """Ambil EOCC dan SHA mesh penghalang untuk berkas mesh yang diberikan."""
    bake = s.get(NavBake, area_id)
    if bake is None or not math.isfinite(bake.floor_z):
        return None
    if path is None:
        return None
    objects = s.exec(
        select(NavObject).where(
            NavObject.area_id == area_id, NavObject.shape == "box", NavObject.role == "ignore"
        )
    )
    boxes = tuple(sorted(tuple(getattr(obj, field) for field in _IGNORE_FIELDS) for obj in objects))
    return _cached_mesh(path, area_api.mesh_sha(path), bake.floor_z, RULES)(boxes)


def occluder_in_set(
    s: Session, path: Path | None, pose: Pose4, floor_z_m: float, ignores: list[dict]
) -> tuple[bytes, str] | None:
    """Bawa pusat dan arah kotak terbit dari M ke G sebelum memakai cache EOCC."""
    if path is None:
        return None
    inverse = pose.inverse()
    boxes = []
    for box in ignores:
        local = inverse.compose(Pose4(*box["center"], box["yaw_deg"]))
        boxes.append((local.tx, local.ty, local.tz, *box["size"], local.yaw_deg))
    return _cached_mesh(path, area_api.mesh_sha(path), floor_z_m - pose.tz, RULES)(
        tuple(sorted(boxes))
    )


def occluder_for_area(request: Request, s: Session, area_id: str) -> tuple[bytes, str] | None:
    """Ambil EOCC dan SHA mesh penghalang untuk versi peta yang sedang dilayani."""
    return occluder_for_mesh(s, area_id, area_api.served_mesh(request, s, area_id))
